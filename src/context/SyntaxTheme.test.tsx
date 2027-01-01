import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../util/test/render";

describe("Akho syntax colours", () => {
  afterEach(() => {
    document.body.style.removeProperty("--vscode-editor-background");
    vi.unstubAllGlobals();
  });

  it.each([
    ["#ffffff", "#0b6e4f"],
    ["#07090d", "#3ecf9a"],
    ["", "#3ecf9a"],
  ])("follows the app background %s", async (background, keyword) => {
    if (background) {
      document.body.style.setProperty(
        "--vscode-editor-background",
        background,
      );
    }
    vi.resetModules();
    const { useSyntaxTheme } = await import("./SyntaxTheme");
    const Probe = () => <p>{useSyntaxTheme().theme[".hljs-keyword"]}</p>;
    const { container } = await renderWithProviders(<Probe />);
    expect(container.textContent).toContain(keyword);
  });
});
