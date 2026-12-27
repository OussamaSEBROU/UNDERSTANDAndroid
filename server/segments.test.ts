import { describe, expect, it } from "vitest";
import { parseSegment } from "./segments";

describe("parseSegment", () => {
  it("shifts clip-relative times and keeps absolute ones", () => {
    expect(parseSegment('[{"s":2,"e":4,"t":"a"}]', 300, 600)[0].startMs).toBe(302_000);
    expect(parseSegment('[{"s":302,"e":304,"t":"a"}]', 300, 600)[0].startMs).toBe(302_000);
  });
});
