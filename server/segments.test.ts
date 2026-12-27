import { describe, expect, it } from "vitest";
import { parseSegment } from "./segments";

describe("parseSegment", () => {
  it("shifts clip-relative times and keeps absolute ones", () => {
    expect(parseSegment('[{"s":2,"e":4,"t":"a"}]', 300, 600)[0].startMs).toBe(302_000);
    expect(parseSegment('[{"s":302,"e":304,"t":"a"}]', 300, 600)[0].startMs).toBe(302_000);
  });

  it("keeps the complete lines of a cut-off answer", () => {
    expect(parseSegment('[{"s":1,"e":2,"t":"a {b}"},{"s":3,"e":4,"t":"c', 0, 300)).toHaveLength(1);
  });
});
