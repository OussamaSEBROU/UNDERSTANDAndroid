import type { SubtitleCue } from "@shared/translation";
import { apiHeaders, apiUrl } from "./api";

const SIZE = 300;
const sleep = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

export async function transcribeVideo(options: {
  videoId: string;
  targetLanguage: string;
  seconds: number;
  signal: AbortSignal;
  onCues: (cues: SubtitleCue[], done: number, total: number) => void;
}) {
  // a last scrap of a few seconds is not worth a request (and the model refuses it)
  const total = Math.max(1, Math.ceil((options.seconds - 10) / SIZE));
  let failed = 0;
  const all: SubtitleCue[] = [];
  for (let index = 0; index < total; index++) {
    const start = index * SIZE;
    const end = Math.min(Math.ceil(options.seconds), start + SIZE);
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(apiUrl("/api/transcribe-segment"), {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ videoId: options.videoId, targetLanguage: options.targetLanguage, start, end, simple: attempt >= 2 }),
        signal: options.signal,
      }).catch(() => null);
      if (response?.ok) {
        all.push(...((await response.json()) as { cues: SubtitleCue[] }).cues);
        break;
      }
      if (options.signal.aborted || (response && response.status < 500)) throw new Error("segment");
      if (attempt >= 4) {
        // one bad part must not throw away the whole video
        if (++failed > total / 3) throw new Error("segment");
        break;
      }
      const info = await response?.json().catch(() => null);
      await sleep(info?.retryAfterMs ?? 5_000);
    }
    options.onCues([...all], index + 1, total);
  }
  if (all.length === 0) throw new Error("empty");
  return failed;
}
