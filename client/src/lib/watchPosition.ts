const key = (id: string) => `understand:pos:${id}`;

export const loadPosition = (id: string): { time: number; duration: number } | null => {
  try {
    return JSON.parse(localStorage.getItem(key(id)) ?? "null");
  } catch {
    return null;
  }
};

/** A finished video starts from the beginning next time. */
export const savePosition = (id: string, time: number, duration: number) => {
  try {
    if (duration > 0 && time > duration - 15) localStorage.removeItem(key(id));
    else if (time > 5) localStorage.setItem(key(id), JSON.stringify({ time: Math.floor(time), duration: Math.floor(duration) }));
  } catch {
    // Storage unavailable: resume is simply skipped.
  }
};
