import type { SubtitleCue } from "../../../shared/translation";

/** Finished translations are kept on the phone: reopening a video costs nothing. */
const PREFIX = "understand:cues:v2:";
const INDEX_KEY = "understand:cues:index";
const MAX_VIDEOS = 200;

type Stored = { at: number; complete: boolean; cues: [number, number, string, string][] };

export const loadCachedCues = (videoId: string, language: string): { cues: SubtitleCue[]; complete: boolean } | null => {
  try {
    const raw = localStorage.getItem(`${PREFIX}${videoId}:${language}`);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Stored;
    return {
      complete: stored.complete,
      cues: stored.cues.map(([startMs, endMs, translated, source], id) => ({ id, startMs, endMs, translated, source })),
    };
  } catch {
    return null;
  }
};

export const saveCachedCues = (videoId: string, language: string, cues: SubtitleCue[], complete: boolean) => {
  try {
    const key = `${PREFIX}${videoId}:${language}`;
    const payload: Stored = { at: Date.now(), complete, cues: cues.map(cue => [cue.startMs, cue.endMs, cue.translated, cue.source]) };
    const index: string[] = JSON.parse(localStorage.getItem(INDEX_KEY) ?? "[]");
    // When the phone storage is full, drop the oldest text but keep the video listed:
    // the server still has its translation.
    const older = index.filter(item => item !== key);
    for (;;) {
      try {
        localStorage.setItem(key, JSON.stringify(payload));
        break;
      } catch {
        const victim = older.pop();
        if (!victim) break;
        localStorage.removeItem(victim);
      }
    }
    const next = [key, ...index.filter(item => item !== key)];
    for (const old of next.splice(MAX_VIDEOS)) localStorage.removeItem(old);
    localStorage.setItem(INDEX_KEY, JSON.stringify(next));
  } catch {
    // Storage full or unavailable: translation still works, it is just not kept.
  }
};

export const listCachedVideos = () => {
  try {
    const index: string[] = JSON.parse(localStorage.getItem(INDEX_KEY) ?? "[]");
    return index.map(key => {
      const [id, language] = key.slice(PREFIX.length).split(":");
      return { id, language, title: localStorage.getItem(`understand:title:${id}`) ?? "YouTube" };
    });
  } catch {
    return [];
  }
};

/** Removes a video from this phone only; the shared server copy stays, so it costs no tokens to get back. */
export const removeCachedVideo = (videoId: string, language: string) => {
  try {
    const key = `${PREFIX}${videoId}:${language}`;
    localStorage.removeItem(key);
    const index: string[] = JSON.parse(localStorage.getItem(INDEX_KEY) ?? "[]");
    localStorage.setItem(INDEX_KEY, JSON.stringify(index.filter(item => item !== key)));
  } catch {
    // Storage unavailable: nothing to remove.
  }
};
