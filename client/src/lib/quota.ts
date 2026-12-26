import { apiHeaders, apiUrl } from "./api";

export type Quota = { allowed: boolean; status: string; openAt: number; verified: boolean };

export const postJson = async (path: string, body: unknown) => {
  const response = await fetch(apiUrl(path), { method: "POST", headers: apiHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error ?? "network");
  return response.json();
};

/** Offline or sleeping server: let the translation start; the server still enforces the limit. */
export const checkQuota = (video: string): Promise<Quota | null> => postJson("/api/quota", { video }).catch(() => null);
