import { afterEach, describe, expect, it, vi } from "vitest";
import { QuotaLimitError } from "./quotaGovernor";

const { reserveAtomic, settle, openCircuit } = vi.hoisted(() => ({
  reserveAtomic: vi.fn(),
  settle: vi.fn(),
  openCircuit: vi.fn(),
}));

vi.mock("./persistentQuotaLedger", async importOriginal => {
  const actual = await importOriginal<typeof import("./persistentQuotaLedger")>();
  return {
    ...actual,
    PersistentQuotaLedger: class {
      reserveAtomic = reserveAtomic;
      settle = settle;
      openCircuit = openCircuit;
    },
  };
});

import { registerVideoTranslationStream, streamTestUtils } from "./videoTranslationStream";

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
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("video translation stream admission", () => {
  it.each([
    ["RPM", "queue"],
    ["TPM", "queue"],
    ["RPD", "daily"],
    ["TPD", "daily"],
  ] as const)("does not call the provider when %s rejects pre-admission", async (dimension, waitingReason) => {
    vi.stubEnv("GEMINI_API_KEY", "placeholder");
    const providerFetch = vi.fn();
    vi.stubGlobal("fetch", providerFetch);
    reserveAtomic.mockRejectedValueOnce(new QuotaLimitError(dimension, "No capacity"));
    const handler = registerHandler();
    const response = createResponse();

    handler({ query: { youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", targetLanguage: "ar" } }, response);
    await flush();

    expect(reserveAtomic).toHaveBeenCalledTimes(1);
    expect(providerFetch).not.toHaveBeenCalled();
    expect(response.chunks.join("")).toContain("event: ready");
    expect(response.chunks.join("")).toContain(`"reason":"${waitingReason}"`);
    expect(response.end).toHaveBeenCalledTimes(1);
  });

  it("shares one reservation and one provider stream between concurrent subscribers to the same video", async () => {
    vi.stubEnv("GEMINI_API_KEY", "placeholder");
    reserveAtomic.mockResolvedValueOnce({ id: "reservation-1" });
    settle.mockResolvedValueOnce(undefined);
    let releaseFirstRead: ((value: ReadableStreamReadResult<Uint8Array>) => void) | undefined;
    const firstRead = new Promise<ReadableStreamReadResult<Uint8Array>>(resolve => { releaseFirstRead = resolve; });
    const encoder = new TextEncoder();
    const reader = {
      read: vi.fn()
        .mockReturnValueOnce(firstRead)
        .mockResolvedValueOnce({ done: false, value: encoder.encode('data: {"event_type":"interaction.completed","interaction":{"usage":{"total_input_tokens":12,"total_output_tokens":4}}}\n\n') })
        .mockResolvedValueOnce({ done: true, value: undefined }),
    };
    const providerFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      body: { getReader: () => reader },
    });
    vi.stubGlobal("fetch", providerFetch);
    const handler = registerHandler();
    const first = createResponse();
    const second = createResponse();
    const query = { youtubeUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ", targetLanguage: "ar" };

    handler({ query }, first);
    await vi.waitFor(() => expect(providerFetch).toHaveBeenCalledTimes(1));
    handler({ query }, second);

    expect(reserveAtomic).toHaveBeenCalledTimes(1);
    expect(providerFetch).toHaveBeenCalledTimes(1);
    releaseFirstRead?.({ done: false, value: encoder.encode('data: {"event_type":"step.delta","delta":{"type":"text","text":"{\\"startMs\\":0,\\"endMs\\":900,\\"text\\":\\"مرحبًا\\"}\\n"}}\n\n') });
    await vi.waitFor(() => expect(first.end).toHaveBeenCalledTimes(1));

    expect(second.end).toHaveBeenCalledTimes(1);
    expect(first.chunks.join("")).toContain("event: cue");
    expect(second.chunks.join("")).toContain("event: cue");
    expect(first.chunks.join("")).toContain("event: complete");
    expect(second.chunks.join("")).toContain("event: complete");
  });
});
