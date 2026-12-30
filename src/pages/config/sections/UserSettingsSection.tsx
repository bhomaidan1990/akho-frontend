import {
  SharedConfigSchema,
  modifyAnyConfigWithSharedConfig,
} from "@akho/contracts/config/sharedConfig";
import {
  MAX_AUTO_COMPACT_THRESHOLD_PERCENT,
  MIN_AUTO_COMPACT_THRESHOLD_PERCENT,
  resolveAutoCompactSettings,
} from "@akho/contracts/util/compactionPolicy";
import type { OrchestrationRuntimeState } from "@akho/contracts/subagents/orchestrationRuntime";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { Card, Toggle, useFontSize } from "../../../components/ui";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../../../redux/hooks";
import { updateConfig } from "../../../redux/slices/configSlice";
import {
  getCloudRequestLimit,
  getLocalRequestLimit,
} from "../../../redux/modelQueue";
import { getPlanCheckAttempts } from "../../../util/clientTools/planCheck";
import { setLocalStorage } from "../../../util/localStorage";
import { resolvePlanSwitchPreference } from "../../../util/planSuggestion";
import { ConfigHeader } from "../components/ConfigHeader";
import { UserSetting } from "../components/UserSetting";

export function UserSettingsSection() {
  /////// User settings section //////
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const config = useAppSelector((state) => state.config.config);

  const [showExperimental, setShowExperimental] = useState(false);
  const [runtimeState, setRuntimeState] = useState<OrchestrationRuntimeState>();
  const [runtimeStateStatus, setRuntimeStateStatus] = useState<
    "idle" | "loading" | "ready" | "error"
  >("idle");

  const selectedChatModel = config.selectedModelByRole.chat;
  const runtimeRequestKey = JSON.stringify({
    selectedModel: selectedChatModel
      ? {
          title: selectedChatModel.title,
          model: selectedChatModel.model,
          provider: selectedChatModel.provider,
          underlyingProviderName: selectedChatModel.underlyingProviderName,
          apiHost: (() => {
            try {
              return selectedChatModel.apiBase
                ? new URL(selectedChatModel.apiBase).host
                : undefined;
            } catch {
              return "invalid-api-base";
            }
          })(),
          origin: selectedChatModel.origin,
          originName: selectedChatModel.originName,
        }
      : null,
    orchestrationFlags: {
      enableSubagentsPhaseA: config.experimental?.enableSubagentsPhaseA,
      enableSubagentsPhaseB: config.experimental?.enableSubagentsPhaseB,
      enableSubagentsPhaseBTestExecution:
        config.experimental?.enableSubagentsPhaseBTestExecution,
      enableSubagentsPhaseC: config.experimental?.enableSubagentsPhaseC,
      enableDecompositionPlanning:
        config.experimental?.enableDecompositionPlanning,
      enableParallelReadOnlyWorkers:
        config.experimental?.enableParallelReadOnlyWorkers,
    },
    workerCapacity: config.experimental?.workerCapacity,
    subagentsMaxWorkers: config.experimental?.subagentsMaxWorkers,
    subagentsMaxWriters: config.experimental?.subagentsMaxWriters,
  });

  const runtimeRequestSeq = useRef(0);
  const refreshOrchestrationState = useCallback(async () => {
    const seq = ++runtimeRequestSeq.current;
    setRuntimeStateStatus("loading");
    try {
      const result = await ideMessenger.request(
        "subagents/getOrchestrationState",
        undefined,
      );
      if (seq !== runtimeRequestSeq.current) {
        return;
      }
      if (result.status === "success") {
        setRuntimeState(result.content);
        setRuntimeStateStatus("ready");
      } else {
        setRuntimeState(undefined);
        setRuntimeStateStatus("error");
      }
    } catch {
      if (seq !== runtimeRequestSeq.current) {
        return;
      }
      setRuntimeState(undefined);
      setRuntimeStateStatus("error");
    }
  }, [ideMessenger]);

  useEffect(() => {
    void refreshOrchestrationState();
  }, [refreshOrchestrationState, runtimeRequestKey]);

  function handleUpdate(sharedConfig: SharedConfigSchema) {
    // Optimistic update
    const updatedConfig = modifyAnyConfigWithSharedConfig(config, sharedConfig);
    dispatch(updateConfig(updatedConfig));
    // IMPORTANT no need for model role updates (separate logic for selected model roles)
    // simply because this function won't be used to update model roles

    const subagentConfigKeys = [
      "enableSubagentsPhaseA",
      "enableDecompositionPlanning",
      "enableParallelReadOnlyWorkers",
      "enableSubagentsPhaseB",
      "enableSubagentsPhaseBTestExecution",
      "enableSubagentsPhaseC",
      "subagentsMaxWorkers",
      "subagentsMaxWriters",
    ];
    if (
      !Object.keys(sharedConfig).some((key) => subagentConfigKeys.includes(key))
    ) {
      ideMessenger.post("config/updateSharedConfig", sharedConfig);
      return;
    }
    void (async () => {
      try {
        await ideMessenger.request("config/updateSharedConfig", sharedConfig);
      } catch {
        // Refresh below still renders the backend state as it stands.
      }
      await refreshOrchestrationState();
    })();
  }

  // Disable autocomplete
  const disableAutocompleteInFiles = (
    config.tabAutocompleteOptions?.disableInFiles ?? []
  ).join(", ");
  const [formDisableAutocomplete, setFormDisableAutocomplete] = useState(
    disableAutocompleteInFiles,
  );

  useEffect(() => {
    // Necessary so that reformatted/trimmed values don't cause dirty state
    setFormDisableAutocomplete(disableAutocompleteInFiles);
  }, [disableAutocompleteInFiles]);

  // Workspace prompts
  const promptPath = config.experimental?.promptPath || "";

  // TODO defaults are in multiple places, should be consolidated and probably not explicit here
  const showSessionTabs = config.ui?.showSessionTabs ?? false;
  const continueAfterToolRejection =
    config.ui?.continueAfterToolRejection ?? false;
  const planCheckAttempts = getPlanCheckAttempts(config);
  const codeWrap = config.ui?.codeWrap ?? false;
  const showChatScrollbar = config.ui?.showChatScrollbar ?? false;
  const readResponseTTS = config.experimental?.readResponseTTS ?? false;
  const displayRawMarkdown = config.ui?.displayRawMarkdown ?? false;
  const disableSessionTitles = config.disableSessionTitles ?? false;
  const compressToolOutputs =
    config.experimental?.toolOutputCompression?.enabled !== false;
  const autoCompact = resolveAutoCompactSettings(config.experimental);
  const autoCompactOptions: { label: string; value: string }[] = [];
  for (
    let percent = MIN_AUTO_COMPACT_THRESHOLD_PERCENT;
    percent <= MAX_AUTO_COMPACT_THRESHOLD_PERCENT;
    percent += 5
  ) {
    autoCompactOptions.push({ label: `${percent}%`, value: String(percent) });
  }
  const enableSkillCatalog = config.experimental?.enableSkillCatalog ?? false;
  const enableExperimentalTools =
    config.experimental?.enableExperimentalTools ?? false;
  const enableSubagentsPhaseA =
    config.experimental?.enableSubagentsPhaseA ?? false;
  const enableDecompositionPlanning =
    config.experimental?.enableDecompositionPlanning ?? false;
  const enableParallelReadOnlyWorkers =
    config.experimental?.enableParallelReadOnlyWorkers ?? false;
  const enableSubagentsPhaseB =
    config.experimental?.enableSubagentsPhaseB ?? false;
  const enableSubagentsPhaseBTestExecution =
    config.experimental?.enableSubagentsPhaseBTestExecution ?? false;
  const enableSubagentsPhaseC =
    config.experimental?.enableSubagentsPhaseC ?? false;
  const orchestration = runtimeState?.availability;
  const subagentsMaxWorkers =
    config.experimental?.subagentsMaxWorkers ??
    orchestration?.researchWorkerLimit ??
    3;
  const subagentsMaxWriters =
    config.experimental?.subagentsMaxWriters ?? orchestration?.writerLimit ?? 2;
  const onlyUseSystemMessageTools =
    config.experimental?.onlyUseSystemMessageTools ?? false;
  const codebaseToolCallingOnly =
    config.experimental?.codebaseToolCallingOnly ?? false;
  const allowAnonymousTelemetry = config.allowAnonymousTelemetry ?? true;

  const useAutocompleteMultilineCompletions =
    config.tabAutocompleteOptions?.multilineCompletions ?? "auto";
  const modelTimeout = config.tabAutocompleteOptions?.modelTimeout ?? 150;
  const debounceDelay = config.tabAutocompleteOptions?.debounceDelay ?? 250;
  const fontSize = useFontSize();

  const cancelChangeDisableAutocomplete = () => {
    setFormDisableAutocomplete(disableAutocompleteInFiles);
  };
  const handleDisableAutocompleteSubmit = () => {
    handleUpdate({
      disableAutocompleteInFiles: formDisableAutocomplete
        .split(",")
        .map((val) => val.trim())
        .filter((val) => !!val),
    });
  };

  const disableTelemetryToggle = false;
  const availabilityRows = orchestration
    ? ([
        {
          id: "orchestration-status-fleet",
          label: "Fleet of agents",
          state: orchestration.fleet,
        },
        {
          id: "orchestration-status-research-workers",
          label: "Read-only research workers",
          state: orchestration.researchWorkers,
        },
        {
          id: "orchestration-status-write-workers",
          label: "Isolated write workers",
          state: orchestration.writeWorkers,
        },
        {
          id: "orchestration-status-research-plan-decomposition",
          label: "Research-plan decomposition",
          state: orchestration.researchPlanDecomposition,
        },
        {
          id: "orchestration-status-write-plan-decomposition",
          label: "Write-plan decomposition",
          state: orchestration.writePlanDecomposition,
        },
        {
          id: "orchestration-status-parallel-plan-research",
          label: "Parallel research-plan subtasks",
          state: orchestration.parallelResearchPlanSubtasks,
        },
        {
          id: "orchestration-status-research-batches",
          label: "Regular multi-task research batches",
          state: orchestration.researchBatchWorkers,
        },
        {
          id: "orchestration-status-async-research",
          label: "Asynchronous research launch",
          state: orchestration.asynchronousResearchLaunch,
        },
        {
          id: "orchestration-status-run-tracking",
          label: "Run tracking and control",
          state: orchestration.runTrackingAndControl,
        },
        {
          id: "orchestration-status-parallel-writers",
          label: "Parallel write scheduling",
          state: orchestration.parallelWriters,
        },
        {
          id: "orchestration-status-host-tests",
          label: "Host test execution",
          state: orchestration.hostTestExecution,
        },
      ] as const)
    : [];

  return (
    <div>
      <div className="flex flex-col">
        <ConfigHeader title="User Settings" />
        <div className="space-y-6">
          {/* Chat Interface Settings */}
          <div>
            <ConfigHeader title="Chat" variant="sm" />
            <Card>
              <div className="flex flex-col gap-4">
                <UserSetting
                  type="toggle"
                  title="Show Session Tabs"
                  description="Displays tabs above the chat as an alternative way to organize and access your sessions."
                  value={showSessionTabs}
                  onChange={(value) => handleUpdate({ showSessionTabs: value })}
                />
                <UserSetting
                  type="toggle"
                  title="Wrap Codeblocks"
                  description="Wraps long lines in code blocks instead of showing horizontal scroll."
                  value={codeWrap}
                  onChange={(value) => handleUpdate({ codeWrap: value })}
                />
                <UserSetting
                  type="toggle"
                  title="Show Chat Scrollbar"
                  description="Enables a scrollbar in the chat window."
                  value={showChatScrollbar}
                  onChange={(value) =>
                    handleUpdate({ showChatScrollbar: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Text-to-Speech Output"
                  description="Reads LLM responses aloud with TTS."
                  value={readResponseTTS}
                  onChange={(value) => handleUpdate({ readResponseTTS: value })}
                />
                <UserSetting
                  type="toggle"
                  title="Enable Session Titles"
                  description="Generates summary titles for each chat session after the first message, using the current Chat model."
                  value={!disableSessionTitles}
                  onChange={(value) =>
                    handleUpdate({ disableSessionTitles: !value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Auto-compact"
                  description="Replaces older messages with a summary when the context fills up. The originals stay visible, and deleting the summary brings them back."
                  value={autoCompact.enabled}
                  onChange={(value) =>
                    handleUpdate({ autoCompactEnabled: value })
                  }
                />
                <UserSetting
                  type="select"
                  title="Compact At"
                  description="Share of the model's usable context."
                  value={String(autoCompact.thresholdPercent)}
                  disabled={!autoCompact.enabled}
                  options={autoCompactOptions}
                  onChange={(value) =>
                    handleUpdate({ autoCompactThresholdPercent: Number(value) })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Compress Tool Outputs"
                  description="On by default. Shortens and caps long terminal, file, web and MCP results before the model reads them, to save tokens. Caps are tuned for a 32768-token context; with a large-context model the model can expand omitted parts on request, or turn this off to send full tool results."
                  value={compressToolOutputs}
                  onChange={(value) =>
                    handleUpdate({ enableToolOutputCompression: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Search Skill Catalog"
                  description="Lets the agent find skills that are not installed and ask you to install one. Downloads a list of about 3,900 third-party skills from GitHub on first use. Searches stay on this computer."
                  value={enableSkillCatalog}
                  onChange={(value) =>
                    handleUpdate({ enableSkillCatalog: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Format Markdown"
                  description="If off, shows responses as raw text."
                  value={!displayRawMarkdown}
                  onChange={(value) =>
                    handleUpdate({ displayRawMarkdown: !value })
                  }
                />
              </div>
            </Card>
          </div>

          {/* Appearance Settings */}
          <div>
            <ConfigHeader title="Appearance" variant="sm" />
            <Card>
              <div className="flex flex-col gap-4">
                <UserSetting
                  type="number"
                  title="Font Size"
                  description="Specifies base font size for UI elements."
                  value={fontSize}
                  onChange={(val) => {
                    setLocalStorage("fontSize", val);
                    handleUpdate({ fontSize: val });
                  }}
                  min={7}
                  max={50}
                />
              </div>
            </Card>
          </div>

          {/* Autocomplete Settings */}
          <div>
            <ConfigHeader title="Autocomplete" variant="sm" />
            <Card>
              <div className="flex flex-col gap-4">
                <UserSetting
                  type="select"
                  title="Multiline Autocompletions"
                  description="Controls multiline completions for autocomplete."
                  value={useAutocompleteMultilineCompletions}
                  onChange={(value) =>
                    handleUpdate({
                      useAutocompleteMultilineCompletions: value as
                        "auto" | "always" | "never",
                    })
                  }
                  options={[
                    { label: "Auto", value: "auto" },
                    { label: "Always", value: "always" },
                    { label: "Never", value: "never" },
                  ]}
                />
                <UserSetting
                  type="number"
                  title="Autocomplete Timeout (ms)"
                  description="Maximum time in milliseconds for autocomplete request/retrieval."
                  value={modelTimeout}
                  onChange={(val) => handleUpdate({ modelTimeout: val })}
                  min={100}
                  max={5000}
                />
                <UserSetting
                  type="number"
                  title="Autocomplete Debounce (ms)"
                  description="Minimum time in milliseconds to trigger an autocomplete request after a change."
                  value={debounceDelay}
                  onChange={(val) => handleUpdate({ debounceDelay: val })}
                  min={0}
                  max={2500}
                />
                <UserSetting
                  type="input"
                  title="Disable autocomplete in files"
                  description="List of comma-separated glob pattern to disable autocomplete in matching files."
                  placeholder="**/*.(txt,md)"
                  value={formDisableAutocomplete}
                  onChange={setFormDisableAutocomplete}
                  onSubmit={handleDisableAutocompleteSubmit}
                  onCancel={cancelChangeDisableAutocomplete}
                  isDirty={
                    formDisableAutocomplete !== disableAutocompleteInFiles
                  }
                  isValid={formDisableAutocomplete.trim() !== ""}
                />
              </div>
            </Card>
          </div>

          {/* Subagents Settings */}
          <div>
            <ConfigHeader title="Subagents" variant="sm" />
            <Card>
              <div className="flex flex-col gap-x-1 gap-y-4">
                <p className="text-xs leading-relaxed text-description">
                  Capability state below comes from the backend and is
                  authoritative. Available does not authorize a run: tool
                  permission, plan approval, and Apply/Reject gates still apply.
                  Host test execution stays off unless you enable it.
                </p>
                <UserSetting
                  type="toggle"
                  title="Enable read-only research workers"
                  description={`Phase A. Allows read-only workers for independent research. Regular multi-task research batches and validated research plans can use up to ${subagentsMaxWorkers} workers, subject to trusted host capacity.`}
                  value={enableSubagentsPhaseA}
                  ariaDescribedBy="orchestration-status-research-workers orchestration-status-research-batches orchestration-status-research-plan-decomposition orchestration-runtime-research-capacity"
                  onChange={(value) =>
                    handleUpdate({ enableSubagentsPhaseA: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Enable task decomposition"
                  description="Allows validated multi-step plans to be decomposed. Eligible Plan-to-Act research tasks can be dispatched to read-only workers when that capability is enabled; implementation tasks remain on the separate write path, with human approval for applied changes."
                  value={enableDecompositionPlanning}
                  ariaDescribedBy="orchestration-status-research-plan-decomposition orchestration-status-write-plan-decomposition orchestration-runtime-research-capacity orchestration-runtime-write-capacity"
                  onChange={(value) =>
                    handleUpdate({ enableDecompositionPlanning: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Run independent research-plan subtasks in parallel"
                  description="Only affects validated research plans: independent ready subtasks may run concurrently, bounded by the research worker cap and trusted host capacity. This does not control regular multi-task research batches."
                  value={enableParallelReadOnlyWorkers}
                  ariaDescribedBy="orchestration-status-parallel-plan-research orchestration-runtime-research-capacity"
                  onChange={(value) =>
                    handleUpdate({ enableParallelReadOnlyWorkers: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Enable isolated write workers"
                  description={`Phase B. Allows one-task writes in isolated git worktrees with human Apply/Reject. Parallel write batches are capped at ${subagentsMaxWriters} concurrent writer(s) (default 2, hard maximum 3); trusted host capacity can lower the effective limit.`}
                  value={enableSubagentsPhaseB}
                  ariaDescribedBy="orchestration-status-write-workers orchestration-status-write-plan-decomposition orchestration-runtime-write-capacity"
                  onChange={(value) =>
                    handleUpdate({ enableSubagentsPhaseB: value })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Allow write workers to run tests (host execution)"
                  description="Phase B, default off. Allows repository test scripts to execute with your user permissions. This is not an OS sandbox; leave off unless you trust the repository code."
                  value={enableSubagentsPhaseBTestExecution}
                  ariaDescribedBy="orchestration-status-host-tests"
                  onChange={(value) =>
                    handleUpdate({
                      enableSubagentsPhaseBTestExecution: value,
                    })
                  }
                />
                <UserSetting
                  type="toggle"
                  title="Enable async research, run tracking, and parallel writers"
                  description="Phase C. Enables asynchronous return for regular research batches, durable run inspection/cancel/retry controls, and parallel write scheduling when isolated write workers and trusted host capacity allow it."
                  value={enableSubagentsPhaseC}
                  ariaDescribedBy="orchestration-status-async-research orchestration-status-run-tracking orchestration-status-parallel-writers orchestration-runtime-research-capacity orchestration-runtime-write-capacity"
                  onChange={(value) =>
                    handleUpdate({ enableSubagentsPhaseC: value })
                  }
                />
                <UserSetting
                  type="select"
                  title="Maximum research workers"
                  description="Configured cap for read-only research workers (default 3, hard maximum 3). Trusted host capacity can lower effective concurrency."
                  value={String(subagentsMaxWorkers)}
                  ariaDescribedBy="orchestration-status-research-workers orchestration-runtime-research-capacity"
                  options={[
                    { label: "1", value: "1" },
                    { label: "2", value: "2" },
                    { label: "3", value: "3" },
                  ]}
                  onChange={(value) =>
                    handleUpdate({ subagentsMaxWorkers: Number(value) })
                  }
                />
                <UserSetting
                  type="select"
                  title="Maximum write workers"
                  description="Configured cap for isolated write workers (default 2, hard maximum 3). Parallel scheduling also needs Phase C and trusted host capacity."
                  value={String(subagentsMaxWriters)}
                  ariaDescribedBy="orchestration-status-parallel-writers orchestration-runtime-write-capacity"
                  options={[
                    { label: "1", value: "1" },
                    { label: "2", value: "2" },
                    { label: "3", value: "3" },
                  ]}
                  onChange={(value) =>
                    handleUpdate({ subagentsMaxWriters: Number(value) })
                  }
                />
                <section
                  role="region"
                  aria-labelledby="orchestration-availability-title"
                  className="rounded border border-border p-3"
                >
                  <h3
                    id="orchestration-availability-title"
                    className="mb-2 text-sm font-medium"
                  >
                    Effective orchestration state
                  </h3>
                  {availabilityRows.length === 0 && (
                    <p
                      role="status"
                      aria-live="polite"
                      className="mb-2 text-xs text-description"
                    >
                      {runtimeStateStatus === "error"
                        ? "Backend capability state could not be loaded. No capability is assumed available."
                        : "Loading backend capability state."}
                    </p>
                  )}
                  <ul
                    aria-label="Orchestration capability states"
                    className="space-y-2"
                  >
                    {availabilityRows.map((row) => {
                      const stateLabel =
                        row.state.status === "enabled"
                          ? "Available"
                          : row.state.status === "requires"
                            ? "Needs prerequisite"
                            : row.state.status === "serial"
                              ? "Serial"
                              : "Off";
                      return (
                        <li
                          key={row.id}
                          id={row.id}
                          role="status"
                          aria-live="polite"
                          aria-atomic="true"
                          className="rounded border border-border px-2 py-1.5 text-xs"
                        >
                          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                            <span className="font-medium">{row.label}</span>
                            <span className="shrink-0 font-semibold">
                              {stateLabel}
                            </span>
                          </div>
                          <p className="mt-0.5 leading-relaxed text-description">
                            {row.state.explanation}
                          </p>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="mt-3 border-t border-border pt-3">
                    <h4 className="mb-2 text-sm font-medium">
                      Selected model and effective capacity
                    </h4>
                    {runtimeStateStatus === "loading" && (
                      <p
                        role="status"
                        aria-live="polite"
                        className="text-xs text-description"
                      >
                        Loading selected model capacity…
                      </p>
                    )}
                    {runtimeStateStatus === "error" && (
                      <p
                        role="status"
                        aria-live="polite"
                        className="text-xs text-description"
                      >
                        Effective capacity could not be loaded. Dispatch remains
                        fail-closed when trusted capacity is unavailable.
                      </p>
                    )}
                    {runtimeStateStatus === "ready" && runtimeState && (
                      <ul className="space-y-2">
                        <li
                          id="orchestration-runtime-selected-model"
                          role="status"
                          aria-live="polite"
                          className="rounded border border-border px-2 py-1.5 text-xs"
                        >
                          <span className="font-medium">
                            Selected chat model
                          </span>
                          <p className="mt-0.5 leading-relaxed text-description">
                            {runtimeState.selectedModel
                              ? `${runtimeState.selectedModel.title} · origin ${runtimeState.selectedModel.origin}`
                              : (runtimeState.unavailableReason ??
                                "No chat model is selected.")}
                          </p>
                        </li>
                        <li
                          id="orchestration-runtime-research-capacity"
                          role="status"
                          aria-live="polite"
                          aria-atomic="true"
                          className="rounded border border-border px-2 py-1.5 text-xs"
                        >
                          <span className="font-medium">
                            Research worker capacity
                          </span>
                          <p className="mt-0.5 leading-relaxed text-description">
                            {runtimeState.research?.explanation ??
                              runtimeState.unavailableReason ??
                              "Research capacity is unavailable."}
                          </p>
                        </li>
                        <li
                          id="orchestration-runtime-write-capacity"
                          role="status"
                          aria-live="polite"
                          aria-atomic="true"
                          className="rounded border border-border px-2 py-1.5 text-xs"
                        >
                          <span className="font-medium">
                            Isolated write capacity
                          </span>
                          <p className="mt-0.5 leading-relaxed text-description">
                            {runtimeState.writes?.explanation ??
                              runtimeState.unavailableReason ??
                              "Write capacity is unavailable."}
                          </p>
                        </li>
                      </ul>
                    )}
                    {runtimeStateStatus === "idle" && (
                      <p className="text-xs text-description">
                        Selected model capacity has not loaded yet.
                      </p>
                    )}
                  </div>
                </section>
              </div>
            </Card>
          </div>

          {/* Experimental Settings */}
          <div>
            <ConfigHeader title="Experimental" variant="sm" />
            <Card>
              <Toggle
                isOpen={showExperimental}
                onToggle={() => setShowExperimental(!showExperimental)}
                title="Show Experimental Settings"
              >
                <div className="flex flex-col gap-x-1 gap-y-4">
                  <UserSetting
                    type="toggle"
                    title="Enable experimental tools"
                    description=" enables access to experimental tools that are still in development."
                    value={enableExperimentalTools}
                    onChange={(value) =>
                      handleUpdate({ enableExperimentalTools: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Only use system message tools"
                    description=" Continue will not attempt to use native tool calling and will only use system message tools."
                    value={onlyUseSystemMessageTools}
                    onChange={(value) =>
                      handleUpdate({ onlyUseSystemMessageTools: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Codebase tool: tool-based retrieval only"
                    description=" the codebase Agent tool uses tool-based retrieval instead of embeddings and full-text search."
                    value={codebaseToolCallingOnly}
                    onChange={(value) =>
                      handleUpdate({ codebaseToolCallingOnly: value })
                    }
                  />
                  <UserSetting
                    type="toggle"
                    title="Stream after tool rejection"
                    description=" streaming will continue after the tool call is rejected."
                    value={continueAfterToolRejection}
                    onChange={(value) =>
                      handleUpdate({ continueAfterToolRejection: value })
                    }
                  />
                  <UserSetting
                    type="select"
                    title="Complex requests"
                    description="Your message appears in chat immediately. Before tools run, Ask offers a Plan choice for 10 seconds, Never stays in Agent, and Always selects Plan when the assessment recommends it. Skip continues in Agent, an expired choice routes to Plan, and assessment failure routes to Plan instead of textual Agent planning."
                    value={resolvePlanSwitchPreference(config.ui)}
                    onChange={(value) =>
                      handleUpdate({
                        planSwitchPreference: value as
                          "ask" | "never" | "always",
                        suggestPlan: value !== "never",
                      })
                    }
                    options={[
                      { label: "Ask", value: "ask" },
                      { label: "Never", value: "never" },
                      { label: "Always", value: "always" },
                    ]}
                  />
                  <UserSetting
                    type="number"
                    title="Plan check attempts"
                    description=" a plan task is blocked and the run stops after this many failed checks."
                    value={planCheckAttempts}
                    onChange={(value) =>
                      handleUpdate({ planCheckAttempts: value })
                    }
                    min={1}
                    max={10}
                  />
                  <UserSetting
                    type="number"
                    title="Local model requests at once"
                    description=" chats that use the same Ollama server wait for each other above this number."
                    value={getLocalRequestLimit(config.ui)}
                    onChange={(value) =>
                      handleUpdate({ localRequestLimit: value })
                    }
                    min={1}
                    max={10}
                  />
                  <UserSetting
                    type="number"
                    title="Cloud model requests at once"
                    description=" chats that use other providers wait for each other above this number."
                    value={getCloudRequestLimit(config.ui)}
                    onChange={(value) =>
                      handleUpdate({ cloudRequestLimit: value })
                    }
                    min={1}
                    max={10}
                  />
                </div>
              </Toggle>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
