/** Base URL of the translation server. Empty in the browser (same origin); set at build time for the Android app. */
export const API_BASE: string = (import.meta.env.VITE_API_BASE_URL ?? "").replace(/\/$/, "");

const APP_KEY: string = import.meta.env.VITE_APP_KEY ?? "";

export const apiUrl = (path: string) => `${API_BASE}${path}`;

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
export const deviceId = () => {
  let id = localStorage.getItem("understand:device");
  if (!id) localStorage.setItem("understand:device", (id = newId()));
  return id;
};

let translateAgain = false;
export const setTranslateAgain = (value: boolean) => {
  translateAgain = value;
};

export const apiHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  ...(APP_KEY ? { "x-app-key": APP_KEY } : {}),
  "x-device-id": deviceId(),
  ...(translateAgain ? { "x-fresh": "1" } : {}),
  ...extra,
});

/** Wakes a sleeping free-tier server while the user is still typing the link. */
export const wakeServer = () => {
  void fetch(apiUrl("/health"), { cache: "no-store" }).catch(() => undefined);
};
