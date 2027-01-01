import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("Layout grid", () => {
  it("reserves rows for chat, fatal error, and notices so Resume is not clipped", () => {
    const source = readFileSync("src/components/Layout.tsx", "utf8");
    expect(source).toContain("grid-template-rows: minmax(0, 1fr) auto auto;");
  });
});
