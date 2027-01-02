import { describe, expect, it } from "vitest";
import { ModelProviderTags } from "../../../components/modelSelection/utils";
import { models } from "./models";
import { providers } from "./providers";

describe("Add Model local providers", () => {
  it("defaults every local provider to AUTODETECT discovery", () => {
    const local = Object.values(providers).filter((provider) =>
      provider?.tags?.includes(ModelProviderTags.Local),
    );
    expect(local.length).toBeGreaterThan(0);
    for (const provider of local) {
      expect(provider?.packages[0]?.params.model, provider?.title).toBe(
        "AUTODETECT",
      );
    }
  });

  it("stores no local package model name before discovery for preferred and legacy", () => {
    for (const key of [
      "llama.cpp",
      "ollama",
      "lmstudio",
      "lemonade",
      "llamafile",
    ]) {
      expect(providers[key]?.packages).toHaveLength(1);
      expect(providers[key]?.packages[0]?.params.model).toBe("AUTODETECT");
    }
    expect(providers.ollama?.packages[0]?.params.title).toBe(
      "Ollama (legacy, deprecated)",
    );
    expect(providers["llama.cpp"]?.packages[0]?.params.title).toBe(
      "LlamaRack / llama.cpp",
    );
  });

  it("static catalog offers no Ollama provider option by default", () => {
    for (const model of Object.values(models)) {
      expect(model.providerOptions ?? []).not.toContain("ollama");
    }
    expect(providers["llama.cpp"]?.title).toBe("LlamaRack / llama.cpp");
    expect(providers.ollama?.title).toBe("Ollama (legacy, deprecated)");
  });

  it("preserves the cloud catalog", () => {
    expect(providers.openai?.packages.length).toBeGreaterThan(1);
    expect(providers.anthropic?.packages.length).toBeGreaterThan(0);
  });
});
