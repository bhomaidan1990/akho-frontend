import {
  ConfigResult,
  ConfigValidationError,
} from "@akho/contracts/config/yaml-schema/browser";
import { createSlice, PayloadAction } from "@reduxjs/toolkit";
import { BrowserSerializedContinueConfig } from "@akho/contracts";
import { instanceIdentityKey } from "@akho/contracts/llm/modelSelection";

function rebindSelectedByInstance(
  previous: BrowserSerializedContinueConfig,
  next: BrowserSerializedContinueConfig,
): BrowserSerializedContinueConfig {
  const selectedModelByRole = { ...next.selectedModelByRole };
  for (const role of Object.keys(selectedModelByRole) as Array<
    keyof typeof selectedModelByRole
  >) {
    const before = previous.selectedModelByRole[role];
    const key = before ? instanceIdentityKey(before) : undefined;
    if (!key) continue;
    const current = selectedModelByRole[role];
    if (current && instanceIdentityKey(current) !== key) continue;
    const matches = (next.modelsByRole[role] ?? []).filter(
      (model) => instanceIdentityKey(model) === key,
    );
    if (matches.length === 1) selectedModelByRole[role] = matches[0];
    else if (current && matches.length === 0) selectedModelByRole[role] = null;
  }
  return { ...next, selectedModelByRole };
}

export type ConfigState = {
  configError: ConfigValidationError[] | undefined;
  config: BrowserSerializedContinueConfig;
  loading: boolean;
};

export const EMPTY_CONFIG: BrowserSerializedContinueConfig = {
  slashCommands: [],
  tools: [],
  mcpServerStatuses: [],
  modelsByRole: {
    chat: [],
    apply: [],
    edit: [],
    summarize: [],
    autocomplete: [],
    rerank: [],
    embed: [],
  },
  selectedModelByRole: {
    chat: null,
    apply: null,
    edit: null,
    summarize: null,
    autocomplete: null,
    rerank: null,
    embed: null,
  },
  rules: [],
};

export const INITIAL_CONFIG_SLICE: ConfigState = {
  configError: undefined,
  config: EMPTY_CONFIG,
  loading: false,
};

export const configSlice = createSlice({
  name: "config",
  initialState: INITIAL_CONFIG_SLICE,
  reducers: {
    setConfigResult: (
      state,
      {
        payload: result,
      }: PayloadAction<ConfigResult<BrowserSerializedContinueConfig>>,
    ) => {
      const { config, errors } = result;
      if (!errors || errors.length === 0) {
        state.configError = undefined;
      } else {
        state.configError = errors;
      }

      // If an error is found in config on save,
      // We must invalidate the GUI config too,
      // Since core won't be able to load config
      // Don't invalidate the loaded config
      if (!config) {
        state.config = EMPTY_CONFIG;
      } else {
        state.config = rebindSelectedByInstance(state.config, config);
      }
      state.loading = false;
    },
    updateConfig: (
      state,
      { payload: config }: PayloadAction<BrowserSerializedContinueConfig>,
    ) => {
      state.config = rebindSelectedByInstance(state.config, config);
    },
    setConfigLoading: (state, { payload: loading }: PayloadAction<boolean>) => {
      state.loading = loading;
    },
  },
  selectors: {
    selectSelectedChatModelContextLength: (state): number | undefined => {
      return state.config.selectedModelByRole.chat?.contextLength;
    },
    selectSelectedChatModel: (state) => {
      return state.config.selectedModelByRole.chat;
    },
    selectUIConfig: (state) => {
      return state.config?.ui ?? null;
    },
  },
});

export const { updateConfig, setConfigResult, setConfigLoading } =
  configSlice.actions;

export const {
  selectSelectedChatModelContextLength,
  selectUIConfig,
  selectSelectedChatModel,
} = configSlice.selectors;

export default configSlice.reducer;
