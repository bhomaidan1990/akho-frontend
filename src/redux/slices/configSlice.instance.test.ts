import { describe, expect, it } from "vitest";
import { EMPTY_CONFIG, configSlice } from "./configSlice";
import { reasoningSettingKey } from "./uiSlice";

const before = {
  title: "Qwen Coder",
  displayName: "Qwen Coder",
  slug: "qwen-coder-old",
  model: "qwen-coder-old",
  provider: "openai",
  underlyingProviderName: "openai",
  endpoint: "http://127.0.0.1:8888/v1",
  instanceUuid: "uuid-1",
};
const renamed = {
  ...before,
  title: "Qwen Coder Renamed",
  displayName: "Qwen Coder Renamed",
  slug: "qwen-coder-new",
  model: "qwen-coder-new",
};

function configWith(models: unknown[], selected: unknown) {
  return {
    ...EMPTY_CONFIG,
    modelsByRole: { ...EMPTY_CONFIG.modelsByRole, chat: models },
    selectedModelByRole: {
      ...EMPTY_CONFIG.selectedModelByRole,
      chat: selected,
    },
  } as never;
}

describe("instance rename selection survival", () => {
  it("rebinds selection to renamed slug for same endpoint and UUID", () => {
    const state = configSlice.reducer(
      undefined,
      configSlice.actions.updateConfig(configWith([before], before)),
    );
    const next = configSlice.reducer(
      state,
      configSlice.actions.updateConfig(configWith([renamed], null)),
    );
    expect(next.config.selectedModelByRole.chat?.model).toBe("qwen-coder-new");
  });

  it("replaces a stale selected object with the fresh renamed entry", () => {
    const state = configSlice.reducer(
      undefined,
      configSlice.actions.updateConfig(configWith([before], before)),
    );
    const next = configSlice.reducer(
      state,
      configSlice.actions.updateConfig(configWith([renamed], before)),
    );
    expect(next.config.selectedModelByRole.chat).toBe(renamed);
  });

  it("clears stale selection when the instance disappears", () => {
    const state = configSlice.reducer(
      undefined,
      configSlice.actions.updateConfig(configWith([before], before)),
    );
    const next = configSlice.reducer(
      state,
      configSlice.actions.updateConfig(configWith([], before)),
    );
    expect(next.config.selectedModelByRole.chat).toBeNull();
  });

  it("does not override an explicit selection of another instance", () => {
    const other = { ...renamed, instanceUuid: "uuid-2", model: "other" };
    const state = configSlice.reducer(
      undefined,
      configSlice.actions.updateConfig(configWith([before], before)),
    );
    const next = configSlice.reducer(
      state,
      configSlice.actions.updateConfig(configWith([renamed, other], other)),
    );
    expect(next.config.selectedModelByRole.chat).toBe(other);
  });

  it("reasoning setting key survives slug rename", () => {
    expect(reasoningSettingKey(before)).toBe(reasoningSettingKey(renamed));
    expect(reasoningSettingKey(before)).toContain("uuid-1");
  });
});
