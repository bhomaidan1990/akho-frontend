import { describe, expect, it } from "vitest";
import {
  LOCAL_ONBOARDING_PROVIDER_TITLE,
  resolveLocalOnboardingProvider,
  setupLocalConfig,
} from "./onboarding";

describe("local onboarding", () => {
  it("defaults to LlamaRack AUTODETECT, never Ollama", () => {
    const config = setupLocalConfig({ name: "test" } as never);
    expect(LOCAL_ONBOARDING_PROVIDER_TITLE).toBe("LlamaRack / llama.cpp");
    expect(config.models).toEqual([
      expect.objectContaining({ provider: "llamarack", model: "AUTODETECT" }),
    ]);
  });

  it("uses discovered LlamaRack names and ignores Ollama without legacy flag", () => {
    expect(
      setupLocalConfig({ name: "test" } as never, {
        provider: "ollama",
        chat: "discovered-a",
      }).models?.[0],
    ).toEqual(
      expect.objectContaining({ provider: "llamarack", model: "discovered-a" }),
    );
    expect(resolveLocalOnboardingProvider({ provider: "ollama" })).toBe(
      "llamarack",
    );
  });

  it("allows Ollama only with explicit legacy flag", () => {
    const config = setupLocalConfig({ name: "test" } as never, {
      provider: "ollama",
      legacyOllamaEnabled: true,
      chat: "discovered-a",
    });
    expect(config.models?.[0]).toEqual(
      expect.objectContaining({ provider: "ollama", model: "discovered-a" }),
    );
  });
});
