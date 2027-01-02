import { describe, expect, it } from "vitest";
import {
  blockedLegacySelection,
  dedupeLocalModelDuplicates,
  preferredLocalTwin,
  cycleModels,
  isLegacyOllamaProvider,
  nextCycleModel,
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
    expect(
      partitionLegacyModels(models, false).visible.map((m) => m.title),
    ).not.toContain("a-ollama");
    expect(
      partitionLegacyModels(models, false).legacy.map((m) => m.title),
    ).toEqual(["a-ollama"]);
    expect(
      partitionLegacyModels(models, true).visible.map((m) => m.title),
    ).toContain("a-ollama");
  });

  it("never picks Ollama as default unless legacy is explicitly enabled", () => {
    expect(pickDefaultModel(models, { legacyEnabled: false })?.title).toBe(
      "b-rack",
    );
    expect(
      pickDefaultModel([models[0]], { legacyEnabled: false }),
    ).toBeUndefined();
    expect(pickDefaultModel([models[0]], { legacyEnabled: true })?.title).toBe(
      "a-ollama",
    );
    expect(
      pickDefaultModel(
        [
          {
            title: "rack-down",
            provider: "llamarack",
            model: "x",
            unavailable: true,
          },
          { title: "ollama", provider: "ollama", model: "y" },
        ],
        { legacyEnabled: false },
      ),
    ).toBeUndefined();
  });
});

describe("keyboard cycle and persisted legacy selection", () => {
  const cycle = [
    { title: "rack", provider: "llamarack", model: "a", value: "rack" },
    { title: "cloud", provider: "openai", model: "b", value: "cloud" },
    { title: "legacy", provider: "ollama", model: "c", value: "legacy" },
  ];

  it("cycles visible non-legacy models only unless legacy is enabled", () => {
    expect(cycleModels(cycle, false).map((m) => m.value)).toEqual([
      "rack",
      "cloud",
    ]);
    expect(nextCycleModel(cycle, "cloud", false)?.value).toBe("rack");
    expect(nextCycleModel(cycle, "legacy", false)?.value).toBe("rack");
    expect(cycleModels(cycle, true).map((m) => m.value)).toEqual([
      "rack",
      "cloud",
      "legacy",
    ]);
    expect(nextCycleModel(cycle, "cloud", true)?.value).toBe("legacy");
  });

  it("blocks a persisted legacy selection with no candidate when legacy is off", () => {
    expect(blockedLegacySelection(cycle[2], [cycle[2]], false)).toBe(true);
    expect(blockedLegacySelection(cycle[2], cycle, false)).toBe(false);
    expect(blockedLegacySelection(cycle[2], [cycle[2]], true)).toBe(false);
    expect(blockedLegacySelection(cycle[0], [cycle[0]], false)).toBe(false);
  });
});

describe("duplicate local model identity", () => {
  const preferred = {
    title: "model-a-gtx",
    provider: "llamarack",
    model: "model-a-gtx",
    apiBase: "http://llamarack:8000/v1/",
    origin: "local",
  };
  const generic = {
    title: "LlamaRack / llama.cpp",
    provider: "openai",
    model: "model-a-gtx",
    apiBase: "http://127.0.0.1:8888/v1/",
  };

  it("drops the generic local duplicate and keeps the meaningful preferred entry", () => {
    expect(dedupeLocalModelDuplicates([preferred, generic])).toEqual([
      preferred,
    ]);
    expect(preferredLocalTwin(generic, [preferred, generic])).toBe(preferred);
    expect(preferredLocalTwin(preferred, [preferred, generic])).toBeUndefined();
  });

  it("keeps distinct local models and meaningful same-model endpoints", () => {
    const other = { ...generic, title: "model-b", model: "model-b" };
    const meaningfulTwin = {
      ...generic,
      title: "model-a-gtx custom endpoint",
    };
    expect(dedupeLocalModelDuplicates([preferred, other])).toHaveLength(2);
    expect(
      dedupeLocalModelDuplicates([preferred, meaningfulTwin]),
    ).toHaveLength(2);
    expect(
      dedupeLocalModelDuplicates([
        preferred,
        { ...generic, apiBase: "https://api.example.com/v1" },
      ]),
    ).toHaveLength(2);
  });
});
