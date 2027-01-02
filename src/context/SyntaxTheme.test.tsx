import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../util/test/render";

describe("Akho syntax colours", () => {
  afterEach(() => {
    document.body.style.removeProperty("--vscode-editor-background");
    vi.unstubAllGlobals();
  });

  it.each([
    ["#ffffff", "#128663"],
    ["#07090d", "#2fbf8f"],
    ["", "#2fbf8f"],
  ])("follows the app background %s", async (background, keyword) => {
    if (background) {
      document.body.style.setProperty("--vscode-editor-background", background);
    }
    vi.resetModules();
    const { useSyntaxTheme } = await import("./SyntaxTheme");
    const Probe = () => <p>{useSyntaxTheme().theme[".hljs-keyword"]}</p>;
    const { container } = await renderWithProviders(<Probe />);
    expect(container.textContent).toContain(keyword);
  });
});

describe("syntax contrast", () => {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map(
      (i) => parseInt(hex.slice(i, i + 2), 16) / 255,
    );
    const linear = channels.map((c) =>
      c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };

  it("every colour passes WCAG AA on its surface", async () => {
    const { darkSyntaxTheme, lightSyntaxTheme } = await import("./SyntaxTheme");
    for (const colour of Object.values(lightSyntaxTheme)) {
      expect(ratio(colour, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    }
    for (const colour of Object.values(darkSyntaxTheme)) {
      expect(ratio(colour, "#07090d")).toBeGreaterThanOrEqual(4.5);
    }
    expect(lightSyntaxTheme[".hljs-keyword"]).toBe("#128663");
    expect(darkSyntaxTheme[".hljs-keyword"]).toBe("#2fbf8f");
  });
});
