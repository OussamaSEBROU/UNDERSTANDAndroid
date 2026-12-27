import type { Express } from "express";
import { TRANSLATION_LANGUAGES, type SubtitleCue } from "../shared/translation";
import { modelName } from "./textTranslation";
import { readShared, writeShared } from "./translationStore";
import { logCall } from "./usage";

/** Videos without captions: the model listens to them five minutes at a time. */
export const SEGMENT_SECONDS = 300;

export const parseSegment = (text: string, start: number, end: number): SubtitleCue[] => {
  // A long answer can be cut off: keep every complete line instead of losing the part.
  let rows: { s: number; e: number; t: string; o?: string }[];
  try {
    rows = JSON.parse(text);
  } catch {
    rows = (text.match(/\{(?:"(?:\\.|[^"\\])*"|[^{}"])*\}/g) ?? []).map(line => JSON.parse(line));
    if (rows.length === 0) throw new Error("Unreadable answer");
  }
  // The model may count from the clip start instead of the video start.
  const relative = start > 0 && rows.every(row => Number(row.s) < start - 1);
  return rows
    .map((row, index) => {
      const from = Number(row.s) + (relative ? start : 0);
      const to = Number(row.e) + (relative ? start : 0);
      return { id: start * 100 + index, startMs: Math.round(from * 1000), endMs: Math.round(Math.max(to, from + 1) * 1000), source: String(row.o ?? ""), translated: String(row.t ?? "").trim() };
    })
    .filter(cue => cue.translated && cue.startMs >= start * 1000 - 1000 && cue.startMs < end * 1000);
};

export function registerSegments(app: Express) {
  app.post("/api/transcribe-segment", async (request, response) => {
    const appKey = process.env.APP_ACCESS_KEY?.trim();
    if (appKey && request.get("x-app-key") !== appKey) return void response.status(401).json({ error: "Not authorized." });
    const { videoId, targetLanguage } = request.body;
    const start = Math.floor(Number(request.body.start));
    const end = Math.ceil(Number(request.body.end));
    const language = TRANSLATION_LANGUAGES.find(item => item.code === targetLanguage);
    if (!/^[\w-]{11}$/.test(String(videoId)) || !language || !(start >= 0 && end > start && end - start <= SEGMENT_SECONDS)) {
      return void response.status(400).json({ error: "Invalid segment." });
    }
    const key = `v2:${videoId}:${targetLanguage}:${start}:${end}`;
    try {
      // parts translated before the burned-in update are reused: no tokens spent again
      const saved = (await readShared<SubtitleCue[]>(key)) ?? (await readShared<SubtitleCue[]>(`v:${key.slice(3)}`));
      if (saved) return void response.json({ cues: saved });
      // after repeated failures: the lighter request that only follows the speech
      const simple = request.body.simple === true;
      const task = simple
        ? "Follow the speech; if nobody speaks, use the on-screen subtitles."
        : "Read the picture as well as the audio. If subtitles are burned into the video, translate every one of them, timed to when it is on screen, and use the speech for context and for parts without them. Also translate on-screen text that carries meaning (titles, signs, name captions). Never output one line twice.";
      const prompt = `Subtitle this clip in ${language.label}. ${task} Translate meaning in context. Return every line in order. "s" and "e" are the start and end in seconds counted from the beginning of the whole video (this clip is ${start} to ${end}). Keep each line short, at most 7 seconds. Return [] if there is nothing to subtitle.`;
      const result = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelName())}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY?.trim() ?? "" },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ fileData: { fileUri: `https://www.youtube.com/watch?v=${videoId}` }, videoMetadata: { startOffset: `${start}s`, endOffset: `${end}s` } }, { text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 16_384,
            ...(simple ? { mediaResolution: "MEDIA_RESOLUTION_LOW" } : {}),
            responseMimeType: "application/json",
            responseSchema: { type: "ARRAY", items: { type: "OBJECT", properties: { s: { type: "NUMBER" }, e: { type: "NUMBER" }, t: { type: "STRING" } }, required: ["s", "e", "t"] } },
          },
        }),
        signal: AbortSignal.timeout(180_000),
      });
      const payload: any = await result.json().catch(() => ({}));
      logCall(payload.usageMetadata?.totalTokenCount ?? 0);
      if (!result.ok) {
        console.warn("[Segments] provider", result.status, payload.error?.message);
        return void response.status(result.status === 429 ? 503 : 502).json({ error: "provider", retryAfterMs: result.status === 429 ? 30_000 : 5_000 });
      }
      const text = (payload.candidates?.[0]?.content?.parts ?? []).map((part: { text?: string }) => part.text ?? "").join("");
      const cues = parseSegment(text, start, end);
      await writeShared(key, cues);
      response.json({ cues });
    } catch (error) {
      console.warn("[Segments]", error);
      response.status(502).json({ error: "segment", retryAfterMs: 5_000 });
    }
  });
}
