import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { LegacyOllamaToggle } from "./LegacyOllamaToggle";
import { LEGACY_OLLAMA_STORAGE_KEY } from "./providerPriority";

describe("LegacyOllamaToggle", () => {
  beforeEach(() => window.localStorage.clear());

  it("is off by default and only enables Ollama after explicit toggle", () => {
    render(<LegacyOllamaToggle legacyCount={2} />);
    const toggle = screen.getByRole("switch", {
      name: "Show legacy Ollama models",
    });
    expect(toggle).not.toBeChecked();
    expect(
      screen.getByText(/Legacy providers \(deprecated\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/LlamaRack \/ llama\.cpp stays the default/),
    ).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    expect(window.localStorage.getItem(LEGACY_OLLAMA_STORAGE_KEY)).toBe("true");
  });
});
