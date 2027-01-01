import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../util/test/render";

describe("Akho syntax colours", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [true, "#0b6e4f"],
    [false, "#3ecf9a"],
  ])("follows the system scheme (light: %s)", async (light, keyword) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: light && query.includes("light"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    vi.resetModules();
    const { useSyntaxTheme } = await import("./SyntaxTheme");
    const Probe = () => <p>{useSyntaxTheme().theme[".hljs-keyword"]}</p>;
    const { container } = await renderWithProviders(<Probe />);
    expect(container.textContent).toContain(keyword);
  });
});
