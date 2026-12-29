import { GlobeAltIcon } from "@heroicons/react/24/outline";
import { Tool } from "@akho/contracts";
import { modelSupportsReasoning } from "@akho/contracts/llm/modelCapabilities";
import { BuiltInToolNames } from "@akho/contracts/tools/builtIn";
import {
  modifyAnyConfigWithSharedConfig,
  SharedConfigSchema,
} from "@akho/contracts/config/sharedConfig";
import {
  normalizeWebSearchOrder,
  WEB_SEARCH_ENGINES,
  WEB_SEARCH_STATE_LABELS,
  webSearchChipLabel,
  webSearchEngine,
  webSearchLowCredit,
  WebSearchEngineId,
  WebSearchStatus,
} from "@akho/contracts/webSearch/engines";
import {
  ComponentType,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation } from "react-router-dom";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import {
  selectSelectedChatModel,
  updateConfig,
} from "../redux/slices/configSlice";
import { setHasReasoningEnabled } from "../redux/slices/sessionSlice";
import {
  DEFAULT_TOOL_SETTING,
  reasoningSettingKey,
  setReasoningSetting,
  setToolPolicy,
  toolDefinition,
} from "../redux/slices/uiSlice";
import { isDesktopShell } from "../util";
import { ToolTip } from "./gui/Tooltip";
import { BrainIcon } from "./svg/BrainIcon";
import { formatCredits } from "./WebReaderCredits";
import { formatCountedBytes, webActivityLabel } from "../util/runActivity";
import type { WebActivityMetrics } from "@akho/contracts";
import { WebSearchEngineIcon } from "./WebSearchEngineIcon";

type IconType = ComponentType<{ className?: string }>;

const BUILT_IN_TOOLS: { toolName: string; label: string; icon: IconType }[] = [
  { toolName: BuiltInToolNames.SearchWeb, label: "Web", icon: GlobeAltIcon },
];

interface RailButtonProps {
  label: string;
  tooltip: string;
  icon: IconType;
  enabled: boolean;
  onToggle: () => void;
  testId: string;
  disabled?: boolean;
}

function RailButton({
  label,
  tooltip,
  icon: Icon,
  enabled,
  onToggle,
  testId,
  disabled,
}: RailButtonProps) {
  const desktop = isDesktopShell();
  return (
    <ToolTip place={desktop ? "top" : "left"} content={tooltip}>
      <button
        type="button"
        data-testid={testId}
        aria-pressed={enabled}
        aria-label={`${label}: ${tooltip}`}
        title={tooltip}
        aria-disabled={disabled}
        onClick={disabled ? undefined : onToggle}
        className={`relative flex h-[52px] w-[54px] flex-col items-center justify-center gap-1 rounded-[10px] border border-solid px-0 transition-colors duration-150 ${
          enabled
            ? "cursor-pointer border-[#7c8cff] bg-[#e3e7f7] text-foreground dark:border-[#4b56a8] dark:bg-[#1d2340]"
            : "cursor-pointer border-transparent bg-transparent text-description-muted hover:text-foreground"
        } ${disabled ? "!cursor-not-allowed" : ""}`}
      >
        <Icon className="h-5 w-5" />
        <span className="max-w-12 truncate text-[11px] leading-tight">
          {label}
        </span>
      </button>
    </ToolTip>
  );
}

/**
 * Latest completed search_web call as "toolCallId|engineId", so the
 * chip can name the engine that actually answered (fallback included)
 * and refresh credits after a search. Primitive selector output keeps
 * streaming rerenders out of the rail.
 */
function selectLatestSearch(store: {
  session: { history: { toolCallStates?: any[] }[] };
}): string {
  const history = store.session.history;
  for (let i = history.length - 1; i >= 0; i--) {
    const states = history[i].toolCallStates ?? [];
    for (let j = states.length - 1; j >= 0; j--) {
      const state = states[j];
      if (
        state.toolCall?.function?.name !== BuiltInToolNames.SearchWeb ||
        state.status !== "done"
      ) {
        continue;
      }
      const text = (state.output ?? [])
        .map((item: any) => item.content ?? "")
        .join("\n")
        .slice(0, 4000);
      const named =
        text.match(/Results below are from ([^.]+)\./)?.[1]?.trim() ??
        text.match(/^Source: ([^\n(]+)/m)?.[1]?.trim();
      const engine = WEB_SEARCH_ENGINES.find((e) => e.name === named);
      return `${state.toolCallId}|${engine?.id ?? ""}`;
    }
  }
  return "";
}

function selectLatestWebActivity(store: {
  session: { history: { toolCallStates?: any[] }[] };
}): string {
  const history = store.session.history;
  for (let i = history.length - 1; i >= 0; i--) {
    const states = history[i].toolCallStates ?? [];
    for (let j = states.length - 1; j >= 0; j--) {
      const state = states[j];
      const name = state.toolCall?.function?.name;
      if (
        (name === BuiltInToolNames.SearchWeb ||
          name === BuiltInToolNames.FetchUrlContent) &&
        state.webActivity
      ) {
        return JSON.stringify(state.webActivity);
      }
    }
  }
  return "";
}

export function ToolRail() {
  const dispatch = useAppDispatch();
  const location = useLocation();
  const ideMessenger = useContext(IdeMessengerContext);
  const model = useAppSelector(selectSelectedChatModel);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const hasReasoningEnabled = useAppSelector(
    (store) => store.session.hasReasoningEnabled,
  );
  const tools = useAppSelector((store) => store.config.config.tools as Tool[]);
  const experimental = useAppSelector(
    (store) => store.config.config.experimental,
  );
  const toolSettings = useAppSelector((store) => store.ui.toolSettings);
  const toolGroupSettings = useAppSelector(
    (store) => store.ui.toolGroupSettings,
  );
  const latestSearch = useAppSelector(selectLatestSearch);
  const latestWebActivityJson = useAppSelector(selectLatestWebActivity);
  const webActivity: WebActivityMetrics | undefined = latestWebActivityJson
    ? JSON.parse(latestWebActivityJson)
    : undefined;
  const [webStatus, setWebStatus] = useState<WebSearchStatus>();
  const config = useAppSelector((store) => store.config.config);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerAnchor, setPickerAnchor] = useState<{
    left: number;
    bottom: number;
  }>();
  const [pickerBusy, setPickerBusy] = useState<WebSearchEngineId>();
  const [pickerMessage, setPickerMessage] = useState("");
  const pickerRef = useRef<HTMLDivElement>(null);
  const engineButtonRef = useRef<HTMLButtonElement>(null);

  const selected = experimental?.webSearchPreset ?? "exa";
  const order = useMemo(
    () => normalizeWebSearchOrder(experimental?.webSearchOrder, selected),
    [experimental?.webSearchOrder, selected],
  );
  const orderKey = order.join(",");
  const connectedKey = (experimental?.webSearchConnectedEngines ?? []).join(
    ",",
  );

  // Search Web is readonly and active in Chat mode too, so its toggle
  // must stay visible there instead of disappearing with the mode.
  const toolsAvailable = !isInEdit;
  const supportsReasoning = modelSupportsReasoning(model);

  const builtIns = toolsAvailable
    ? BUILT_IN_TOOLS.flatMap((entry) => {
        const tool = tools.find((t) => t.function.name === entry.toolName);
        return tool ? [{ ...entry, tool }] : [];
      })
    : [];

  const hasWebTool = builtIns.length > 0;
  useEffect(() => {
    if (!hasWebTool) {
      return;
    }
    let cancelled = false;
    void ideMessenger
      .request("webSearch/getStatus", undefined)
      .then((result) => {
        if (!cancelled && result.status === "success") {
          setWebStatus(result.content);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // Refresh on mount, engine order or connection change, return from
    // Settings, and after a completed search. No polling.
  }, [
    hasWebTool,
    ideMessenger,
    orderKey,
    connectedKey,
    location.pathname,
    latestSearch,
  ]);

  // Engine that actually answered the latest search wins until the
  // user changes the order, then the new primary shows immediately.
  const [usedEngine, setUsedEngine] = useState<{
    id: WebSearchEngineId;
    orderKey: string;
  }>();
  useEffect(() => {
    const engineId = latestSearch.split("|")[1];
    if (engineId) {
      setUsedEngine({
        id: engineId as WebSearchEngineId,
        orderKey,
      });
    }
    // orderKey is read for the snapshot, not a trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latestSearch]);

  useEffect(() => {
    if (!pickerOpen) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPickerOpen(false);
        engineButtonRef.current?.focus();
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (
        pickerRef.current &&
        !pickerRef.current.contains(event.target as Node)
      ) {
        setPickerOpen(false);
      }
    };
    const onResize = () => setPickerOpen(false);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("resize", onResize);
    };
  }, [pickerOpen]);

  if (!supportsReasoning && !builtIns.length) {
    return null;
  }

  const toggleReasoning = () => {
    dispatch(setHasReasoningEnabled(!hasReasoningEnabled));
    if (model) {
      dispatch(
        setReasoningSetting({
          modelTitle: reasoningSettingKey(model),
          enabled: !hasReasoningEnabled,
        }),
      );
    }
  };

  const isToolEnabled = (tool: Tool) => {
    const policy =
      toolSettings[tool.function.name] ??
      tool.defaultToolPolicy ??
      DEFAULT_TOOL_SETTING;
    return policy !== "disabled" && toolGroupSettings[tool.group] !== "exclude";
  };

  const toggleTool = (tool: Tool) => {
    const enabled = isToolEnabled(tool);
    dispatch(
      setToolPolicy({
        toolName: tool.function.name,
        policy: enabled
          ? "disabled"
          : (tool.defaultToolPolicy ?? DEFAULT_TOOL_SETTING),
        definition: toolDefinition(tool),
      }),
    );
  };

  const primaryId: WebSearchEngineId =
    webStatus?.environmentOverride ?? order[0] ?? selected;
  const displayId =
    usedEngine && usedEngine.orderKey === orderKey ? usedEngine.id : primaryId;
  const definition = webSearchEngine(displayId);
  const engineStatus = webStatus?.engines.find((e) => e.id === displayId);
  const anyConnected =
    connectedKey.length > 0 ||
    Boolean(webStatus?.environmentOverride) ||
    Boolean(webStatus?.engines.some((e) => e.connected));
  const selectEngine =
    webStatus !== undefined && !anyConnected && engineStatus?.state !== "ready";
  const chipLabel = selectEngine
    ? undefined
    : webSearchChipLabel(definition, engineStatus, (credits) =>
        formatCredits(credits),
      );
  const lowCredit = webSearchLowCredit(definition, engineStatus);
  const needsAttention =
    selectEngine ||
    lowCredit ||
    (engineStatus !== undefined && engineStatus.state !== "ready");

  const connectedEngines = new Set(
    experimental?.webSearchConnectedEngines ?? [],
  );
  const isEngineConnected = (id: WebSearchEngineId) =>
    connectedEngines.has(id) ||
    Boolean(webStatus?.engines.find((e) => e.id === id)?.connected);

  // Same persistence Settings uses: optimistic config update plus the
  // shared config post, so order and preset survive relaunch and the
  // remaining fallback order is preserved behind the new primary.
  const savePrimary = (id: WebSearchEngineId, markConnected: boolean) => {
    const update: SharedConfigSchema = {
      webSearchPreset: id,
      webSearchOrder: normalizeWebSearchOrder(order, id),
      ...(markConnected
        ? {
            webSearchConnectedEngines: [...new Set([...connectedEngines, id])],
          }
        : {}),
    };
    dispatch(updateConfig(modifyAnyConfigWithSharedConfig(config, update)));
    ideMessenger.post("config/updateSharedConfig", update);
    setUsedEngine(undefined);
  };

  // Selecting a disconnected engine follows Settings semantics: connect
  // first, and only a successful connect makes it primary. A failed
  // connect keeps the current primary and says so in place, never a
  // forward to Settings.
  const chooseEngine = async (id: WebSearchEngineId) => {
    if (webStatus?.environmentOverride) {
      setPickerMessage(
        `Environment override locks the engine to ${webSearchEngine(webStatus.environmentOverride).name}.`,
      );
      return;
    }
    if (id === primaryId && isEngineConnected(id)) {
      setPickerOpen(false);
      return;
    }
    if (isEngineConnected(id)) {
      savePrimary(id, false);
      setPickerOpen(false);
      return;
    }
    setPickerBusy(id);
    setPickerMessage("");
    try {
      const result = await ideMessenger.request("webSearch/connect", {
        engine: id,
      });
      if (result.status === "success") {
        savePrimary(id, true);
        setPickerOpen(false);
        const status = await ideMessenger.request(
          "webSearch/getStatus",
          undefined,
        );
        if (status.status === "success") {
          setWebStatus(status.content);
        }
      } else {
        setPickerMessage(
          `${webSearchEngine(id).name} is not ready yet. ${webSearchEngine(primaryId).name} stays primary.`,
        );
      }
    } catch {
      setPickerMessage(
        `${webSearchEngine(id).name} is not ready yet. ${webSearchEngine(primaryId).name} stays primary.`,
      );
    } finally {
      setPickerBusy(undefined);
    }
  };

  const openPicker = (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    // Fixed positioning escapes the rail horizontal scroll clipping.
    setPickerAnchor({
      left: Math.max(8, Math.min(rect.left, window.innerWidth - 308)),
      bottom: window.innerHeight - rect.top + 8,
    });
    setPickerMessage("");
    setPickerOpen((value) => !value);
  };

  return (
    <nav
      aria-label="Tools"
      data-testid="tool-rail"
      className={
        isDesktopShell()
          ? "task-tools"
          : "flex w-[70px] shrink-0 flex-col items-center gap-1.5 overflow-y-auto border-0 border-l border-solid border-vsc-input-border px-2 py-2.5"
      }
    >
      <span className="mb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-description-muted">
        Tools
      </span>
      {model && (
        <RailButton
          testId="tool-rail-thinking"
          label="Think"
          tooltip={
            !supportsReasoning
              ? "This model does not support reasoning"
              : hasReasoningEnabled
                ? "Disable model reasoning"
                : "Enable model reasoning"
          }
          disabled={!supportsReasoning}
          icon={BrainIcon}
          enabled={supportsReasoning && !!hasReasoningEnabled}
          onToggle={toggleReasoning}
        />
      )}
      {builtIns.map(({ tool, label, icon: Icon }) => {
        const enabled = isToolEnabled(tool);
        return (
          <div
            key={tool.function.name}
            ref={pickerRef}
            data-testid="web-engine-chip"
            className={`web-engine-chip flex max-w-full flex-wrap items-center rounded-[10px] border border-solid transition-colors duration-150 ${
              enabled
                ? "border-[#128663]/60 bg-[#128663]/10 text-foreground"
                : "border-transparent bg-transparent text-description"
            }`}
          >
            <ToolTip
              place={isDesktopShell() ? "top" : "left"}
              content={`${enabled ? "Disable" : "Enable"} ${tool.displayTitle}`}
            >
              <button
                type="button"
                data-testid={`tool-rail-${tool.function.name}`}
                aria-pressed={enabled}
                aria-label={`${enabled ? "Disable" : "Enable"} ${tool.displayTitle}`}
                title={`${enabled ? "Disable" : "Enable"} ${tool.displayTitle}`}
                onClick={() => toggleTool(tool)}
                className="flex cursor-pointer items-center gap-1.5 border-none bg-transparent px-2 py-1 text-inherit hover:text-foreground"
              >
                <Icon className="h-5 w-5 shrink-0" />
                <span className="text-[11px] leading-tight">{label}</span>
              </button>
            </ToolTip>
            <span
              aria-hidden="true"
              className="h-4 w-px shrink-0 bg-current opacity-25"
            />
            <button
              type="button"
              ref={engineButtonRef}
              data-testid="tool-rail-web-engine"
              aria-haspopup="listbox"
              aria-expanded={pickerOpen}
              aria-label={
                selectEngine
                  ? "Select a Web search engine"
                  : `Web search engine ${definition.name}${
                      chipLabel ? `, ${chipLabel}` : ""
                    }. Select Web search engine`
              }
              title="Select Web search engine"
              onClick={openPicker}
              className={`flex min-w-0 cursor-pointer items-center gap-1.5 border-none bg-transparent px-2 py-1 text-inherit hover:text-foreground ${
                enabled ? "" : "opacity-70"
              }`}
            >
              {!selectEngine && (
                <WebSearchEngineIcon id={displayId} size="h-4 w-4" />
              )}
              <span
                data-testid="tool-rail-web-engine-name"
                className={`max-w-24 truncate text-[11px] font-semibold leading-tight ${
                  selectEngine ? "text-[#e8b34b]" : ""
                }`}
              >
                {selectEngine ? "Select engine" : definition.name}
              </span>
              <span
                aria-hidden="true"
                data-testid="tool-rail-web-engine-dot"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  !enabled
                    ? "bg-description opacity-50"
                    : needsAttention
                      ? "bg-[#e8b34b]"
                      : "bg-[#42c47c]"
                }`}
              />
              {chipLabel && (
                <span
                  data-testid="tool-rail-web-credit"
                  className={`hidden whitespace-nowrap text-[11px] tabular-nums leading-tight md:inline ${
                    lowCredit ? "font-semibold text-[#e8b34b]" : "opacity-80"
                  }`}
                >
                  {chipLabel}
                </span>
              )}
            </button>
            {webActivity && (
              <span
                data-testid="web-activity-chip"
                data-state={webActivity.state}
                role="status"
                aria-label={`${webActivityLabel(webActivity)}, counted payload bytes`}
                title={`${webActivityLabel(webActivity)} (counted payload bytes)`}
                className={`flex min-w-0 basis-full items-center gap-1 whitespace-nowrap px-1 pb-1 text-[11px] tabular-nums leading-tight ${
                  webActivity.state === "rate-limited" ||
                  webActivity.state === "error"
                    ? "font-semibold text-[#b7791f] dark:text-[#ffbf69]"
                    : "opacity-80"
                }`}
              >
                <span
                  aria-hidden="true"
                  data-testid="web-activity-dot"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    webActivity.state === "active"
                      ? "animate-pulse bg-[#128663]"
                      : webActivity.state === "ok"
                        ? "bg-[#42c47c]"
                        : "bg-[#e8b34b]"
                  }`}
                />
                <span className="truncate">
                  {webActivity.state === "rate-limited"
                    ? "Rate limited"
                    : webActivity.state === "error"
                      ? "Web error"
                      : webActivity.state === "active"
                        ? "Web active"
                        : "Web done"}
                  {formatCountedBytes(webActivity.bytesIn)
                    ? `, ${formatCountedBytes(webActivity.bytesIn)} in`
                    : ""}
                  {formatCountedBytes(webActivity.bytesOut)
                    ? `, ${formatCountedBytes(webActivity.bytesOut)} out`
                    : ""}
                </span>
              </span>
            )}
            {pickerOpen && pickerAnchor && (
              <div
                role="listbox"
                aria-label="Web search engine"
                data-testid="web-engine-picker"
                style={{
                  left: pickerAnchor.left,
                  bottom: pickerAnchor.bottom,
                }}
                className="web-engine-picker fixed z-[1000] flex max-h-[min(420px,calc(100vh-32px))] w-[300px] max-w-[calc(100vw-16px)] flex-col gap-1 overflow-y-auto rounded-xl border border-solid border-border bg-vsc-input-background p-2 text-foreground shadow-lg"
              >
                <p className="m-0 px-2 pb-1 pt-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-description-muted">
                  Web search engine
                </p>
                {order.map((id, index) => {
                  const def = webSearchEngine(id);
                  const status = webStatus?.engines.find((e) => e.id === id);
                  const label = webSearchChipLabel(def, status, (credits) =>
                    formatCredits(credits),
                  );
                  const connected = isEngineConnected(id);
                  const primary = id === primaryId;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="option"
                      aria-selected={primary}
                      data-testid={`web-engine-option-${id}`}
                      disabled={pickerBusy !== undefined}
                      onClick={() => void chooseEngine(id)}
                      className={`hover:bg-foreground/5 flex cursor-pointer items-center gap-2 rounded-lg border border-solid px-2 py-2 text-left text-inherit disabled:cursor-wait disabled:opacity-60 ${
                        primary
                          ? "border-[#128663]/60 bg-[#128663]/10"
                          : "border-transparent bg-transparent"
                      }`}
                    >
                      <span className="w-5 shrink-0 text-[11px] tabular-nums opacity-60">
                        {String(index + 1).padStart(2, "0")}
                      </span>
                      <WebSearchEngineIcon id={id} size="h-4 w-4" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-semibold leading-tight">
                          {def.name}
                        </span>
                        <span className="block truncate text-[11px] leading-tight opacity-70">
                          {connected
                            ? "Connected"
                            : status
                              ? WEB_SEARCH_STATE_LABELS[status.state]
                              : "Disconnected"}
                          {label ? `, ${label}` : ""}
                        </span>
                      </span>
                      {primary && (
                        <span className="shrink-0 text-[11px] font-semibold text-[#2fbf8f]">
                          Primary
                        </span>
                      )}
                      {pickerBusy === id && (
                        <span className="shrink-0 text-[11px] opacity-70">
                          Connecting
                        </span>
                      )}
                    </button>
                  );
                })}
                {pickerMessage && (
                  <p
                    role="status"
                    className="m-0 px-2 py-1 text-[11px] leading-snug text-[#e8b34b]"
                  >
                    {pickerMessage}
                  </p>
                )}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
