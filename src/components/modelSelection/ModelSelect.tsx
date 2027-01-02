import {
  ArrowPathIcon,
  ChevronDownIcon,
  CloudIcon,
  Cog6ToothIcon,
  ComputerDesktopIcon,
  CubeIcon,
  PlusIcon,
} from "@heroicons/react/24/outline";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { loadRuntimeConfig } from "../../config";
import { useAuth } from "../../context/Auth";
import { AddModelForm } from "../../forms/AddModelForm";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { updateConfig } from "../../redux/slices/configSlice";
import { setDialogMessage, setShowDialog } from "../../redux/slices/uiSlice";
import {
  modelDisplayName,
  modelIdentityKey,
  modelSelectionKey,
} from "@akho/contracts/llm/modelSelection";
import { updateSelectedModelByRole } from "../../redux/thunks/updateSelectedModelByRole";
import { getMetaKeyLabel, isMetaEquivalentKeyPressed } from "../../util";
import { CONFIG_ROUTES } from "../../util/navigation";
import {
  TailscaleApprovalModal,
  validatedTailscaleApprovalUrl,
} from "../TailscaleApprovalModal";
import { Button } from "../ui/Button";
import { useFontSize } from "../ui/font";
import { LegacyOllamaToggle } from "./LegacyOllamaToggle";
import { ModelLocationBadge } from "./ModelLocationBadge";
import { classifyModelLocation } from "./modelLocation";
import {
  blockedLegacySelection,
  dedupeLocalModelDuplicates,
  preferredLocalTwin,
  isLegacyOllamaProvider,
  isPreferredLocalProvider,
  nextCycleModel,
  partitionLegacyModels,
  pickDefaultModel,
  providerDisplayLabel,
  useLegacyOllamaEnabled,
} from "./providerPriority";

interface ModelOptionProps {
  option: Option;
  idx: number;
  showMissingApiKeyMsg: boolean;
  isSelected?: boolean;
}

export interface SshMachineRow {
  id: string;
  label: string;
  state: "connecting" | "connected" | "offline" | "failed" | "disconnected";
  detail?: string;
  approvalUrl?: string;
  provider?: string;
  needsInferenceKey?: boolean;
  secretStoreRecoveryRequired?: boolean;
}

export function approvalUrlFrom(text?: string): string | undefined {
  return validatedTailscaleApprovalUrl(text);
}

interface SshMachineBridge {
  list(): Promise<SshMachineRow[]>;
  setConnected(
    id: string,
    connected: boolean,
    inferenceApiKey?: string,
  ): Promise<SshMachineRow[]>;
}

interface SshHostStatus {
  host?: string;
  user?: string;
  sshPort?: number;
  remotePort?: number;
  provider?: string;
  connected?: boolean;
  source?: string;
  state?: string;
  detail?: string;
  error?: string;
  approvalUrl?: string;
  needsInferenceKey?: boolean;
  secretStoreRecoveryRequired?: boolean;
  displayName?: string;
  label?: string;
  models?: unknown[];
  modelIdentities?: unknown[];
}

function meaningfulModelNames(host: SshHostStatus, label: string): string[] {
  const identities =
    Array.isArray(host.modelIdentities) && host.modelIdentities.length
      ? host.modelIdentities
      : (host.models ?? []);
  return identities
    .map((entry) => {
      const input =
        entry && typeof entry === "object"
          ? { ...(entry as Record<string, unknown>) }
          : { model: String(entry ?? "") };
      const id = String(
        (input as Record<string, unknown>).id ??
          (input as Record<string, unknown>).model ??
          "",
      ).trim();
      if (!id && !(input as Record<string, unknown>).title) return "";
      return modelDisplayName(
        {
          ...(input as object),
          model: id || undefined,
          origin: "ssh",
          originName: label,
        } as never,
        { includeOrigin: false },
      );
    })
    .filter(Boolean);
}

function sshRowsFromHosts(hosts: SshHostStatus[]): SshMachineRow[] {
  return hosts
    .filter((host) => host.source === "saved" && host.host?.trim())
    .map((host) => {
      const id = String(host.host).trim();
      const connected = Boolean(host.connected);
      const reported = [
        "connecting",
        "connected",
        "offline",
        "failed",
        "disconnected",
      ].includes(host.state ?? "")
        ? (host.state as SshMachineRow["state"])
        : undefined;
      const state: SshMachineRow["state"] = connected
        ? "connected"
        : reported && reported !== "connected"
          ? reported
          : host.error
            ? "failed"
            : "disconnected";
      const label = host.displayName?.trim() || host.label?.trim() || id;
      const modelNames = connected ? meaningfulModelNames(host, label) : [];
      return {
        id,
        label,
        state,
        detail:
          host.detail ||
          host.error ||
          (connected
            ? modelNames.length
              ? `Connected: ${modelNames.join("; ")}`
              : `Connected, ${host.models?.length ?? 0} models`
            : "Disconnected, 0 models"),
        approvalUrl: host.approvalUrl,
        provider: host.provider,
        needsInferenceKey:
          Boolean(host.needsInferenceKey) &&
          !host.secretStoreRecoveryRequired &&
          !connected,
        secretStoreRecoveryRequired:
          Boolean(host.secretStoreRecoveryRequired) && !connected,
      };
    });
}

async function fetchWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  label: string,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      credentials: "same-origin",
      ...init,
      signal: controller.signal,
    });
  } catch (e) {
    if (controller.signal.aborted) {
      throw new Error(
        `${label} timed out after ${Math.round(timeoutMs / 1000)}s (${url}), check machine status and retry`,
      );
    }
    throw new Error(
      `${label} could not reach ${url}: ${e instanceof Error ? e.message : String(e)}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

function normalizeBackendBase(value?: string): string {
  const base = (value ?? "").trim().replace(/\/+$/, "");
  return base === "." || base === "./" ? "" : base;
}

export function createHttpSshMachineBridge(
  fetchFn: typeof fetch = fetch,
  baseUrl?: string,
): SshMachineBridge {
  let cachedHosts: SshHostStatus[] | undefined;
  const base = async () =>
    normalizeBackendBase(
      baseUrl ?? (await loadRuntimeConfig()).backendUrl ?? "",
    );
  const hosts = async (): Promise<SshHostStatus[]> => {
    const res = await fetchWithTimeout(
      fetchFn,
      `${await base()}/api/ssh/status`,
      { headers: { accept: "application/json" } },
      8000,
      "SSH status",
    );
    if (!res.ok) throw new Error(`SSH status failed (${res.status})`);
    const body = await res.json().catch(() => ({}));
    const list: SshHostStatus[] = Array.isArray(body?.hosts) ? body.hosts : [];
    cachedHosts = list;
    return list;
  };
  return {
    async list() {
      return sshRowsFromHosts(await hosts());
    },
    async setConnected(id, connected, inferenceApiKey) {
      const host =
        cachedHosts?.find((entry) => entry.host === id) ??
        (await hosts()).find((entry) => entry.host === id);
      if (!host) throw new Error(`unknown SSH device ${id}`);
      const res = await fetchWithTimeout(
        fetchFn,
        `${await base()}/api/ssh/connect`,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            host: id,
            disconnect: !connected,
            user: host.user,
            sshPort: host.sshPort,
            provider: host.provider,
            remotePort: host.remotePort,
            ...(connected ? { save: true } : {}),
            ...(connected && inferenceApiKey
              ? { inferenceApiKey }
              : {}),
          }),
        },
        60000,
        connected ? "SSH connect" : "SSH disconnect",
      );
      const body = await res.json().catch(() => ({}));
      if (
        connected &&
        body?.connected !== true &&
        (body?.needsInferenceKey || body?.secretStoreRecoveryRequired)
      ) {
        return sshRowsFromHosts(await hosts());
      }
      if (connected && body?.connected !== true) {
        const approval = body?.approvalUrl
          ? ` Tailscale approval needed: ${body.approvalUrl}`
          : "";
        throw new Error(
          `${body?.error ?? body?.message ?? `SSH connect failed (${res.status})`}${approval}`,
        );
      }
      if (!res.ok && !body?.approvalUrl && !body?.state) {
        throw new Error(body?.error ?? `SSH connect failed (${res.status})`);
      }
      return sshRowsFromHosts(await hosts());
    },
  };
}

function correctedInjectedRow(row: SshMachineRow): SshMachineRow {
  if (
    row.state === "failed" &&
    /disconnected/i.test(row.detail ?? "") &&
    !approvalUrlFrom(row.detail)
  ) {
    return { ...row, state: "disconnected" };
  }
  return row;
}

function raceTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(
        () =>
          reject(
            new Error(
              `${label} timed out after ${Math.round(timeoutMs / 1000)}s, falling back to backend HTTP`,
            ),
          ),
        timeoutMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

export function createSshMachineBridge(
  getInjected: () => SshMachineBridge | undefined,
  http: SshMachineBridge,
  injectedTimeoutMs = 3000,
): SshMachineBridge {
  let httpRows: SshMachineRow[] | undefined;
  let httpAt = 0;
  let listInFlight: Promise<SshMachineRow[]> | undefined;
  const listOnce = async (): Promise<SshMachineRow[]> => {
    const injected = getInjected();
    let injectedRows: SshMachineRow[] | undefined;
    let injectedError: unknown;
    if (injected) {
      try {
        injectedRows = (
          await raceTimeout(
            injected.list(),
            injectedTimeoutMs,
            "Injected SSH bridge status",
          )
        ).map(correctedInjectedRow);
      } catch (e) {
        injectedError = e;
      }
    }
    const stateMismatch =
      injectedRows?.some((row) => {
        const known = httpRows?.find((entry) => entry.id === row.id);
        return known && known.state !== row.state;
      }) ?? false;
    let httpError: unknown;
    if (!httpRows || stateMismatch || Date.now() - httpAt > 30000) {
      try {
        httpRows = await http.list();
        httpAt = Date.now();
      } catch (e) {
        httpError = e;
      }
    }
    if (!injectedRows) {
      if (httpRows && !httpError) return httpRows;
      const detail = httpError ?? injectedError;
      throw new Error(
        `SSH machine status unavailable: ${detail instanceof Error ? detail.message : String(detail ?? "no bridge")}`,
      );
    }
    const merged = new Map<string, SshMachineRow>();
    for (const row of httpRows ?? []) merged.set(row.id, row);
    for (const row of injectedRows) {
      const known = merged.get(row.id);
      if (!known) {
        merged.set(row.id, row);
      } else if (row.state === "connected" && known.state === "connected") {
        merged.set(row.id, {
          ...row,
          detail:
            known.detail && /replica|ctx/i.test(known.detail)
              ? known.detail
              : row.detail,
        });
      } else {
        merged.set(row.id, { ...known, label: row.label || known.label });
      }
    }
    return [...merged.values()];
  };
  return {
    list() {
      listInFlight ??= listOnce().finally(() => {
        listInFlight = undefined;
      });
      return listInFlight;
    },
    async setConnected(id, connected, inferenceApiKey) {
      const rows = await http.setConnected(id, connected, inferenceApiKey);
      httpRows = rows;
      httpAt = Date.now();
      return rows;
    },
  };
}

let sharedSshBridge: SshMachineBridge | undefined;

function sshMachineBridge(): SshMachineBridge {
  sharedSshBridge ??= createSshMachineBridge(
    () =>
      (window as unknown as { desktopSshMachines?: SshMachineBridge })
        .desktopSshMachines,
    createHttpSshMachineBridge(),
  );
  return sharedSshBridge;
}

export function preserveConnectingRow(
  rows: SshMachineRow[],
  busyId?: string,
): SshMachineRow[] {
  if (!busyId) return rows;
  return rows.map((row) =>
    row.id === busyId && row.state !== "connected"
      ? { ...row, state: "connecting" as const }
      : row,
  );
}

function machineStatus(machine: SshMachineRow, connecting: boolean): string {
  if (connecting) return "SSH connecting";
  if (machine.state === "connected") {
    const detail = (machine.detail ?? "")
      .replace(/^Connected[:,]?\s*/i, "")
      .replace(/^Connected\s*·\s*/i, "")
      .trim();
    return detail ? `SSH connected, ${detail}` : "SSH connected";
  }
  if (machine.state === "offline" || machine.state === "failed") {
    return `SSH offline${machine.detail ? `: ${machine.detail}` : ""}`;
  }
  return "SSH disconnected, no models";
}

function SshConnectButton({
  machine,
  connecting,
  onToggle,
}: {
  machine: SshMachineRow;
  connecting: boolean;
  onToggle: (machine: SshMachineRow) => void;
}) {
  const connected = machine.state === "connected";
  const label = `${connected ? "Disconnect" : "Connect"} ${machine.label}`;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={connecting}
      className="shrink-0 text-inherit"
      aria-label={label}
      title={label}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onToggle(machine);
      }}
    >
      {connecting ? "Connecting" : connected ? "Disconnect" : "Connect"}
    </Button>
  );
}

export type DeviceTone =
  "local" | "connected" | "disconnected" | "offline" | "cloud";
const DEVICE_TONES: Record<DeviceTone, string> = {
  local: "border-green-400/70 bg-green-500/15 text-green-100",
  connected: "border-green-400/70 bg-green-500/15 text-green-100",
  disconnected: "border-amber-400/70 bg-amber-500/15 text-amber-100",
  offline: "border-red-400/70 bg-red-500/15 text-red-100",
  cloud: "border-sky-400/70 bg-sky-500/15 text-sky-100",
};
export function DeviceRow({
  label,
  status,
  tone,
  testId,
  children,
}: {
  label: string;
  status: string;
  tone: DeviceTone;
  testId?: string;
  children?: React.ReactNode;
}) {
  const Icon = tone === "cloud" ? CloudIcon : ComputerDesktopIcon;
  const aria = tone === "cloud" ? `Cloud, ${status}` : `PC ${label}, ${status}`;
  return (
    <div
      data-testid={testId}
      data-device-tone={tone}
      role="group"
      aria-label={aria}
      title={aria}
      className={`mx-1 my-1 flex items-center justify-between gap-2 rounded-md border border-solid px-2 py-1.5 ${DEVICE_TONES[tone]}`}
    >
      <span className="flex min-w-0 items-center gap-2">
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0">
          <span className="block truncate text-xs font-semibold">{label}</span>
          <span className="block text-[10px] opacity-90">{status}</span>
        </span>
      </span>
      {children}
    </div>
  );
}



export function SshSecretStoreRecoveryNotice({
  machine,
}: {
  machine: SshMachineRow;
}) {
  return (
    <div
      role="alert"
      className="my-1 rounded border border-red-400/60 px-2 py-1.5 text-[11px]"
    >
      Secret store recovery required before connecting {machine.label}: saved
      keys cannot be decrypted, and Akho preserved the encrypted secret files
      instead of overwriting them. Restore the matching secrets.key beside
      secrets.json, or restart Akho with the original AKHO_TOKEN, then connect
      again. Entering a new key will not fix this state.
    </div>
  );
}

export function SshKeyEntry({
  machine,
  busy,
  onSubmitKey,
}: {
  machine: SshMachineRow;
  busy?: boolean;
  onSubmitKey: (machine: SshMachineRow, inferenceApiKey: string) => void;
}) {
  const [value, setValue] = useState("");
  const providerLabel =
    machine.provider === "llama.cpp" ? "llama.cpp" : "LlamaRack";
  const submit = () => {
    const key = value.trim();
    if (!key) return;
    setValue("");
    onSubmitKey(machine, key);
  };
  return (
    <div className="my-1 rounded border border-yellow-400/60 px-2 py-1.5 text-[11px]">
      <p className="m-0">
        {providerLabel} on {machine.label} needs an inference API key. Create
        or copy one in {providerLabel} on {machine.label}
        {machine.provider === "llama.cpp" ? "" : " under API keys"}, paste it
        here, and Akho will save it for this machine and connect. This also
        replaces a saved key that no longer works.
      </p>
      <div className="mt-1.5 flex items-center gap-2">
        <input
          id={`ssh-inference-key-${machine.id}`}
          name={`ssh-inference-key-${machine.id}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          aria-label={`${machine.label} inference API key`}
          placeholder="Paste inference API key"
          value={value}
          disabled={busy}
          onMouseDown={(e) => e.stopPropagation()}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") submit();
          }}
          className="h-8 min-w-0 flex-1 rounded-md border border-solid border-input-border bg-background px-2 text-xs text-foreground"
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !value.trim()}
          aria-label={`Save key and connect ${machine.label}`}
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            submit();
          }}
        >
          Save key and connect
        </Button>
      </div>
    </div>
  );
}

export function SshMachineRows({
  machines,
  busyId,
  error,
  onToggle,
  onSubmitKey,
}: {
  machines: SshMachineRow[];
  busyId?: string;
  error?: string;
  onToggle: (machine: SshMachineRow) => void;
  onSubmitKey?: (machine: SshMachineRow, inferenceApiKey: string) => void;
}) {
  if (!machines.length && !error) return null;
  return (
    <div
      className="sticky top-0 z-10 border-b border-border bg-vsc-input-background px-1.5 py-1"
      aria-label="SSH machines"
      onMouseDown={(e) => {
        // Keep the picker open: HeadlessUI closes on mousedown outside
        // its options, which used to unmount Connect before click fired.
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {machines.map((machine) => {
        const connected = machine.state === "connected";
        const connecting =
          machine.state === "connecting" || busyId === machine.id;
        const status = machineStatus(machine, connecting);
        return (
          <DeviceRow
            key={machine.id}
            label={machine.label}
            status={status}
            tone={
              connected
                ? "connected"
                : machine.state === "offline" || machine.state === "failed"
                  ? "offline"
                  : "disconnected"
            }
            testId={`ssh-machine-${machine.id}`}
          >
            <SshConnectButton
              machine={machine}
              connecting={connecting}
              onToggle={onToggle}
            />
          </DeviceRow>
        );
      })}
      {machines.map((machine) =>
        machine.secretStoreRecoveryRequired &&
        machine.state !== "connected" ? (
          <SshSecretStoreRecoveryNotice
            key={`recovery-${machine.id}`}
            machine={machine}
          />
        ) : null,
      )}
      {machines.map((machine) =>
        machine.needsInferenceKey &&
        machine.state !== "connected" &&
        onSubmitKey ? (
          <SshKeyEntry
            key={`key-entry-${machine.id}`}
            machine={machine}
            busy={busyId === machine.id}
            onSubmitKey={onSubmitKey}
          />
        ) : null,
      )}
      {machines.map((machine) => {
        const url =
          machine.state === "connected"
            ? undefined
            : approvalUrlFrom(machine.approvalUrl) ||
              approvalUrlFrom(machine.detail);
        return url ? (
          <div
            key={`approval-${machine.id}`}
            role="alert"
            className="my-1 rounded border border-yellow-400/60 px-2 py-1.5 text-[11px]"
          >
            Tailscale approval needed for {machine.label}:{" "}
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="font-semibold text-yellow-300 underline"
              onMouseDownCapture={(e) => e.stopPropagation()}
            >
              Approve in Tailscale
            </a>{" "}
            <span className="break-all text-description">{url}</span>
          </div>
        ) : null;
      })}
      {error && (
        <div role="alert" className="py-1 text-[11px] text-error">
          {error}{" "}
          {approvalUrlFrom(error) && (
            <a
              href={approvalUrlFrom(error)}
              target="_blank"
              rel="noreferrer"
              className="font-semibold underline"
              onMouseDownCapture={(e) => e.stopPropagation()}
            >
              Approve in Tailscale
            </a>
          )}
        </div>
      )}
    </div>
  );
}

interface Option {
  value: string;
  title: string;
  provider?: string;
  apiBase?: string;
  origin?: string;
  originName?: string;
  /** hasKey only: UI payloads never carry the key value (PR-1.3). */
  hasKey?: boolean;
  sourceFile?: string;
}

function modelSelectTitle(model: any, peers?: any[]): string {
  if (!model) return "";
  if (!model.title && !model.model) return model.class_name ?? "";
  return modelDisplayName(model, { peers });
}

function ModelOption({
  option,
  idx,
  showMissingApiKeyMsg,
  isSelected,
  isActive,
  onSelect,
  onActivate,
}: ModelOptionProps & {
  isActive?: boolean;
  onSelect?: (value: string) => void;
  onActivate?: (idx: number) => void;
}) {
  return (
    <li
      id={`model-option-${idx}`}
      role="option"
      aria-selected={!!isSelected}
      aria-disabled={showMissingApiKeyMsg || undefined}
      onMouseEnter={() => onActivate?.(idx)}
      onClick={(e) => {
        if (showMissingApiKeyMsg) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        onSelect?.(option.value);
      }}
      aria-label={`Model ${option.title}`}
      title={`Model ${option.title}`}
      className={`group flex cursor-pointer select-none flex-row items-center justify-between py-1 pl-9 pr-2 text-foreground hover:bg-list-active hover:text-list-active-foreground ${isSelected || isActive ? "bg-list-active text-list-active-foreground" : ""} ${showMissingApiKeyMsg ? "opacity-50" : ""}`}
    >
      <div className="flex w-full items-center justify-between gap-5">
        <div className="flex min-w-0 items-center gap-2 py-0.5">
          <CubeIcon
            className="h-3.5 w-3.5 shrink-0 text-description"
            aria-hidden="true"
          />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {option.title}
            {providerDisplayLabel(option.provider) && (
              <span className="ml-1.5 text-[10px] text-description">
                {providerDisplayLabel(option.provider)}
              </span>
            )}
            {showMissingApiKeyMsg && (
              <span className="ml-1.5 text-[10px] italic">
                (Missing API key)
              </span>
            )}
          </span>
        </div>
      </div>
    </li>
  );
}

function ModelSelect() {
  const dispatch = useAppDispatch();
  const navigate = useNavigate();

  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const config = useAppSelector((state) => state.config.config);
  const isConfigLoading = useAppSelector((state) => state.config.loading);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [options, setOptions] = useState<Option[]>([]);
  const [machines, setMachines] = useState<SshMachineRow[]>([]);
  const [machineBusyId, setMachineBusyId] = useState<string>();
  const [machineError, setMachineError] = useState<string>();
  const [dismissedApproval, setDismissedApproval] = useState<string>();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const [sortedOptions, setSortedOptions] = useState<Option[]>([]);
  const [legacyEnabled] = useLegacyOllamaEnabled();
  const autoSelectRef = useRef<string | undefined>(undefined);
  const migratedSelectionRef = useRef<string | undefined>(undefined);
  const machinesKeyRef = useRef<string>("");
  const machineBusyRef = useRef<string | undefined>(undefined);
  const machineLoadErrorRef = useRef(false);
  const [legacyBlockedNotice, setLegacyBlockedNotice] = useState(false);
  const { selectedProfile } = useAuth();
  const tinyFont = useFontSize(-4);

  let selectedModel: any = null;
  let allModels: any[] | null = null;
  if (isInEdit) {
    allModels = config.modelsByRole.edit;
    selectedModel = config.selectedModelByRole.edit;
  }
  if (!selectedModel) {
    selectedModel = config.selectedModelByRole.chat;
  }
  if (!allModels || allModels.length === 0) {
    allModels = config.modelsByRole.chat;
  }

  // LlamaRack / llama.cpp first, other providers next, missing-key
  // options after usable ones. Legacy Ollama never enters the main
  // list or keyboard cycle; it renders only in its explicit section.
  useEffect(() => {
    setSortedOptions(partitionLegacyModels(options, false).visible);
  }, [options]);
  const legacyOptions = partitionLegacyModels(options, false).legacy;

  useEffect(() => {
    let alive = true;
    const refresh = () => {
      sshMachineBridge()
        .list()
        .then((listed) => {
          if (!alive) return;
          const rows = preserveConnectingRow(listed, machineBusyRef.current);
          const key = JSON.stringify(rows);
          if (key !== machinesKeyRef.current) {
            machinesKeyRef.current = key;
            setMachines(rows);
          }
          if (machineLoadErrorRef.current) {
            machineLoadErrorRef.current = false;
            setMachineError(undefined);
          }
        })
        .catch((e) => {
          if (!alive || machineBusyRef.current) return;
          machineLoadErrorRef.current = true;
          setMachineError(
            `Could not load SSH machines: ${e instanceof Error ? e.message : String(e)}`,
          );
        });
    };
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);

  async function onToggleMachine(machine: SshMachineRow, inferenceApiKey?: string) {
    if (machineBusyId) {
      setOpen(true);
      setMachineError(
        `Already connecting ${machines.find((row) => row.id === machineBusyId)?.label ?? machineBusyId}, wait for it to finish or fail.`,
      );
      return;
    }
    const bridge = sshMachineBridge();
    setOpen(true);
    machineBusyRef.current = machine.id;
    setMachineBusyId(machine.id);
    if (machine.state !== "connected") {
      setMachines((rows) =>
        rows.map((row) =>
          row.id === machine.id ? { ...row, state: "connecting" } : row,
        ),
      );
    }
    setMachineError(undefined);
    setDismissedApproval(undefined);
    try {
      const wasConnected = machine.state === "connected" && !inferenceApiKey;
      const rows = await bridge.setConnected(
        machine.id,
        !wasConnected,
        inferenceApiKey,
      );
      machinesKeyRef.current = JSON.stringify(rows);
      setMachines(rows);
      const row = rows.find((entry) => entry.id === machine.id);
      if (!wasConnected && row?.state !== "connected") {
        setMachineError(
          `Could not connect ${machine.label}: backend status is ${row?.state ?? "missing"}${row?.detail ? `: ${row.detail}` : ""}${row?.approvalUrl ? ` Tailscale approval needed: ${row.approvalUrl}` : ""}`,
        );
      } else if (wasConnected && row?.state === "connected") {
        setMachineError(
          `Could not disconnect ${machine.label}: backend status is still connected.`,
        );
      }
      if (
        wasConnected &&
        selectedModel?.origin === "ssh" &&
        selectedModel?.originName === machine.label
      ) {
        const local = pickDefaultModel(
          (allModels ?? []).filter((model: any) => model.origin !== "ssh"),
          { legacyEnabled },
        );
        if (local) {
          void dispatch(
            updateSelectedModelByRole({
              selectedProfile,
              role: "chat",
              modelTitle: modelSelectionKey(local),
            }),
          );
        } else {
          setMachineError(
            `Disconnected ${machine.label}. No LlamaRack / llama.cpp or other non-legacy local model is available, select a model or enable legacy Ollama.`,
          );
        }
      }
    } catch (e) {
      setMachineError(
        `Could not ${machine.state === "connected" ? "disconnect" : "connect"} ${machine.label}: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      machineBusyRef.current = undefined;
      setMachineBusyId(undefined);
      setOpen(true);
    }
  }

  async function onRetryMachine(machine: SshMachineRow) {
    if (machineBusyId) {
      setOpen(true);
      setMachineError(
        `Already connecting ${machines.find((row) => row.id === machineBusyId)?.label ?? machineBusyId}, wait for it to finish or fail.`,
      );
      return;
    }
    const bridge = sshMachineBridge();
    setOpen(true);
    machineBusyRef.current = machine.id;
    setMachineBusyId(machine.id);
    setMachines((rows) =>
      rows.map((row) =>
        row.id === machine.id ? { ...row, state: "connecting" } : row,
      ),
    );
    setMachineError(undefined);
    try {
      const rows = await bridge.setConnected(machine.id, true);
      machinesKeyRef.current = JSON.stringify(rows);
      setMachines(rows);
      const row = rows.find((entry) => entry.id === machine.id);
      if (row?.state !== "connected") {
        setMachineError(
          `Could not connect ${machine.label}: backend status is ${row?.state ?? "missing"}${row?.detail ? `: ${row.detail}` : ""}${row?.approvalUrl ? ` Tailscale approval needed: ${row.approvalUrl}` : ""}`,
        );
      }
    } catch (e) {
      setMachineError(
        `Could not connect ${machine.label}: ${e instanceof Error ? e.message : String(e)}`,
      );
    } finally {
      machineBusyRef.current = undefined;
      setMachineBusyId(undefined);
      setOpen(true);
    }
  }

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const connectedSsh = new Set(
    machines
      .filter((machine) => machine.state === "connected")
      .map((machine) => machine.label),
  );
  const visibleModels = dedupeLocalModelDuplicates(
    (allModels ?? []).filter(
      (model: any) =>
        model.origin !== "ssh" || connectedSsh.has(model.originName),
    ),
  );
  const selectedTwin = preferredLocalTwin(selectedModel, visibleModels);
  const visibleSelectedModel =
    selectedTwin ??
    (selectedModel?.origin === "ssh" &&
    !connectedSsh.has(selectedModel.originName)
      ? null
      : selectedModel);

  useEffect(() => {
    if (!selectedTwin || !selectedProfile || isConfigLoading) return;
    const key = modelSelectionKey(selectedTwin);
    if (
      migratedSelectionRef.current === key ||
      (selectedModel && key === modelSelectionKey(selectedModel))
    ) {
      return;
    }
    migratedSelectionRef.current = key;
    void dispatch(
      updateSelectedModelByRole({
        selectedProfile,
        role: isInEdit ? "edit" : "chat",
        modelTitle: key,
      }),
    );
  }, [
    dispatch,
    isConfigLoading,
    isInEdit,
    selectedModel,
    selectedProfile,
    selectedTwin,
  ]);

  // A legacy Ollama selection is not a default. When legacy is off,
  // move to the preferred LlamaRack / llama.cpp model (or the next
  // non-legacy model) once a usable one is discovered. With no
  // selection at all, the same preferred model becomes the default.
  useEffect(() => {
    if (isConfigLoading || !selectedProfile) return;
    const selectedIsLegacy =
      !!visibleSelectedModel &&
      isLegacyOllamaProvider(
        visibleSelectedModel.provider ??
          visibleSelectedModel.underlyingProviderName,
      );
    if (visibleSelectedModel && !(selectedIsLegacy && !legacyEnabled)) {
      return;
    }
    const candidate = pickDefaultModel(visibleModels, { legacyEnabled });
    if (!candidate) {
      if (
        blockedLegacySelection(
          visibleSelectedModel,
          visibleModels,
          legacyEnabled,
        )
      ) {
        const key = `blocked:${modelSelectionKey(visibleSelectedModel)}`;
        if (autoSelectRef.current !== key) {
          autoSelectRef.current = key;
          setLegacyBlockedNotice(true);
          dispatch(
            updateConfig({
              ...config,
              selectedModelByRole: {
                ...config.selectedModelByRole,
                [isInEdit ? "edit" : "chat"]: null,
              },
            }),
          );
        }
      }
      return;
    }
    setLegacyBlockedNotice(false);
    const key = `${visibleSelectedModel ? modelSelectionKey(visibleSelectedModel) : "none"}->${modelSelectionKey(candidate)}:${legacyEnabled}`;
    if (autoSelectRef.current === key) return;
    autoSelectRef.current = key;
    void dispatch(
      updateSelectedModelByRole({
        selectedProfile,
        role: isInEdit ? "edit" : "chat",
        modelTitle: modelSelectionKey(candidate),
      }),
    );
  }, [
    config,
    dispatch,
    isConfigLoading,
    isInEdit,
    legacyEnabled,
    selectedProfile,
    visibleModels,
    visibleSelectedModel,
  ]);

  useEffect(() => {
    const optionModels = visibleModels.filter(
      (model: any) => !model.unavailable && model.model !== "AUTODETECT",
    );
    setOptions(
      optionModels.map((model) => {
        return {
          value: modelIdentityKey(model),
          title: modelSelectTitle(model, optionModels),
          provider: model.provider ?? model.underlyingProviderName,
          apiBase: model.apiBase,
          origin: model.origin,
          originName: model.originName,
          hasKey: model.hasKey,
          sourceFile: model.sourceFile,
        };
      }),
    );
  }, [allModels, machines]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === "'" &&
        isMetaEquivalentKeyPressed(event as any) &&
        !event.shiftKey // To prevent collisions w/ assistant toggle logic
      ) {
        if (!selectedProfile || !options.length) {
          return;
        }
        const next = nextCycleModel(
          options,
          selectedModel ? modelIdentityKey(selectedModel) : undefined,
          legacyEnabled,
        );
        if (!next) return;
        const newModelTitle = next.value;

        void dispatch(
          updateSelectedModelByRole({
            selectedProfile,
            role: "chat",
            modelTitle: newModelTitle,
          }),
        );
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [dispatch, legacyEnabled, options, selectedModel, selectedProfile]);

  function onClickAddModel(e: MouseEvent) {
    e.stopPropagation();
    e.preventDefault();

    setOpen(false);

    dispatch(setShowDialog(true));
    dispatch(
      setDialogMessage(
        <AddModelForm
          onDone={() => {
            dispatch(setShowDialog(false));
          }}
        />,
      ),
    );
  }

  function onClickConfigureModels(e: React.MouseEvent) {
    e.stopPropagation();
    e.preventDefault();

    setOpen(false);

    navigate(CONFIG_ROUTES.MODELS);
  }

  const buttonRect = buttonRef.current?.getBoundingClientRect();
  const viewportW = typeof window === "undefined" ? 1024 : window.innerWidth;
  const viewportH = typeof window === "undefined" ? 768 : window.innerHeight;
  const popoverWidth = Math.min(340, Math.max(240, viewportW - 24));
  const spaceBelow = buttonRect ? viewportH - buttonRect.bottom : viewportH;
  const spaceAbove = buttonRect ? buttonRect.top : 0;
  const openUp = spaceBelow < 380 && spaceAbove > spaceBelow;
  const popoverMaxHeight = Math.max(
    180,
    Math.min(420, (openUp ? spaceAbove : spaceBelow) - 12),
  );
  const popoverLeft = buttonRect
    ? -Math.max(0, buttonRect.left + popoverWidth - (viewportW - 12))
    : 0;
  const hasNoModels = allModels?.length === 0;
  const onlyLegacyModels =
    options.length > 0 &&
    sortedOptions.length === 0 &&
    legacyOptions.length > 0;
  const selectedTitleBase =
    modelSelectTitle(visibleSelectedModel, allModels ?? []) || "Select model";
  const selectedTitle =
    visibleSelectedModel &&
    isLegacyOllamaProvider(
      visibleSelectedModel.provider ??
        visibleSelectedModel.underlyingProviderName,
    )
      ? `${selectedTitleBase} (legacy, deprecated)`
      : selectedTitleBase;

  const selectModel = (val: string) => {
    setOpen(false);
    const option = options.find((entry) => entry.value === val);
    if (!legacyEnabled && option && isLegacyOllamaProvider(option.provider)) {
      setLegacyBlockedNotice(true);
      return;
    }
    if (selectedModel && val === modelIdentityKey(selectedModel)) return;
    void dispatch(
      updateSelectedModelByRole({
        selectedProfile,
        role: isInEdit ? "edit" : "chat",
        modelTitle: val,
      }),
    );
  };
  const onButtonKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        return;
      }
      setActiveIndex((i) =>
        Math.min(
          sortedOptions.length - 1,
          Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)),
        ),
      );
    } else if (e.key === "Enter" && open && sortedOptions[activeIndex]) {
      e.preventDefault();
      selectModel(sortedOptions[activeIndex].value);
    }
  };

  const approvalMachine = machines.find(
    (machine) =>
      machine.state !== "connected" &&
      (approvalUrlFrom(machine.approvalUrl) || approvalUrlFrom(machine.detail)),
  );
  const approvalUrl = approvalMachine
    ? approvalUrlFrom(approvalMachine.approvalUrl) ||
      approvalUrlFrom(approvalMachine.detail)
    : approvalUrlFrom(machineError);

  return (
    <div
      ref={rootRef}
      className="relative flex min-w-0 max-w-full flex-1"
      title={selectedTitle}
    >
      {approvalUrl && dismissedApproval !== approvalUrl && (
        <TailscaleApprovalModal
          machineLabel={approvalMachine?.label ?? "SSH machine"}
          approvalUrl={approvalUrl}
          retrying={
            approvalMachine ? machineBusyId === approvalMachine.id : false
          }
          onDismiss={() => setDismissedApproval(approvalUrl)}
          onRetry={
            approvalMachine
              ? () => void onRetryMachine(approvalMachine)
              : undefined
          }
        />
      )}
      <button
        type="button"
        data-testid="model-select-button"
        ref={buttonRef}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={visibleSelectedModel ? undefined : "Select model"}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onButtonKeyDown}
        className="m-0 flex w-full min-w-0 flex-1 cursor-pointer flex-row items-center gap-1 border border-solid border-border bg-vsc-input-background px-1 py-0.5 text-left text-foreground"
      >
        {visibleSelectedModel && (
          <ModelLocationBadge
            provider={
              visibleSelectedModel.provider ??
              visibleSelectedModel.underlyingProviderName
            }
            apiBase={visibleSelectedModel.apiBase}
            modelTitle={selectedTitle}
            origin={visibleSelectedModel.origin}
            originName={visibleSelectedModel.originName}
          />
        )}
        <span className="min-w-0 flex-1 truncate">{selectedTitle}</span>
        {visibleSelectedModel && (
          <span className="sr-only">, select model</span>
        )}
        <ChevronDownIcon
          className="hidden h-2 w-2 flex-shrink-0 hover:brightness-110 min-[200px]:flex"
          aria-hidden="true"
        />
      </button>
      {legacyBlockedNotice && !legacyEnabled && (
        <span
          role="alert"
          className="absolute left-0 top-full z-[200001] mt-1 w-64 rounded border border-solid border-yellow-400/60 bg-vsc-input-background px-2 py-1 text-[11px] text-foreground shadow-md"
        >
          Legacy Ollama model selection blocked. Enable legacy Ollama or connect
          LlamaRack / llama.cpp.
        </span>
      )}
      {open && (
        <div
          data-testid="model-select-popover"
          onMouseDown={(e) => e.stopPropagation()}
          onMouseUp={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          className="no-scrollbar absolute z-[200000] flex w-auto min-w-0 max-w-none flex-col overflow-auto rounded-lg border border-solid border-border bg-vsc-input-background shadow-md"
          style={{
            left: popoverLeft,
            width: popoverWidth,
            maxHeight: popoverMaxHeight,
            [openUp ? "bottom" : "top"]: "calc(100% + 4px)",
          }}
        >
          <div
            className="flex items-center justify-between px-1.5 py-1"
            onMouseDown={(e) => e.preventDefault()}
          >
            <span className="text-xs font-medium text-description">Models</span>
            <div className="flex items-center gap-0.5">
              <Button
                onClick={(e) => {
                  e.stopPropagation();
                  onClickConfigureModels(e);
                }}
                variant="ghost"
                size="sm"
                aria-label="Configure models"
                title="Configure models"
                className="my-0 h-5 w-5 p-0"
              >
                <Cog6ToothIcon className="h-3.5 w-3.5 text-description" />
              </Button>
            </div>
          </div>
          {machineError && (
            <SshMachineRows
              machines={[]}
              error={machineError}
              onToggle={onToggleMachine}
            />
          )}
          {legacyBlockedNotice && !legacyEnabled && (
            <div
              role="alert"
              className="mx-1 my-1 rounded border border-yellow-400/60 px-2 py-1.5 text-[11px]"
            >
              Legacy Ollama selection was cleared. Connect LlamaRack / llama.cpp
              or enable legacy Ollama below.
            </div>
          )}
          {isConfigLoading ? (
            <div className="flex items-center gap-2 px-2 pb-2 pt-1 text-xs text-description">
              <ArrowPathIcon className="h-3 w-3 animate-spin-slow" />
              <span>Loading config</span>
            </div>
          ) : hasNoModels ? (
            <div className="px-2 py-4 text-center text-sm text-description-muted">
              No LlamaRack / llama.cpp models discovered yet. Connect a machine
              or add a server.
            </div>
          ) : onlyLegacyModels ? (
            <div className="px-2 py-4 text-center text-sm text-description-muted">
              No LlamaRack / llama.cpp models discovered yet. Only legacy Ollama
              models are available.
            </div>
          ) : null}
          <ul
            role="listbox"
            aria-label="Models"
            aria-activedescendant={`model-option-${activeIndex}`}
            className="no-scrollbar m-0 list-none overflow-y-auto p-0"
          >
            {!isConfigLoading &&
              (() => {
                const indexed = sortedOptions.map((option, idx) => ({
                  option,
                  idx,
                }));
                const kindOf = (option: Option) =>
                  option.origin === "ssh"
                    ? "ssh"
                    : classifyModelLocation(
                        option.provider,
                        option.apiBase,
                        option.title,
                        option.origin,
                        option.originName,
                      ).kind;
                const local = indexed.filter(({ option }) =>
                  ["local", "unknown"].includes(kindOf(option)),
                );
                const cloud = indexed.filter(({ option }) =>
                  ["cloud", "remote"].includes(kindOf(option)),
                );
                const sshModels = indexed.filter(
                  ({ option }) => kindOf(option) === "ssh",
                );
                const machineLabels = new Set(machines.map((m) => m.label));
                const extraMachines: SshMachineRow[] = [
                  ...new Set(
                    sshModels.map(({ option }) => option.originName || "SSH"),
                  ),
                ]
                  .filter((label) => !machineLabels.has(label))
                  .map((label) => ({
                    id: `ssh-${label}`,
                    label,
                    state: "connected" as const,
                  }));
                const renderOption = ({
                  option,
                  idx,
                }: (typeof indexed)[number]) => (
                  <ModelOption
                    option={option}
                    idx={idx}
                    key={idx}
                    showMissingApiKeyMsg={option.hasKey === false}
                    isActive={idx === activeIndex}
                    onSelect={selectModel}
                    onActivate={setActiveIndex}
                    isSelected={
                      !!selectedModel &&
                      option.value === modelIdentityKey(selectedModel)
                    }
                  />
                );
                return (
                  <>
                    {local.length > 0 && (
                      <>
                        <li role="presentation" key="local-pc">
                          <DeviceRow
                            label="This PC"
                            status={
                              local.some(({ option }) =>
                                isPreferredLocalProvider(option.provider),
                              )
                                ? "Local, connected, LlamaRack / llama.cpp first"
                                : "Local, connected"
                            }
                            tone="local"
                            testId="local-pc"
                          />
                        </li>
                        {local.map(renderOption)}
                      </>
                    )}
                    {[...machines, ...extraMachines].map((machine) => {
                      const connected = machine.state === "connected";
                      const models = connected
                        ? sshModels.filter(
                            ({ option }) =>
                              (option.originName || "SSH") === machine.label,
                          )
                        : [];
                      const connecting =
                        machine.state === "connecting" ||
                        machineBusyId === machine.id;
                      const status = machineStatus(machine, connecting);
                      const approval = connected
                        ? undefined
                        : approvalUrlFrom(machine.approvalUrl) ||
                          approvalUrlFrom(machine.detail);
                      return (
                        <li
                          role="presentation"
                          key={machine.id}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                        >
                          <DeviceRow
                            label={machine.label}
                            status={status}
                            tone={
                              connected
                                ? "connected"
                                : machine.state === "offline" ||
                                    machine.state === "failed"
                                  ? "offline"
                                  : "disconnected"
                            }
                            testId={`ssh-machine-${machine.id}`}
                          >
                            <SshConnectButton
                              machine={machine}
                              connecting={connecting}
                              onToggle={(row) => void onToggleMachine(row)}
                            />
                          </DeviceRow>
                          {approval && (
                            <div
                              role="alert"
                              className="mx-1 my-1 rounded border border-yellow-400/60 px-2 py-1.5 text-[11px]"
                            >
                              Tailscale approval needed for {machine.label}:{" "}
                              <a
                                href={approval}
                                target="_blank"
                                rel="noreferrer"
                                className="font-semibold text-yellow-300 underline"
                              >
                                Approve in Tailscale
                              </a>
                            </div>
                          )}
                          {machine.secretStoreRecoveryRequired &&
                            !connected && (
                              <SshSecretStoreRecoveryNotice machine={machine} />
                            )}
                          {machine.needsInferenceKey && !connected && (
                            <SshKeyEntry
                              machine={machine}
                              busy={connecting}
                              onSubmitKey={(row, key) =>
                                void onToggleMachine(row, key)
                              }
                            />
                          )}
                          <ul className="m-0 list-none p-0">
                            {models.map(renderOption)}
                          </ul>
                        </li>
                      );
                    })}
                    {cloud.length > 0 && (
                      <>
                        <li role="presentation" key="cloud">
                          <DeviceRow
                            label="Cloud"
                            status="Hosted models"
                            tone="cloud"
                            testId="cloud-models"
                          />
                        </li>
                        {cloud.map(renderOption)}
                      </>
                    )}
                    {legacyEnabled && legacyOptions.length > 0 && (
                      <>
                        <li
                          role="presentation"
                          key="legacy-ollama"
                          className="px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-description"
                        >
                          Legacy providers (deprecated)
                        </li>
                        {legacyOptions.map((option, legacyIdx) => (
                          <ModelOption
                            option={option}
                            idx={sortedOptions.length + legacyIdx}
                            key={`legacy-${option.value}`}
                            showMissingApiKeyMsg={option.hasKey === false}
                            onSelect={selectModel}
                            isSelected={
                              !!selectedModel &&
                              option.value === modelIdentityKey(selectedModel)
                            }
                          />
                        ))}
                      </>
                    )}
                  </>
                );
              })()}
            {!isConfigLoading && (
              <li
                key={options.length}
                role="option"
                aria-selected={false}
                onClick={(e) => onClickAddModel(e as any)}
                className="flex cursor-pointer select-none flex-row items-center justify-between px-2 py-2 text-foreground hover:bg-list-active hover:text-list-active-foreground"
              >
                <span className="flex flex-row items-center text-2xs text-description">
                  <PlusIcon className="mr-1.5 h-3.5 w-3.5" />
                  Add Chat model
                </span>
              </li>
            )}
          </ul>
          {!isConfigLoading && legacyOptions.length > 0 && (
            <div className="border-t border-solid border-border px-2 py-2">
              <LegacyOllamaToggle legacyCount={legacyOptions.length} />
            </div>
          )}
          {!isConfigLoading && (
            <div
              className="flex items-center justify-start border-t border-solid border-border p-2 text-description"
              onMouseDown={(e) => e.preventDefault()}
            >
              <span className="block" style={{ fontSize: tinyFont }}>
                <code>{getMetaKeyLabel()}'</code> to toggle model
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default ModelSelect;
