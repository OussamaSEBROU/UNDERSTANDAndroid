import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateQuotaAdmission, PersistentQuotaLedger } from "./persistentQuotaLedger";
import { QuotaLimitError } from "./quotaGovernor";
import { registerVideoTranslationStream, streamParsing, streamTestUtils } from "./videoTranslationStream";

type StreamHandler = (request: { query: Record<string, unknown> }, response: ReturnType<typeof createResponse>) => void;

const createResponse = () => {
  const chunks: string[] = [];
  const response = {
    writableEnded: false,
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
    setHeader: vi.fn(),
    flushHeaders: vi.fn(),
    write: vi.fn((chunk: string) => chunks.push(chunk)),
    end: vi.fn(() => { response.writableEnded = true; }),
    on: vi.fn(),
  };
  return { ...response, chunks };
};

const registerHandler = () => {
  let handler: StreamHandler | undefined;
  registerVideoTranslationStream({ get: (_path: string, next: StreamHandler) => { handler = next; } } as never);
  if (!handler) throw new Error("Stream route was not registered.");
  return handler;
};

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

afterEach(() => {
  streamTestUtils.clear();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("single-video stream safeguards", () => {
  it("accepts a complete NDJSON cue while rejecting malformed or empty lines", () => {
    expect(streamParsing.cueFromNdjsonLine('{"startMs":120,"endMs":1400,"text":"  مرحبًا   بكم  "}', 4)).toEqual({
      id: 4,
      startMs: 120,
      endMs: 1400,
      source: "",
      translated: "مرحبًا بكم",
    });
    expect(streamParsing.cueFromNdjsonLine('{"startMs":"bad"}', 0)).toBeNull();
    expect(streamParsing.cueFromNdjsonLine("", 0)).toBeNull();
  });

  it("normalizes Retry-After before the shared circuit is opened", () => {
    expect(streamParsing.retryAfterMilliseconds("7")).toBe(7_000);
    expect(streamParsing.retryAfterMilliseconds(null)).toBe(1_000);
  });

  it("rejects an over-budget stream before it can reach persistent storage or an external request", async () => {
    const ledger = new PersistentQuotaLedger("stream-test", { rpm: 1, tpm: 10, rpd: 1, tpd: 100 });
    await expect(ledger.reserveAtomic(11)).rejects.toBeInstanceOf(QuotaLimitError);
    await expect(ledger.reserveAtomic(101)).rejects.toMatchObject({ dimension: "TPD" });
  });

  it("distinguishes every free-tier boundary before a request can be admitted", () => {
    const limits = { rpm: 2, tpm: 100, rpd: 4, tpd: 500 };
    expect(evaluateQuotaAdmission({ requestCount: 0, tokenCount: 0 }, { requestCount: 0, tokenCount: 0 }, 25, limits)).toEqual({ type: "admit" });
    expect(evaluateQuotaAdmission({ requestCount: 2, tokenCount: 0 }, { requestCount: 0, tokenCount: 0 }, 25, limits)).toEqual({ type: "wait", dimension: "RPM" });
    expect(evaluateQuotaAdmission({ requestCount: 0, tokenCount: 90 }, { requestCount: 0, tokenCount: 90 }, 25, limits)).toEqual({ type: "wait", dimension: "TPM" });
    expect(evaluateQuotaAdmission({ requestCount: 0, tokenCount: 0 }, { requestCount: 4, tokenCount: 0 }, 25, limits)).toEqual({ type: "reject", dimension: "RPD" });
    expect(evaluateQuotaAdmission({ requestCount: 0, tokenCount: 0 }, { requestCount: 0, tokenCount: 490 }, 25, limits)).toEqual({ type: "reject", dimension: "TPD" });
  });

  it("fans out one admitted job to concurrent subscribers without contacting the provider when configuration is unavailable", async () => {
    vi.stubEnv("GEMINI_API_KEY", "");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const handler = registerHandler();
    const first = createResponse();
    const second = createResponse();
    const query = { youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", targetLanguage: "ar" };

    handler({ query }, first);
    handler({ query }, second);
    await flush();

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(first.chunks.join("")).toContain("event: ready");
    expect(second.chunks.join("")).toContain("event: ready");
    expect(first.chunks.join("")).toContain("event: waiting");
    expect(second.chunks.join("")).toContain("event: waiting");
    expect(first.end).toHaveBeenCalledTimes(1);
    expect(second.end).toHaveBeenCalledTimes(1);
  });

  it("replays a completed cached translation without opening a new job", () => {
    streamTestUtils.cache("dQw4w9WgXcQ", "ar", [{ id: 0, startMs: 0, endMs: 900, source: "", translated: "مرحبًا" }]);
    const handler = registerHandler();
    const response = createResponse();

    handler({ query: { youtubeUrl: "https://youtu.be/dQw4w9WgXcQ", targetLanguage: "ar" } }, response);

    const payload = response.chunks.join("");
    expect(payload).toContain("event: ready");
    expect(payload).toContain("event: cue");
    expect(payload).toContain('"cached":true');
    expect(payload).toContain("event: complete");
    expect(response.end).toHaveBeenCalledTimes(1);
  });
});
