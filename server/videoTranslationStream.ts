import type { Express, Request, Response } from "express";
import { type SubtitleCue, TRANSLATION_LANGUAGES, type TargetLanguageCode, targetLanguageByCode } from "../shared/translation";
import { PersistentQuotaLedger } from "./persistentQuotaLedger";
import { QuotaLimitError } from "./quotaGovernor";
import { readShared, writeShared } from "./translationStore";
import { extractYoutubeVideoId, VideoTranslationError } from "./videoTranslation";

const INTERACTIONS_URL = "https://generativelanguage.googleapis.com/v1beta/interactions";
const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const CACHE_TTL_MS = 6 * 60 * 60 * 1_000;

const positiveInteger = (name: string, fallback: number) => {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

const quotaLimits = {
  rpm: positiveInteger("FREE_VIDEO_RPM", 1),
  tpm: positiveInteger("FREE_VIDEO_TPM", 120_000),
  rpd: Number.MAX_SAFE_INTEGER, // daily barrier is per user only
  tpd: Number.MAX_SAFE_INTEGER,
};
const MAX_OUTPUT_TOKENS = positiveInteger("FREE_VIDEO_MAX_OUTPUT_TOKENS", 6_144);
const RESERVED_VIDEO_TOKENS = positiveInteger("FREE_VIDEO_FALLBACK_TOKENS", 100_000) + MAX_OUTPUT_TOKENS;
const quotaLedger = new PersistentQuotaLedger(`video-translation:${process.env.VIDEO_TRANSLATION_MODEL?.trim() || DEFAULT_MODEL}`, quotaLimits);

type Usage = { total_input_tokens?: unknown; total_output_tokens?: unknown };
type ProviderEvent = {
  event_type?: unknown;
  delta?: { type?: unknown; text?: unknown };
  interaction?: { usage?: Usage };
  error?: { message?: unknown };
};

type StreamEvent =
  | { type: "ready"; videoId: string; targetLanguage: TargetLanguageCode; targetLanguageLabel: string; cached: boolean }
  | { type: "cue"; cue: SubtitleCue }
  | { type: "waiting"; reason: "queue" | "daily"; retryAfterMs?: number }
  | { type: "complete"; cueCount: number; cached: boolean };

type StreamJob = {
  key: string;
  videoId: string;
  youtubeUrl: string;
  targetLanguage: TargetLanguageCode;
  targetLanguageLabel: string;
  cues: SubtitleCue[];
  cueKeys: Set<string>;
  listeners: Set<Response>;
  state: "running" | "complete" | "waiting";
  finalEvent?: Extract<StreamEvent, { type: "waiting" | "complete" }>;
};

const completedCache = new Map<string, { expiresAt: number; cues: SubtitleCue[] }>();
const activeJobs = new Map<string, StreamJob>();

const canonicalYoutubeUrl = (videoId: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
const modelName = () => process.env.VIDEO_TRANSLATION_MODEL?.trim() || DEFAULT_MODEL;

const escapeSse = (event: StreamEvent) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;

const send = (response: Response, event: StreamEvent) => {
  if (!response.writableEnded) response.write(escapeSse(event));
};

const publish = (job: StreamJob, event: StreamEvent) => {
  for (const response of Array.from(job.listeners)) send(response, event);
};

const finishSubscribers = (job: StreamJob, event: Extract<StreamEvent, { type: "waiting" | "complete" }>) => {
  publish(job, event);
  for (const response of Array.from(job.listeners)) response.end();
  job.listeners.clear();
};

const directVideoStreamPrompt = (language: ReturnType<typeof targetLanguageByCode>) =>
  [
    "Create timed, subtitle-quality translations for the complete public video.",
    `Target language: ${language.label}.`,
    "Output exactly one NDJSON object per translated caption with this shape: {\"startMs\":123,\"endMs\":456,\"text\":\"translation\"}.",
    "Do not wrap the output in an array, a JSON object, Markdown, code fences, headings, or explanations.",
    "Use integer milliseconds from the original full-video timeline. Keep the cues chronological, concise, and naturally readable.",
    "Translate idiomatically from the complete audio-visual context. Preserve names, pronunciations, technical terms, and established spellings when appropriate.",
    "Never summarize, invent speech, or return a separate transcript. If the video is silent, return no lines.",
  ].join("\n");

const cleanText = (value: string) => value.replace(/\s+/g, " ").trim();

const cueFromNdjsonLine = (line: string, id: number): SubtitleCue | null => {
  const candidate = line.trim();
  if (!candidate || candidate.startsWith("```")) return null;
  try {
    const parsed = JSON.parse(candidate) as { startMs?: unknown; endMs?: unknown; text?: unknown };
    if (
      typeof parsed.startMs !== "number" ||
      typeof parsed.endMs !== "number" ||
      typeof parsed.text !== "string" ||
      !Number.isFinite(parsed.startMs) ||
      !Number.isFinite(parsed.endMs)
    ) {
      return null;
    }
    const translated = cleanText(parsed.text);
    const startMs = Math.max(0, Math.round(parsed.startMs));
    const endMs = Math.max(startMs + 250, Math.round(parsed.endMs));
    return translated ? { id, startMs, endMs, source: "", translated } : null;
  } catch {
    return null;
  }
};

const cueKey = (cue: SubtitleCue) => `${cue.startMs}:${cue.endMs}:${cue.translated}`;

const appendCue = (job: StreamJob, cue: SubtitleCue) => {
  const key = cueKey(cue);
  if (job.cueKeys.has(key)) return;
  job.cueKeys.add(key);
  const numbered = { ...cue, id: job.cues.length };
  job.cues.push(numbered);
  publish(job, { type: "cue", cue: numbered });
};

const retryAfterMilliseconds = (value: string | null) => {
  if (!value) return 1_000;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1_000);
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 1_000;
};

const toActualTotalTokens = (usage?: Usage) => {
  const input = usage?.total_input_tokens;
  const output = usage?.total_output_tokens;
  return typeof input === "number" && Number.isFinite(input) && typeof output === "number" && Number.isFinite(output)
    ? input + output
    : undefined;
};

async function consumeProviderSse(job: StreamJob, apiKey: string): Promise<number | undefined> {
  console.info("[Fallback] no captions reached the server for this video, translating the video itself:", job.youtubeUrl);
  const response = await fetch(INTERACTIONS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      model: modelName(),
      stream: true,
      store: false,
      input: [
        { type: "text", text: directVideoStreamPrompt(targetLanguageByCode(job.targetLanguage)) },
        { type: "video", uri: job.youtubeUrl },
      ],
      generation_config: { temperature: 0.1, max_output_tokens: MAX_OUTPUT_TOKENS },
    }),
  });

  if (response.status === 429) {
    const retryAfterMs = retryAfterMilliseconds(response.headers.get("retry-after"));
    await quotaLedger.openCircuit(retryAfterMs);
    throw new ProviderRateLimitError(retryAfterMs);
  }
  if (!response.ok || !response.body) throw new VideoTranslationError("The translation service is temporarily unavailable.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let sseBuffer = "";
  let captionBuffer = "";
  let actualTotalTokens: number | undefined;

  const acceptText = (text: string) => {
    captionBuffer += text;
    const lines = captionBuffer.split(/\r?\n/);
    captionBuffer = lines.pop() ?? "";
    for (const line of lines) {
      const cue = cueFromNdjsonLine(line, job.cues.length);
      if (cue) appendCue(job, cue);
    }
  };

  const acceptSseBlock = (block: string) => {
    const data = block
      .split(/\r?\n/)
      .filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trimStart())
      .join("\n");
    if (!data || data === "[DONE]") return;
    let event: ProviderEvent;
    try {
      event = JSON.parse(data) as ProviderEvent;
    } catch {
      return;
    }
    if (event.event_type === "step.delta" && event.delta?.type === "text" && typeof event.delta.text === "string") {
      acceptText(event.delta.text);
    }
    if (event.event_type === "interaction.completed") actualTotalTokens = toActualTotalTokens(event.interaction?.usage);
    if (event.event_type === "error") throw new VideoTranslationError("The translation service is temporarily unavailable.");
  };

  for (;;) {
    const { done, value } = await reader.read();
    sseBuffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const blocks = sseBuffer.split(/\r?\n\r?\n/);
    sseBuffer = blocks.pop() ?? "";
    for (const block of blocks) acceptSseBlock(block);
    if (done) break;
  }
  if (sseBuffer.trim()) acceptSseBlock(sseBuffer);
  const finalCue = cueFromNdjsonLine(captionBuffer, job.cues.length);
  if (finalCue) appendCue(job, finalCue);
  return actualTotalTokens;
}

class ProviderRateLimitError extends Error {
  constructor(readonly retryAfterMs: number) {
    super("The upstream service requested a pause.");
  }
}

async function start(job: StreamJob) {
  const saved = await readShared<SubtitleCue[]>(`s:${job.key}`);
  if (saved) {
    for (const cue of saved) appendCue(job, cue);
    job.state = "complete";
    job.finalEvent = { type: "complete", cueCount: job.cues.length, cached: true };
    finishSubscribers(job, job.finalEvent);
    activeJobs.delete(job.key);
    return;
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    job.state = "waiting";
    job.finalEvent = { type: "waiting", reason: "daily" };
    finishSubscribers(job, job.finalEvent);
    return;
  }

  try {
    const reservation = await quotaLedger.reserveAtomic(RESERVED_VIDEO_TOKENS, { priority: "interactive", kind: "video" });
    const actualTotalTokens = await consumeProviderSse(job, apiKey);
    await quotaLedger.settle(reservation, actualTotalTokens);
    job.cues.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs).forEach((cue, index) => (cue.id = index));
    completedCache.set(job.key, { expiresAt: Date.now() + CACHE_TTL_MS, cues: job.cues });
    if (job.cues.length > 0) await writeShared(`s:${job.key}`, job.cues);
    job.state = "complete";
    job.finalEvent = { type: "complete", cueCount: job.cues.length, cached: false };
    finishSubscribers(job, job.finalEvent);
  } catch (error) {
    job.state = "waiting";
    const isDaily = error instanceof QuotaLimitError && (error.dimension === "RPD" || error.dimension === "TPD");
    job.finalEvent = {
      type: "waiting",
      reason: isDaily ? "daily" : "queue",
      retryAfterMs: error instanceof ProviderRateLimitError ? error.retryAfterMs : undefined,
    };
    finishSubscribers(job, job.finalEvent);
  } finally {
    if (job.state !== "running") activeJobs.delete(job.key);
  }
}

const subscribe = (response: Response, job: StreamJob, cached: boolean) => {
  send(response, { type: "ready", videoId: job.videoId, targetLanguage: job.targetLanguage, targetLanguageLabel: job.targetLanguageLabel, cached });
  for (const cue of job.cues) send(response, { type: "cue", cue });
  if (job.finalEvent) {
    send(response, job.finalEvent);
    response.end();
    return;
  }
  job.listeners.add(response);
  const heartbeat = setInterval(() => {
    if (!response.writableEnded) response.write(": keepalive\n\n");
  }, 15_000);
  response.on("close", () => {
    clearInterval(heartbeat);
    job.listeners.delete(response);
  });
};

export function registerVideoTranslationStream(app: Express) {
  app.get("/api/video/translate-stream", (request: Request, response: Response) => {
    const youtubeUrl = typeof request.query.youtubeUrl === "string" ? request.query.youtubeUrl : "";
    const targetLanguage = typeof request.query.targetLanguage === "string" ? request.query.targetLanguage : "";
    if (!TRANSLATION_LANGUAGES.some(language => language.code === targetLanguage)) {
      return response.status(400).json({ error: "Unsupported target language." });
    }

    let videoId: string;
    try {
      videoId = extractYoutubeVideoId(youtubeUrl);
    } catch (error) {
      const message = error instanceof VideoTranslationError ? error.message : "Invalid video link.";
      return response.status(400).json({ error: message });
    }

    const typedLanguage = targetLanguage as TargetLanguageCode;
    const language = targetLanguageByCode(typedLanguage);
    const key = `${videoId}:${typedLanguage}`;
    const cached = completedCache.get(key);

    response.status(200);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("Cache-Control", "no-cache, no-transform");
    response.setHeader("Connection", "keep-alive");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();

    if (cached && cached.expiresAt > Date.now()) {
      const job: StreamJob = {
        key,
        videoId,
        youtubeUrl: canonicalYoutubeUrl(videoId),
        targetLanguage: typedLanguage,
        targetLanguageLabel: language.label,
        cues: cached.cues,
        cueKeys: new Set(cached.cues.map(cueKey)),
        listeners: new Set(),
        state: "complete",
        finalEvent: { type: "complete", cueCount: cached.cues.length, cached: true },
      };
      subscribe(response, job, true);
      return;
    }

    let job = activeJobs.get(key);
    if (!job) {
      job = {
        key,
        videoId,
        youtubeUrl: canonicalYoutubeUrl(videoId),
        targetLanguage: typedLanguage,
        targetLanguageLabel: language.label,
        cues: [],
        cueKeys: new Set(),
        listeners: new Set(),
        state: "running",
      };
      activeJobs.set(key, job);
      subscribe(response, job, false);
      void start(job);
      return;
    }
    subscribe(response, job, false);
  });
}

export const streamParsing = {
  cueFromNdjsonLine,
  retryAfterMilliseconds,
};

export const streamTestUtils = {
  clear: () => {
    completedCache.clear();
    activeJobs.clear();
  },
  cache: (videoId: string, targetLanguage: TargetLanguageCode, cues: SubtitleCue[]) => {
    completedCache.set(`${videoId}:${targetLanguage}`, { expiresAt: Date.now() + CACHE_TTL_MS, cues });
  },
};
