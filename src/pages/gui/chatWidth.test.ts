import { describe, expect, it } from "vitest";
import {
  chatWidthStyle,
  loadChatWidth,
  parseChatWidth,
  resizeChatWidth,
  saveChatWidth,
  toggleChatWidth,
} from "./chatWidth";
describe("chat width layout independent of editor lock", () => {
  it("defaults, clamps, toggles full and restores previous", () => {
    expect(parseChatWidth(null)).toBe(808);
    expect(parseChatWidth("10")).toBe(480);
    expect(toggleChatWidth(1000, 1000)).toBe("full");
    expect(toggleChatWidth("full", 1000)).toBe(1000);
    expect(chatWidthStyle("full")).toBe("100%");
  });
  it("keyboard and drag resize deltas clamp without any lock input", () => {
    expect(resizeChatWidth(808, 40)).toBe(848);
    expect(resizeChatWidth(808, -40)).toBe(768);
    expect(resizeChatWidth("full", 40)).toBe(848);
  });
  it("persists across reload", () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (k: string) => values.get(k) ?? null,
      setItem: (k: string, v: string) => {
        values.set(k, v);
      },
    };
    saveChatWidth(storage, "full");
    expect(loadChatWidth(storage)).toBe("full");
    saveChatWidth(storage, 1200);
    expect(loadChatWidth(storage)).toBe(1200);
  });
});
