import { describe, expect, it } from "vitest";
import {
  isLegacyOllamaProvider,
  isPreferredLocalProvider,
  partitionLegacyModels,
  pickDefaultModel,
  providerDisplayLabel,
  sortModelsByProviderPriority,
} from "./providerPriority";

const models = [
  { title: "a-ollama", provider: "ollama", model: "a" },
  { title: "z-cloud", provider: "openai", model: "z" },
  { title: "m-llama", provider: "llama.cpp", model: "m" },
  { title: "b-rack", underlyingProviderName: "llamarack", model: "b" },
];

describe("provider priority", () => {
  it("classifies LlamaRack and llama.cpp as preferred, Ollama as legacy", () => {
    expect(isPreferredLocalProvider("llama.cpp")).toBe(true);
    expect(isPreferredLocalProvider("llamacpp")).toBe(true);
    expect(isPreferredLocalProvider("LlamaRack")).toBe(true);
    expect(isPreferredLocalProvider("llama-rack")).toBe(true);
    expect(isLegacyOllamaProvider("Ollama")).toBe(true);
    expect(isLegacyOllamaProvider("llama.cpp")).toBe(false);
    expect(providerDisplayLabel("llamarack")).toBe("LlamaRack / llama.cpp");
    expect(providerDisplayLabel("ollama")).toBe("Ollama (legacy, deprecated)");
  });

  it("sorts preferred local first and legacy Ollama last", () => {
    expect(sortModelsByProviderPriority(models).map((m) => m.title)).toEqual([
      "b-rack",
      "m-llama",
      "z-cloud",
      "a-ollama",
    ]);
  });

  it("hides legacy models by default and shows them only when enabled", () => {
    expect(partitionLegacyModels(models, false).visible.map((m) => m.title)).not.toContain("a-ollama");
    expect(partitionLegacyModels(models, false).legacy.map((m) => m.title)).toEqual(["a-ollama"]);
    expect(partitionLegacyModels(models, true).visible.map((m) => m.title)).toContain("a-ollama");
  });

  it("never picks Ollama as default unless legacy is explicitly enabled", () => {
    expect(pickDefaultModel(models, { legacyEnabled: false })?.title).toBe("b-rack");
    expect(pickDefaultModel([models[0]], { legacyEnabled: false })).toBeUndefined();
    expect(pickDefaultModel([models[0]], { legacyEnabled: true })?.title).toBe("a-ollama");
    expect(
      pickDefaultModel(
        [
          { title: "rack-down", provider: "llamarack", model: "x", unavailable: true },
          { title: "ollama", provider: "ollama", model: "y" },
        ],
        { legacyEnabled: false },
      ),
    ).toBeUndefined();
  });
});
