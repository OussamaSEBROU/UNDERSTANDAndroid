// Per-phone daily guard for newly processed videos.
const KEY = "understand:usage";
export const WARN_AFTER = 20;
const BLOCK_AFTER = 40;
const BLOCK_MS = 2 * 60 * 60 * 1000;

type Usage = { day: string; videos: string[]; base: number; until: number };

const load = (): Usage => {
  const day = new Date().toDateString();
  try {
    const saved: Usage | null = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved) return saved.day === day ? saved : { day, videos: [], base: 0, until: saved.until };
  } catch {
    // Unreadable record: start again.
  }
  return { day, videos: [], base: 0, until: 0 };
};
const save = (usage: Usage) => {
  try {
    localStorage.setItem(KEY, JSON.stringify(usage));
  } catch {
    // Storage unavailable.
  }
};

/** Returns the time the pause ends, or 0 when this video may be processed. */
export const blockedUntil = (video: string, now = Date.now()) => {
  const usage = load();
  if (usage.until > now) return usage.until;
  if (usage.videos.includes(video) || usage.videos.length - usage.base < BLOCK_AFTER) return 0;
  // After the pause the phone is back at the warning level.
  save({ ...usage, base: usage.videos.length - WARN_AFTER, until: now + BLOCK_MS });
  return now + BLOCK_MS;
};

/** Counts a processed video; true when the high-usage warning is due. */
export const recordVideo = (video: string) => {
  const usage = load();
  if (usage.videos.includes(video)) return false;
  usage.videos.push(video);
  save(usage);
  return usage.videos.length === WARN_AFTER + 1;
};
