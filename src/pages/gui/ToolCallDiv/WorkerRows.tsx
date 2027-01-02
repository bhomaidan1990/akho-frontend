import { ToolCallState } from "@akho/contracts";
import {
  fleetBlockerKey,
  parseWorkerRunSnapshot,
  WorkerSnapshot,
  WorkerStatus,
} from "@akho/contracts/subagents/workerResult";
import {
  cleanModelLabel,
  modelDisplayName,
  type ModelIdentityInput,
} from "@akho/contracts/llm/modelSelection";
import { useContext, useEffect, useMemo, useState } from "react";

import {
  TailscaleApprovalModal,
  validatedTailscaleApprovalUrl,
} from "../../../components/TailscaleApprovalModal";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { ReactReduxContext } from "react-redux";
import { selectSelectedChatModel } from "../../../redux/slices/configSlice";

/**
 * Inline Phase A worker rows (issue #418). Rendered inside the
 * delegate_research tool call in the chat transcript. No Agents tab,
 * tray, or worker tab. Live state arrives as partial tool output
 * snapshots, the final snapshot is the tool output itself.
 */

const STATUS_LABEL: Record<WorkerStatus, string> = {
  queued: "Queued",
  running: "Running",
  cancelling: "Cancelling",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  timed_out: "Timed out",
  budget_exhausted: "Budget exhausted",
  blocked: "Blocked",
  interrupted: "Interrupted",
  partial: "Partial",
  verifying: "Verifying",
  unknown: "Unknown",
};

function statusColor(status: WorkerStatus): string {
  switch (status) {
    case "completed":
      return "text-green-500";
    case "running":
    case "cancelling":
      return "text-yellow-500";
    case "failed":
    case "timed_out":
    case "budget_exhausted":
      return "text-red-500";
    case "partial":
    case "verifying":
      return "text-yellow-500";
    case "unknown":
      return "text-red-500";
    case "cancelled":
    case "interrupted":
    case "queued":
    case "blocked":
      return "text-gray-400";
  }
}

function workerEndpoints(worker: WorkerSnapshot): string[] {
  return [
    worker.fleet?.endpointId,
    worker.endpointId,
    worker.result?.provenance?.endpointId,
  ].filter((value): value is string => Boolean(value));
}

function endpointParts(endpoint: string): {
  origin?: string;
  machine?: string;
} {
  const text = endpoint.trim();
  try {
    const url = new URL(text);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return { machine: cleanLabel(url.hostname) };
    }
  } catch {
    // Endpoint ids are usually colon scoped, not URLs.
  }
  const parts = text.split(":").filter(Boolean);
  if (parts[0] === "model-host" && parts.length >= 3) {
    return { origin: parts[1], machine: cleanLabel(parts[2]) };
  }
  if (parts[0] === "ssh" && parts.length >= 2) {
    return { origin: "ssh", machine: cleanLabel(parts[1]) };
  }
  if (parts[0] === "local") {
    return { origin: "local", machine: cleanLabel(parts[1]) };
  }
  if (parts[0] === "remote" || parts[0] === "cloud") {
    return { origin: parts[0], machine: cleanLabel(parts[1]) };
  }
  return { machine: cleanLabel(parts[0]) };
}

function workerOrigin(worker: WorkerSnapshot): string {
  const origin = [
    worker.fleet?.origin,
    worker.scheduling?.origin,
    worker.routing?.origin,
  ].find((value) => value && value !== "unknown");
  if (origin) {
    return origin;
  }
  const location = worker.modelLocation.trim().toLowerCase();
  for (const candidate of ["local", "ssh", "remote", "cloud"]) {
    if (location === candidate || location.startsWith(`${candidate} `)) {
      return candidate;
    }
  }
  for (const endpoint of workerEndpoints(worker)) {
    const endpointOrigin = endpointParts(endpoint).origin;
    if (endpointOrigin && endpointOrigin !== "unknown") {
      return endpointOrigin;
    }
  }
  return "unknown";
}

function hasFleetIdentity(worker: WorkerSnapshot): boolean {
  return Boolean(
    worker.fleet ??
    worker.agentTitle ??
    worker.machineLabel ??
    worker.endpointId ??
    worker.deviceId ??
    worker.result?.provenance?.endpointId ??
    worker.result?.provenance?.deviceId,
  );
}

function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function shortText(value: string | undefined, max: number): string {
  const text = (value ?? "").replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, max - 1).trim()}…`;
}

function cleanLabel(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let text = value.trim();
  try {
    text = decodeURIComponent(text);
  } catch {
    // Keep the raw label when it is not encoded text.
  }
  if (
    !text ||
    UUID_RE.test(text) ||
    /https?:\/\//i.test(text) ||
    /^unknown(?:$|[-_ ])/i.test(text)
  ) {
    return undefined;
  }
  text = text.replace(/^model-host:[^:]+:/, "").replace(/^ssh:[^:]+:/, "");
  return shortText(cleanModelLabel(text) ?? "", 48) || undefined;
}

function workerMachine(worker: WorkerSnapshot): string {
  const origin = workerOrigin(worker);
  const locationMachine = cleanLabel(
    worker.modelLocation.replace(/^(local|ssh|remote|cloud)\s+/i, ""),
  );
  const endpointMachine = workerEndpoints(worker)
    .map((endpoint) => endpointParts(endpoint).machine)
    .find((value) => value && value !== "local" && value !== "swarm");
  const device =
    cleanLabel(worker.fleet?.deviceId) ??
    cleanLabel(worker.deviceId) ??
    cleanLabel(worker.result?.provenance?.deviceId);
  const machine =
    cleanLabel(worker.fleet?.machine) ??
    cleanLabel(worker.machineLabel) ??
    cleanLabel(worker.tailscaleApproval?.machineLabel) ??
    (locationMachine &&
    !["local", "ssh", "remote", "cloud"].includes(locationMachine.toLowerCase())
      ? locationMachine
      : undefined) ??
    endpointMachine;
  const rawFallback = machine ?? (device ? `Device ${device}` : undefined);
  const originLabel =
    origin === "ssh"
      ? "SSH"
      : origin === "local"
        ? "Local"
        : origin === "remote"
          ? "Remote"
          : origin === "cloud"
            ? "Cloud"
            : undefined;
  let fallback = rawFallback;
  while (
    fallback &&
    originLabel &&
    fallback.toLowerCase().startsWith(originLabel.toLowerCase())
  ) {
    const rest = fallback.slice(originLabel.length).replace(/^[\s:_-]+/, "");
    if (rest === fallback) break;
    fallback = rest || undefined;
    if (!fallback) break;
  }
  if (originLabel) {
    return fallback ? `${originLabel} ${fallback}` : originLabel;
  }
  return fallback ?? "Unknown";
}

function fmtTokens(value: number): string {
  return value.toLocaleString("en");
}

function ctxNumber(value: number | null | undefined): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function queueReasonText(worker: WorkerSnapshot): string | undefined {
  return (
    worker.waitingReason ??
    worker.fleet?.blocker ??
    worker.fleet?.context?.queueReason ??
    undefined
  );
}

function isGpuCapacityQueued(worker: WorkerSnapshot): boolean {
  if (worker.status !== "queued") return false;
  const state =
    worker.fleet?.queueState ??
    worker.queueState ??
    worker.scheduling?.queueState;
  if (state === "waiting-gpu-capacity" || worker.fleet?.context?.queued) {
    return true;
  }
  const reason = queueReasonText(worker) ?? "";
  return (
    !/dependency|depends/i.test(reason) &&
    /capacity|gpu|vram|kv cache|full|excess|slot/i.test(reason)
  );
}

function blockedEvidence(worker: WorkerSnapshot): string[] {
  const values = [
    worker.fleet?.blocker,
    ...(worker.result?.blockers ?? []),
    worker.error,
    worker.waitingReason,
    worker.decisionReason,
    worker.fleet?.context?.fallbackReason ?? undefined,
  ];
  return [
    ...new Set(values.filter((v): v is string => Boolean(v?.trim()))),
  ].map((v) =>
    v
      .replace(/pool model-host:\S+/g, "machine pool")
      .replace(/model-host:\S+/g, "machine"),
  );
}

export function workerDisplayStatus(worker: WorkerSnapshot): WorkerStatus {
  if (worker.status !== "completed") return worker.status;
  const result = worker.result;
  if (
    result?.status === "blocked" ||
    result?.status === "failed" ||
    result?.status === "partial"
  ) {
    return result.status;
  }
  const hasEvidence = Boolean(
    result?.findings?.some((finding) => finding.evidence?.length) ||
    result?.filesRead?.length ||
    worker.diff?.files?.length ||
    worker.checks?.length,
  );
  if (
    blockedEvidence(worker).length > 0 ||
    worker.verificationOutcome === "FAIL" ||
    !hasEvidence
  ) {
    return "blocked";
  }
  return "completed";
}

function reconciliationStatus(worker: WorkerSnapshot): WorkerStatus {
  return workerDisplayStatus(worker);
}

const TERMINAL_DISPLAY_STATUSES = new Set<WorkerStatus>([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "budget_exhausted",
  "blocked",
  "interrupted",
  "partial",
]);

function monotonicAccepts(
  current: WorkerStatus,
  candidate: WorkerStatus,
): boolean {
  if (candidate === current) return true;
  if (TERMINAL_DISPLAY_STATUSES.has(current)) {
    return (
      current === "completed" &&
      (candidate === "blocked" ||
        candidate === "failed" ||
        candidate === "partial")
    );
  }
  if (TERMINAL_DISPLAY_STATUSES.has(candidate)) {
    return !(current === "cancelling" && candidate === "completed");
  }
  if (candidate === "cancelling") return current !== "cancelling";
  if (current === "cancelling") return false;
  if (candidate === "unknown")
    return current === "queued" || current === "running";
  const rank: Partial<Record<WorkerStatus, number>> = {
    queued: 0,
    unknown: 1,
    running: 2,
    verifying: 3,
  };
  return (rank[candidate] ?? 0) >= (rank[current] ?? 0);
}

function preserveBlockers(
  kept: WorkerSnapshot,
  other: WorkerSnapshot,
): WorkerSnapshot {
  const blockers = [
    ...new Set([
      ...(kept.result?.blockers ?? []),
      ...(other.result?.blockers ?? []),
    ]),
  ];
  if (
    !blockers.length ||
    JSON.stringify(blockers) === JSON.stringify(kept.result?.blockers ?? [])
  ) {
    return kept;
  }
  return {
    ...kept,
    result: kept.result
      ? { ...kept.result, blockers }
      : other.result
        ? { ...other.result, blockers }
        : kept.result,
  };
}

export function dedupeWorkers(workers: WorkerSnapshot[]): WorkerSnapshot[] {
  const byKey = new Map<string, WorkerSnapshot>();
  for (const worker of workers) {
    const key = worker.runId
      ? [worker.runId, worker.workerId].join("\n")
      : [
          "no-run",
          worker.workerId,
          worker.attemptId ?? "",
          worker.startedAt ?? "",
          worker.objective ?? worker.title,
        ].join("\n");
    const current = byKey.get(key);
    if (!current) {
      byKey.set(key, worker);
      continue;
    }
    const attemptDelta = (worker.attempt ?? 1) - (current.attempt ?? 1);
    if (attemptDelta > 0) {
      byKey.set(key, preserveBlockers(worker, current));
    } else if (attemptDelta < 0) {
      byKey.set(key, preserveBlockers(current, worker));
    } else if (
      worker.attemptId &&
      current.attemptId &&
      worker.attemptId !== current.attemptId
    ) {
      byKey.set(key, worker);
    } else {
      const accepts =
        !(
          reconciliationStatus(current) === reconciliationStatus(worker) &&
          current.status !== worker.status
        ) &&
        monotonicAccepts(
          reconciliationStatus(current),
          reconciliationStatus(worker),
        );
      byKey.set(
        key,
        accepts
          ? preserveBlockers(worker, current)
          : preserveBlockers(current, worker),
      );
    }
  }
  return [...byKey.values()];
}

function formatEndpoint(endpoint: string): string {
  const text = endpoint.trim();
  try {
    const url = new URL(text);
    if (url.protocol === "http:" || url.protocol === "https:") {
      return url.port ? `${url.hostname}:${url.port}` : url.hostname;
    }
  } catch {
    // Colon scoped endpoint ids are formatted below.
  }
  const parts = text.split(":").filter(Boolean);
  const label = (value: string) =>
    value === "ssh"
      ? "SSH"
      : value === "local"
        ? "Local"
        : value === "remote"
          ? "Remote"
          : value === "cloud"
            ? "Cloud"
            : (cleanLabel(value) ?? "");
  if (parts[0] === "model-host" && parts.length >= 3) {
    return [label(parts[1]), ...parts.slice(2).map(label)]
      .filter(Boolean)
      .join(" ");
  }
  if (["ssh", "local", "remote", "cloud"].includes(parts[0])) {
    return parts.map(label).filter(Boolean).join(" ");
  }
  return parts.map(label).filter(Boolean).join(" ") || "reported";
}

function WorkerContext({ worker }: { worker: WorkerSnapshot }) {
  const context = worker.fleet?.context;
  if (!context) {
    return (
      <div
        className="mt-1 text-[11px] text-description"
        data-testid={`worker-ctx-${worker.workerId}`}
      >
        ctx unknown: backend did not report worker.fleet.context for this
        worker; source not reported by backend; main session ctx not reused
      </div>
    );
  }
  const allocated = ctxNumber(context.allocatedTokens);
  const budget = ctxNumber(context.budgetTokens);
  const input = ctxNumber(context.inputTokens);
  const output = ctxNumber(context.outputTokens);
  const used =
    ctxNumber(context.usedTokens) ??
    (input !== undefined && output !== undefined ? input + output : undefined);
  const modelContext = ctxNumber(context.modelContextTokens);
  const effective = ctxNumber(context.effectiveContextTokens);
  const fmtBytes = (value: number) =>
    value >= 1024 ** 3
      ? `${(value / 1024 ** 3).toFixed(1)} GiB`
      : `${(value / 1024 ** 2).toFixed(0)} MiB`;
  const vramUsed = ctxNumber(context.vramUsedBytes);
  const vramTotal = ctxNumber(context.vramTotalBytes);
  const kvBytes = ctxNumber(context.kvCacheBytes);
  const kvTokens = ctxNumber(context.kvCacheTokens);
  const reportedRequired = [
    ctxNumber(context.requiredContextTokens),
    ctxNumber(worker.fleet?.requiredContextTokens),
    ctxNumber(context.requestedTokens),
    ctxNumber(context.requirement?.requiredTokens),
  ].filter((v): v is number => v !== undefined);
  const required = reportedRequired.length
    ? Math.max(...reportedRequired)
    : undefined;
  const evidence = [
    required !== undefined
      ? `required ctx ${fmtTokens(required)}`
      : "required ctx not reported by backend",
    budget !== undefined ? `configured ctx ${fmtTokens(budget)}` : undefined,
    allocated !== undefined
      ? `allocated ctx ${fmtTokens(allocated)}`
      : undefined,
    modelContext !== undefined
      ? `model ctx ${fmtTokens(modelContext)}`
      : undefined,
    effective !== undefined ? `effective ${fmtTokens(effective)}` : undefined,
    context.source
      ? `source ${context.source}`
      : "source not reported by backend",
    context.isolation ? `isolation ${context.isolation}` : undefined,
    vramUsed !== undefined
      ? `VRAM ${fmtBytes(vramUsed)}${vramTotal !== undefined ? ` / ${fmtBytes(vramTotal)}` : ""}`
      : undefined,
    kvBytes !== undefined ? `KV cache ${fmtBytes(kvBytes)}` : undefined,
    kvTokens !== undefined ? `KV ${fmtTokens(kvTokens)} tokens` : undefined,
    context.vramEvidence ? `VRAM evidence: ${context.vramEvidence}` : undefined,
    context.kvEvidence ? `KV evidence: ${context.kvEvidence}` : undefined,
    typeof context.evidence === "string" && context.evidence
      ? `evidence: ${context.evidence}`
      : context.evidence && typeof context.evidence === "object"
        ? `evidence: ${[
            context.evidence.provider
              ? `provider ${context.evidence.provider}`
              : undefined,
            context.evidence.measuredSlots != null
              ? `measured slots ${context.evidence.measuredSlots}`
              : undefined,
            context.evidence.activeSlots != null
              ? context.evidence.parallelSlots != null
                ? `active ${context.evidence.activeSlots}/${context.evidence.parallelSlots} slots`
                : `active ${context.evidence.activeSlots} slots`
              : undefined,
            context.evidence.modelWeightsMiB != null
              ? `weights ${fmtTokens(context.evidence.modelWeightsMiB)} MiB`
              : undefined,
            context.evidence.kvCacheBytesPerToken != null
              ? `KV ${fmtTokens(context.evidence.kvCacheBytesPerToken)} bytes/token`
              : undefined,
            context.evidence.kvCacheMiBPerSlot != null
              ? `KV/slot ${fmtTokens(context.evidence.kvCacheMiBPerSlot)} MiB`
              : undefined,
            context.evidence.vramFreeMiB != null ||
            context.evidence.vramTotalMiB != null
              ? `VRAM free ${context.evidence.vramFreeMiB ?? "unknown"}/${context.evidence.vramTotalMiB ?? "unknown"} MiB`
              : undefined,
          ]
            .filter(Boolean)
            .join(", ")}`
        : undefined,
  ].filter(Boolean);
  const served =
    effective !== undefined && allocated !== undefined
      ? Math.min(effective, allocated)
      : allocated;
  const limited =
    allocated !== undefined &&
    ((required !== undefined && allocated < required) ||
      (served !== undefined && served < allocated) ||
      Boolean(context.fallbackReason));
  const percent =
    served && used !== undefined
      ? Math.min(100, Math.max(0, (used / served) * 100))
      : undefined;
  return (
    <div
      className="mt-1 text-[11px] text-description"
      data-testid={`worker-ctx-${worker.workerId}`}
      title={evidence.join(" · ")}
    >
      <div className="flex min-w-0 flex-row items-center gap-2">
        <span className="shrink-0">
          {served !== undefined && used !== undefined
            ? `ctx ${fmtTokens(used)} / ${fmtTokens(served)}`
            : served !== undefined
              ? `ctx unknown used / ${fmtTokens(served)}`
              : "ctx unknown allocated"}
        </span>
        {served !== undefined && used !== undefined && percent !== undefined ? (
          <span
            className="h-1.5 min-w-12 flex-1 overflow-hidden rounded bg-gray-500/25"
            role="progressbar"
            aria-label={`Worker context ${fmtTokens(used)} of ${fmtTokens(served)} tokens`}
            aria-valuemin={0}
            aria-valuemax={served}
            aria-valuenow={Math.min(used, served)}
            data-testid={`worker-ctx-meter-${worker.workerId}`}
          >
            <span
              className={`block h-full ${limited ? "bg-yellow-500" : "bg-green-500"}`}
              style={{ width: `${percent}%` }}
            />
          </span>
        ) : null}
        {input !== undefined || output !== undefined ? (
          <span className="shrink-0">
            {input !== undefined && (
              <span title="input tokens" aria-label="input tokens">
                ↓ {fmtTokens(input)}{" "}
              </span>
            )}
            {output !== undefined && (
              <span title="output tokens" aria-label="output tokens">
                ↑ {fmtTokens(output)}
              </span>
            )}
          </span>
        ) : null}
      </div>
      {allocated !== undefined &&
      required !== undefined &&
      allocated < required ? (
        <div className="text-yellow-500">
          Below required ctx {fmtTokens(required)}: allocated{" "}
          {fmtTokens(allocated)}; capacity limited, not full ctx success;
          fallback: {context.fallbackReason ?? "reason not reported by backend"}
        </div>
      ) : allocated !== undefined && context.fallbackReason ? (
        <div className="text-yellow-500">
          Capacity limited: allocated {fmtTokens(allocated)}; fallback:{" "}
          {context.fallbackReason}
        </div>
      ) : allocated === undefined ? (
        <div className="text-yellow-500">
          ctx evidence: worker.fleet.context without allocatedTokens; fallback:{" "}
          {context.fallbackReason ?? "reason not reported by backend"}; main
          session ctx not reused
        </div>
      ) : null}
      {evidence.length > 0 && <div>{evidence.join(" · ")}</div>}
    </div>
  );
}

function workerIdentity(worker: WorkerSnapshot): ModelIdentityInput {
  return {
    title: worker.fleet?.modelTitle ?? worker.modelTitle,
    model:
      worker.fleet?.modelId ??
      worker.fleet?.modelIdentityId ??
      worker.modelIdentityId,
    origin: worker.fleet?.origin ?? workerOrigin(worker),
    machine: worker.fleet?.machine ?? worker.machineLabel,
    architecture: worker.fleet?.architecture,
    family: worker.fleet?.family,
    quantization: worker.fleet?.quantization,
    quant: worker.fleet?.quant,
    parameterSize: worker.fleet?.parameterSize,
    parameters: worker.fleet?.parameters,
    parameterCount: worker.fleet?.parameterCount,
    contextLength:
      worker.fleet?.contextLength ?? worker.fleet?.context?.modelContextTokens,
    metadata: worker.fleet?.metadata,
    details: worker.fleet?.details,
  };
}

function workerModel(
  worker: WorkerSnapshot,
  peers?: ModelIdentityInput[],
): string {
  return modelDisplayName(workerIdentity(worker), {
    peers,
    includeContext: false,
  });
}

function workerName(worker: WorkerSnapshot): string {
  const agent = cleanLabel(worker.agentTitle) ?? cleanLabel(worker.title);
  return shortText(agent ?? "Agent", 72);
}

function workerResultLine(worker: WorkerSnapshot, active: boolean): string {
  const raw =
    worker.fleet?.resultSummary ??
    worker.fleet?.blocker ??
    worker.error ??
    worker.result?.summary ??
    (worker.result?.blockers.length
      ? worker.result.blockers.join("; ")
      : undefined) ??
    worker.waitingReason ??
    (active ? "Waiting for result" : "No result reported");
  const cleaned = (raw ?? "")
    .replace(/pool model-host:\S+/g, "machine pool")
    .replace(/model-host:\S+/g, "machine");
  const withBlockers =
    worker.result?.summary && worker.result.blockers.length
      ? `${worker.result.summary} Blockers: ${worker.result.blockers.join("; ")}`
      : cleaned;
  const text = shortText(withBlockers, 180);
  return text === shortText(worker.title, 180) ? "" : text;
}

function WorkerCapacity({
  modelLabel,
  worker,
}: {
  modelLabel: string;
  worker: WorkerSnapshot;
}) {
  const endpoint = workerEndpoints(worker)[0];
  const parts = [
    endpoint ? `endpoint ${formatEndpoint(endpoint)}` : undefined,
    `model ${modelLabel}`,
    worker.scheduling
      ? `${workerOrigin(worker) === "local" ? "local limit" : "limit"} ${worker.scheduling.resourceLimit} · capacity ${worker.scheduling.capacityStatus}`
      : undefined,
  ].filter(Boolean);
  const queuedReason =
    queueReasonText(worker) ?? "queue reason not reported by backend";
  const reportedRequiredCtx =
    ctxNumber(worker.fleet?.context?.requiredContextTokens) ??
    ctxNumber(worker.fleet?.requiredContextTokens) ??
    ctxNumber(worker.requiredContextTokens) ??
    ctxNumber(worker.scheduling?.requiredContextTokens) ??
    ctxNumber(worker.fleet?.context?.requestedTokens) ??
    ctxNumber(worker.fleet?.context?.requirement?.requiredTokens);
  const requiredCtx = reportedRequiredCtx;
  const queueState =
    worker.fleet?.queueState ??
    worker.queueState ??
    worker.scheduling?.queueState ??
    (worker.fleet?.context?.queued ? "waiting-gpu-capacity" : undefined);
  const autoStart =
    worker.fleet?.autoStart ??
    worker.autoStart ??
    worker.scheduling?.autoStart ??
    undefined;
  const waitingGpuCapacity = isGpuCapacityQueued(worker);
  const autoStartLabel =
    autoStart === true
      ? `auto-start: on${queueState ? ` (${queueState})` : ""}${waitingGpuCapacity ? ", starts when GPU capacity frees" : ""}`
      : autoStart === false
        ? `auto-start: off${queueState ? ` (${queueState})` : ""}, manual start required`
        : "auto-start state not reported by backend";
  return (
    <>
      {parts.length > 0 && (
        <div
          className="mt-0.5 truncate text-[11px] text-description"
          data-testid={`worker-capacity-${worker.workerId}`}
          title={parts.join(" · ")}
        >
          {parts.join(" · ")}
        </div>
      )}
      {worker.status === "queued" && (
        <div
          className="mt-0.5 text-[11px] text-yellow-500"
          data-testid={`worker-queued-${worker.workerId}`}
        >
          {waitingGpuCapacity ? "Waiting for GPU capacity: " : "Queued: "}
          {queuedReason
            .replace(/pool model-host:\S+/g, "machine pool")
            .replace(/model-host:\S+/g, "machine")}{" "}
          ·{" "}
          {requiredCtx !== undefined
            ? `required ctx ${fmtTokens(requiredCtx)}`
            : "required ctx not reported by backend"}{" "}
          · {autoStartLabel}
        </div>
      )}
      {workerDisplayStatus(worker) === "blocked" && (
        <div
          className="mt-0.5 text-[11px] text-yellow-500"
          data-testid={`worker-blocked-${worker.workerId}`}
        >
          Blocked evidence:{" "}
          {blockedEvidence(worker).join("; ") ||
            "no evidence reported by backend"}
        </div>
      )}
      <WorkerContext worker={worker} />
    </>
  );
}

function WorkerRow({
  fleet,
  modelLabel,
  objective: _objective,
  persistence,
  recovered,
  runId,
  worker,
}: {
  fleet?: boolean;
  modelLabel: string;
  objective?: string;
  persistence?: { durable: boolean; degraded: boolean; error?: string };
  recovered?: boolean;
  runId: string;
  worker: WorkerSnapshot;
}) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [open, setOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [localApplyState, setApplyState] =
    useState<WorkerSnapshot["applyState"]>();
  const applyState = localApplyState ?? worker.applyState;
  const [applyError, setApplyError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const status = workerDisplayStatus(worker);
  const showWriteSection =
    worker.mode === "write" &&
    (worker.diff !== undefined || status === "interrupted");
  const active =
    status === "queued" || status === "running" || status === "cancelling";
  // Verification gate, issue #26: Apply is unavailable until
  // provenance-backed checks pass for this exact diff. The backend
  // re-assesses before mutation; this only mirrors that state.
  const applyBlockedReason =
    worker.applyBlockedReason ??
    (worker.mode === "write" &&
    worker.diff &&
    worker.diff.files.length > 0 &&
    worker.verificationOutcome !== "PASS"
      ? "Apply unavailable: verification did not pass for this exact diff. Reject or Abandon it, or rerun the write task to produce verified evidence."
      : undefined);

  return (
    <div
      className="rounded-[10px] border border-border px-2.5 py-1.5 shadow-sm"
      data-testid={`worker-row-${worker.workerId}`}
      data-status={status}
    >
      <div
        data-testid={fleet ? `fleet-card-${worker.workerId}` : undefined}
        aria-label={
          fleet
            ? `Fleet agent ${workerName(worker)}, ${workerMachine(worker)}, ${modelLabel}, ${STATUS_LABEL[status]}`
            : undefined
        }
      >
        <div className="flex min-w-0 flex-row items-center gap-2 text-[13px]">
          <span
            className={`h-2 w-2 shrink-0 rounded-full bg-current ${statusColor(status)}`}
            aria-hidden
          />
          <button
            type="button"
            className="min-w-0 flex-1 truncate border-0 bg-transparent p-0 text-left text-foreground"
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            <span aria-hidden title="Agent">
              ◉
            </span>{" "}
            <span className="font-medium">{workerName(worker)}</span>{" "}
            <span
              data-testid={`worker-origin-${worker.workerId}`}
              className={`rounded px-1 text-[10px] font-semibold ${
                workerOrigin(worker) === "ssh"
                  ? "bg-yellow-500/20 text-yellow-400"
                  : workerOrigin(worker) === "local"
                    ? "bg-green-500/20 text-green-400"
                    : workerOrigin(worker) === "remote"
                      ? "bg-amber-500/20 text-amber-400"
                      : workerOrigin(worker) === "cloud"
                        ? "bg-sky-500/20 text-sky-400"
                        : "bg-gray-500/20 text-gray-400"
              }`}
            >
              {workerMachine(worker)}
            </span>{" "}
            <span className={statusColor(status)}>{STATUS_LABEL[status]}</span>{" "}
            <span className="text-[11px] text-description">
              {modelLabel} · {formatElapsed(worker.elapsedMs)} ·{" "}
              {worker.tokensUsed} tokens
            </span>
          </button>
          {active && (
            <button
              type="button"
              className="shrink-0 rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
              disabled={cancelling || status === "cancelling"}
              onClick={async () => {
                setCancelling(true);
                try {
                  await ideMessenger.request("subagents/cancelWorker", {
                    runId,
                    workerId: worker.workerId,
                  });
                } finally {
                  setCancelling(false);
                }
              }}
            >
              Cancel
            </button>
          )}
        </div>
        {fleet &&
          shortText(worker.fleet?.task ?? worker.title, 96) &&
          shortText(worker.fleet?.task ?? worker.title, 96) !==
            workerName(worker) && (
            <div className="mt-0.5 truncate text-[12px] text-description">
              {shortText(worker.fleet?.task ?? worker.title, 96)}
            </div>
          )}
        {workerResultLine(worker, active) && (
          <div
            className={`mt-0.5 line-clamp-2 text-[12px] ${worker.error ? "text-red-500" : "text-description"}`}
            data-testid={`worker-outcome-${worker.workerId}`}
          >
            {workerResultLine(worker, active)}
          </div>
        )}
        {(recovered || status === "interrupted" || persistence?.degraded) && (
          <div
            className="mt-0.5 text-[12px] text-yellow-500"
            data-testid={`worker-recovery-${worker.workerId}`}
          >
            {recovered || status === "interrupted"
              ? "Recovered for inspection. Not auto-restarted."
              : "Run persistence is degraded, so this run is session-only."}
          </div>
        )}
        {(worker.repairAttempts ?? 0) > 0 && (
          <div
            className="mt-0.5 text-[12px] text-description"
            data-testid={`worker-repair-${worker.workerId}`}
          >
            Repairs: {worker.repairAttempts} of 2
            {worker.decisionReason
              ? `. ${shortText(worker.decisionReason, 120)}`
              : ""}
          </div>
        )}
        {!fleet && status === "blocked" && (
          <div
            className="mt-0.5 text-[11px] text-yellow-500"
            data-testid={`worker-blocked-${worker.workerId}`}
          >
            Blocked evidence:{" "}
            {blockedEvidence(worker).join("; ") ||
              "no evidence reported by backend"}
          </div>
        )}
        {fleet && <WorkerCapacity modelLabel={modelLabel} worker={worker} />}
      </div>
      {showWriteSection && (
        <div
          className="mt-2 flex flex-col gap-1 text-[12px]"
          data-testid="worker-diff"
        >
          <div className="text-foreground">
            {worker.status === "interrupted"
              ? "Interrupted write run recovered from its worktree. Review the diff, then apply, reject, or abandon it to free the writer slot. "
              : ""}
            {worker.diff
              ? `Diff against ${worker.diff.baseCommit.slice(0, 9)}: ${worker.diff.files.length} file(s) changed in isolated worktree. Main tree unchanged until you apply.`
              : "No diff could be computed for this run."}
          </div>
          {(worker.diff?.files ?? []).map((file) => (
            <div key={file.path} className="text-description">
              {file.status} {file.path}
              {file.binary ? " (binary)" : ""}
              {file.additions !== undefined
                ? ` +${file.additions} -${file.deletions ?? 0}`
                : ""}
              {file.renamedFrom ? ` (from ${file.renamedFrom})` : ""}
            </div>
          ))}
          {worker.isolation && (
            <div data-testid="worker-isolation">
              Isolation: {worker.isolation.description} Test execution:{" "}
              {worker.isolation.testExecution === "host-approved"
                ? "host-approved, not sandboxed"
                : "blocked"}
              .
            </div>
          )}
          {worker.diff?.patchPreview && (
            <details>
              <summary className="cursor-pointer text-description">
                View diff
              </summary>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-[11px] text-description">
                {worker.diff.patchPreview}
              </pre>
            </details>
          )}
          {worker.checks && worker.checks.length > 0 && (
            <div data-testid="worker-diff-verification">
              Verification: {worker.verificationOutcome ?? "NOT RUN"}
              {worker.checks.map((check) => (
                <div key={check.id} className="text-description">
                  {check.id}: {check.outcome} ({check.evidenceKind})
                  {check.reason ? `. ${check.reason}` : ""}
                </div>
              ))}
            </div>
          )}
          {applyBlockedReason &&
            (applyState === "pending" || applyState === "conflict") && (
              <div
                className="text-yellow-500"
                role="alert"
                data-testid="worker-apply-blocked"
              >
                {applyBlockedReason}
              </div>
            )}
          {applyError && (
            <div className="text-red-500" role="alert">
              {applyError}
            </div>
          )}
          {applyState === "pending" ||
          applyState === "conflict" ||
          (worker.status === "interrupted" && !applyState) ? (
            <div className="flex flex-row gap-2">
              <button
                type="button"
                data-testid="worker-diff-apply"
                className="rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
                disabled={busy || applyBlockedReason !== undefined}
                title={applyBlockedReason}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await ideMessenger.request(
                      "subagents/applyWorkerDiff",
                      { runId },
                    );
                    if (result.status === "success" && result.content.applied) {
                      setApplyState("applied");
                      setApplyError(result.content.cleanupWarning);
                    } else if (result.status === "success") {
                      const message = result.content.error ?? "Apply failed.";
                      // Conflicts need user resolution in the main
                      // tree; other failures keep the pending diff
                      // available for retry.
                      setApplyState(
                        message.startsWith("Conflict:")
                          ? "conflict"
                          : "pending",
                      );
                      setApplyError(message);
                    } else {
                      setApplyState("pending");
                      setApplyError(
                        "Apply could not reach the backend. The diff is still pending; check the connection and retry.",
                      );
                    }
                  } catch {
                    setApplyState("pending");
                    setApplyError(
                      "Apply could not reach the backend. The diff is still pending; check the connection and retry.",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Apply to main tree
              </button>
              <button
                type="button"
                data-testid="worker-diff-reject"
                className="rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await ideMessenger.request(
                      "subagents/rejectWorkerDiff",
                      { runId },
                    );
                    if (
                      result.status === "success" &&
                      result.content.rejected
                    ) {
                      setApplyState("rejected");
                      setApplyError(undefined);
                    } else if (result.status === "success") {
                      setApplyState("pending");
                      setApplyError(
                        result.content.error ??
                          "Reject failed. The diff is still pending; retry.",
                      );
                    } else {
                      setApplyState("pending");
                      setApplyError(
                        "Reject could not reach the backend. The diff is still pending; check the connection and retry.",
                      );
                    }
                  } catch {
                    setApplyState("pending");
                    setApplyError(
                      "Reject could not reach the backend. The diff is still pending; check the connection and retry.",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Reject
              </button>
              <button
                type="button"
                data-testid="worker-diff-abandon"
                className="rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await ideMessenger.request(
                      "subagents/abandonWorkerRun",
                      { runId },
                    );
                    if (
                      result.status === "success" &&
                      result.content.abandoned
                    ) {
                      setApplyState("abandoned");
                      setApplyError(undefined);
                    } else if (result.status === "success") {
                      setApplyState("pending");
                      setApplyError(
                        result.content.error ??
                          "Abandon failed. The run still holds the writer slot; retry.",
                      );
                    } else {
                      setApplyState("pending");
                      setApplyError(
                        "Abandon could not reach the backend. The run still holds the writer slot; check the connection and retry.",
                      );
                    }
                  } catch {
                    setApplyState("pending");
                    setApplyError(
                      "Abandon could not reach the backend. The run still holds the writer slot; check the connection and retry.",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Abandon
              </button>
            </div>
          ) : (
            <div className="text-description" data-testid="worker-diff-state">
              {applyState === "applied"
                ? "Applied to main tree."
                : applyState === "rejected"
                  ? "Rejected. Worktree discarded."
                  : applyState === "abandoned"
                    ? "Abandoned. Worktree discarded, writer slot freed."
                    : "No changes to apply."}
            </div>
          )}
        </div>
      )}
      {open && (
        <div className="mt-2 flex flex-col gap-1 text-[12px] text-description">
          {fleet ? (
            <div>
              Context:{" "}
              {worker.fleet?.context?.allocatedTokens != null
                ? `${fmtTokens(worker.fleet.context.usedTokens ?? 0)} / ${fmtTokens(worker.fleet.context.allocatedTokens)} tokens, source ${worker.fleet.context.source ?? "not reported by backend"} (worker.fleet.context)`
                : "ctx unknown, source not reported by backend (worker.fleet.context not reported; main session ctx not reused)"}
            </div>
          ) : (
            <div>Context: {worker.contextTokens} tokens</div>
          )}
          <div>Tools allowed: {worker.toolsAllowed.join(", ")}</div>
          <div>
            Tools called:{" "}
            {worker.toolsCalled.length
              ? worker.toolsCalled.join(", ")
              : "none yet"}
          </div>
          {worker.validationFailures > 0 && (
            <div>Result validation failures: {worker.validationFailures}</div>
          )}
          {worker.result && (
            <div className="flex flex-col gap-1 text-foreground">
              {worker.result.findings.map((finding, index) => (
                <div key={index}>
                  <div>{finding.claim}</div>
                  {finding.evidence.map((evidence, evidenceIndex) => (
                    <div key={evidenceIndex} className="pl-3 text-description">
                      {evidence.path}
                      {evidence.line ? `:${evidence.line}` : ""}:{" "}
                      {evidence.observation}
                    </div>
                  ))}
                </div>
              ))}
              {worker.result.truncated && (
                <div className="text-description">
                  Result truncated to fit the context cap.
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkerRows({
  toolCallState,
}: {
  toolCallState: ToolCallState;
}) {
  const snapshot = useMemo(() => {
    for (const item of toolCallState.output ?? []) {
      const parsed = parseWorkerRunSnapshot(item.content);
      if (parsed) {
        return parsed;
      }
    }
    return undefined;
  }, [toolCallState.output]);

  const planArgs = toolCallState.parsedArgs?.plan as
    | {
        objective?: string;
        subtasks?: Array<{
          id?: string;
          objective?: string;
          dependencies?: string[];
        }>;
      }
    | undefined;
  const planSubtasks = Array.isArray(planArgs?.subtasks)
    ? planArgs.subtasks
    : [];
  const tasks = Array.isArray(toolCallState.parsedArgs?.tasks)
    ? toolCallState.parsedArgs.tasks
    : planSubtasks.map((subtask) => ({
        title: subtask.objective ?? "Plan subtask",
        objective: planArgs?.objective,
        waitingReason: subtask.dependencies?.length
          ? `Waiting for dependency ${subtask.dependencies.join(", ")}.`
          : undefined,
      }));

  const ideMessenger = useContext(IdeMessengerContext);
  const redux = useContext(ReactReduxContext);
  const coordinator = redux?.store
    ? selectSelectedChatModel(redux.store.getState() as never)
    : undefined;
  const [dismissedApprovals, setDismissedApprovals] = useState<string[]>([]);
  const [retryingApproval, setRetryingApproval] = useState(false);
  const [recovered, setRecovered] = useState<WorkerSnapshot[]>();
  const isWrite = toolCallState.toolCall.function?.name === "delegate_write";
  const terminalWithoutSnapshot =
    !snapshot &&
    isWrite &&
    (toolCallState.status === "canceled" ||
      toolCallState.status === "errored" ||
      toolCallState.status === "done");
  useEffect(() => {
    if (!terminalWithoutSnapshot) {
      return;
    }
    let cancelled = false;
    ideMessenger
      .request("subagents/recoveredWriteRuns", {})
      .then((result) => {
        if (cancelled || result.status !== "success") {
          return;
        }
        setRecovered(
          result.content.runs.map((run) => ({
            workerId: run.runId,
            title: run.title,
            status:
              run.state === "pending_approval"
                ? ("completed" as const)
                : ("interrupted" as const),
            modelTitle: "Recovered run",
            modelLocation: run.state,
            elapsedMs: 0,
            tokensUsed: 0,
            contextTokens: 0,
            toolsAllowed: [],
            toolsCalled: [],
            validationFailures: 0,
            error: run.lastError,
            mode: "write" as const,
            diff: run.diff,
            checks: run.checks,
            verificationOutcome: run.verificationOutcome,
            applyBlockedReason: run.applyApplicable
              ? undefined
              : (run.applyBlockedReason ??
                "Apply unavailable: verification did not pass for this exact diff."),
            applyState: "pending" as const,
          })),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [terminalWithoutSnapshot, ideMessenger]);

  if (!snapshot && recovered && recovered.length > 0) {
    return (
      <div className="flex flex-col gap-2" data-testid="worker-rows-recovered">
        {dedupeWorkers(recovered).map((worker) => (
          <WorkerRow
            key={worker.workerId}
            modelLabel={workerModel(worker)}
            recovered
            runId={worker.workerId}
            worker={worker}
          />
        ))}
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="flex flex-col gap-2" data-testid="worker-rows-pending">
        {(tasks.length
          ? tasks
          : [
              {
                title:
                  toolCallState.toolCall.function?.name === "delegate_write"
                    ? "Write worker"
                    : "Research worker",
              },
            ]
        ).map(
          (
            task: {
              title?: string;
              objective?: string;
              waitingReason?: string;
            },
            index: number,
          ) => (
            <div
              key={index}
              className="rounded-md border border-border px-3 py-2 text-[13px] text-description"
              data-testid="worker-row-pending"
            >
              {task.title ?? `Worker ${index + 1}`} ·{" "}
              {toolCallState.status === "generated"
                ? "Waiting for approval"
                : toolCallState.status === "canceled"
                  ? "Canceled"
                  : "Queued"}
              {task.waitingReason ? ` · ${task.waitingReason}` : ""}
            </div>
          ),
        )}
      </div>
    );
  }

  const workers = dedupeWorkers(snapshot.workers);
  const workerIdentities = workers.map((worker) => workerIdentity(worker));
  const showFleet = workers.length > 1 || workers.some(hasFleetIdentity);
  const queuedCount = workers.filter(
    (worker) => workerDisplayStatus(worker) === "queued",
  ).length;
  const queuedGpuCount = workers.filter(isGpuCapacityQueued).length;
  const blockedCount = workers.filter(
    (worker) => workerDisplayStatus(worker) === "blocked",
  ).length;
  const placementCounts = workers.reduce<Record<string, number>>(
    (counts, worker) => {
      const label = workerMachine(worker);
      counts[label] = (counts[label] ?? 0) + 1;
      return counts;
    },
    {},
  );
  const originCounts = workers.reduce<Record<string, number>>(
    (counts, worker) => {
      const origin = workerOrigin(worker);
      const label =
        origin === "local" ? "Local" : origin === "ssh" ? "SSH" : "Other";
      counts[label] = (counts[label] ?? 0) + 1;
      return counts;
    },
    {},
  );

  return (
    <div className="flex flex-col gap-2" data-testid="worker-rows">
      {showFleet && (
        <div
          className="truncate px-1 text-[12px] text-description"
          data-testid="fleet-coordinator"
        >
          <span aria-hidden>◉</span> Coordinator:{" "}
          {coordinator
            ? modelDisplayName(coordinator, { includeOrigin: true })
            : "selected chat model"}
          {" · "}
          {["Local", "SSH", "Other"]
            .filter((label) => originCounts[label])
            .map((label) => `${label}: ${originCounts[label]}`)
            .join(" · ")}
          {queuedCount > 0
            ? ` · Queued: ${queuedCount}${queuedGpuCount > 0 ? ` (${queuedGpuCount} waiting for GPU capacity)` : ""}`
            : ""}
          {blockedCount > 0 ? ` · Blocked: ${blockedCount}` : ""}
          {" · Placement: "}
          {Object.entries(placementCounts)
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([label, count]) => `${label} ${count}`)
            .join(", ")}
        </div>
      )}
      {snapshot.repairReplan && (
        <div
          className="rounded-md border border-border px-3 py-2 text-[12px]"
          data-testid="worker-repair-replan"
        >
          <div className="font-medium text-foreground">
            Repair attempts: {snapshot.repairReplan.repairAttempts} of 2 per
            task · Replans: {snapshot.repairReplan.replanCount}
            {snapshot.repairReplan.planVersion
              ? ` · Plan version ${snapshot.repairReplan.planVersion}`
              : ""}
          </div>
          {snapshot.repairReplan.decisionReason && (
            <div className="text-description">
              {snapshot.repairReplan.decisionReason}
            </div>
          )}
          {snapshot.repairReplan.approval && (
            <div
              className="text-description"
              data-testid="worker-approval-state"
              data-status={snapshot.repairReplan.approval.status}
            >
              Approval: {snapshot.repairReplan.approval.status}
              {snapshot.repairReplan.approval.reasons.length
                ? ` (${snapshot.repairReplan.approval.reasons.join(", ")})`
                : ""}
              {snapshot.repairReplan.approval.nextAction
                ? `. ${snapshot.repairReplan.approval.nextAction}`
                : ""}
            </div>
          )}
          {snapshot.repairReplan.blocked && (
            <div className="text-yellow-500" data-testid="worker-blocked-state">
              BLOCKED. Evidence:{" "}
              {snapshot.repairReplan.blocked.evidenceCheckIds.join(", ") ||
                "none"}
              . Next action: {snapshot.repairReplan.blocked.nextAction}
            </div>
          )}
          {snapshot.repairReplan.history.map((entry) => (
            <div
              key={entry.id}
              className="text-description"
              data-testid={`worker-repair-history-${entry.id}`}
            >
              Repair {entry.repairAttempt} for {entry.subtaskId ?? "task"}:{" "}
              {entry.failureCategory}, {entry.outcome}, {entry.tokens} tokens,{" "}
              {entry.latencyMs}ms
              {entry.modelId
                ? `, model ${cleanModelLabel(entry.modelId) ?? "reported"}`
                : ""}
              {entry.costUsd !== undefined
                ? `, cost ${entry.costUsd}`
                : ", cost unknown"}
            </div>
          ))}
        </div>
      )}
      {snapshot.checks && snapshot.checks.length > 0 && (
        <div
          className="rounded-md border border-border px-3 py-2 text-[12px]"
          data-testid="worker-checks"
        >
          <div className="font-medium text-foreground">
            Verification:{" "}
            {snapshot.verificationOutcome === "PASS" &&
            !snapshot.checks.some((check) => check.outcome === "PASS")
              ? "NOT RUN"
              : (snapshot.verificationOutcome ?? "NOT RUN")}
          </div>
          {snapshot.checks.map((check) => (
            <div
              key={check.id}
              className="text-description"
              data-testid={`worker-check-${check.id}`}
              data-outcome={check.outcome}
            >
              {check.id}: {check.outcome} ({check.evidenceKind})
              {check.exitStatus !== null ? `, exit ${check.exitStatus}` : ""}
              {check.critic
                ? `, critic ${cleanModelLabel(check.critic.modelId) ?? "model"}` +
                  (check.critic.costUsd !== undefined
                    ? `, cost ${check.critic.costUsd}`
                    : ", cost unknown")
                : ""}
              {check.reason ? `. ${check.reason}` : ""}
            </div>
          ))}
        </div>
      )}
      {workers.map((worker, workerIndex) => (
        <WorkerRow
          key={worker.workerId}
          fleet={showFleet}
          modelLabel={modelDisplayName(workerIdentities[workerIndex], {
            peers: workerIdentities,
            includeContext: false,
          })}
          objective={
            planSubtasks.find(
              (subtask) =>
                subtask.id === worker.subtaskId ||
                subtask.id === worker.workerId,
            )?.objective ?? planArgs?.objective
          }
          persistence={snapshot.persistence}
          runId={worker.runId ?? snapshot.runId}
          worker={worker}
        />
      ))}
      {(() => {
        const now = Date.now();
        const snapshotBlocker = (snapshot.blockers ?? []).find(
          (blocker) =>
            blocker.expiresAt > now &&
            validatedTailscaleApprovalUrl(blocker.approvalUrl) &&
            !dismissedApprovals.includes(fleetBlockerKey(blocker)),
        );
        if (snapshotBlocker) {
          const url = validatedTailscaleApprovalUrl(
            snapshotBlocker.approvalUrl,
          )!;
          const bridge = (
            window as unknown as {
              desktopSshMachines?: {
                list(): Promise<Array<{ id: string; label: string }>>;
                setConnected(id: string, connected: boolean): Promise<unknown>;
              };
            }
          ).desktopSshMachines;
          return (
            <TailscaleApprovalModal
              machineLabel={snapshotBlocker.machine}
              approvalUrl={url}
              detail={`${snapshotBlocker.user ? `${snapshotBlocker.user}@` : ""}${snapshotBlocker.machine} SSH port ${snapshotBlocker.sshPort}, remote port ${snapshotBlocker.remotePort}`}
              expiresAt={snapshotBlocker.expiresAt}
              retrying={retryingApproval}
              onDismiss={() =>
                setDismissedApprovals((keys) => [
                  ...keys,
                  fleetBlockerKey(snapshotBlocker),
                ])
              }
              onRetry={
                bridge
                  ? () => {
                      setRetryingApproval(true);
                      void bridge
                        .list()
                        .then((rows) => {
                          const machine = rows.find(
                            (row) =>
                              row.label === snapshotBlocker.machine ||
                              row.id === snapshotBlocker.machine,
                          );
                          return machine
                            ? bridge.setConnected(machine.id, true)
                            : undefined;
                        })
                        .catch(() => undefined)
                        .finally(() => setRetryingApproval(false));
                    }
                  : undefined
              }
            />
          );
        }
        const blocked = workers.find((worker) =>
          validatedTailscaleApprovalUrl(
            worker.tailscaleApproval?.approvalUrl ??
              worker.error ??
              worker.result?.blockers.join(" "),
          ),
        );
        const url = blocked
          ? validatedTailscaleApprovalUrl(
              blocked.tailscaleApproval?.approvalUrl ??
                blocked.error ??
                blocked.result?.blockers.join(" "),
            )
          : undefined;
        if (!blocked || !url || dismissedApprovals.includes(url)) {
          return null;
        }
        const machineLabel =
          blocked.fleet?.machine ??
          blocked.tailscaleApproval?.machineLabel ??
          blocked.machineLabel ??
          blocked.endpointId ??
          blocked.modelLocation;
        const bridge = (
          window as unknown as {
            desktopSshMachines?: {
              list(): Promise<Array<{ id: string; label: string }>>;
              setConnected(id: string, connected: boolean): Promise<unknown>;
            };
          }
        ).desktopSshMachines;
        return (
          <TailscaleApprovalModal
            machineLabel={machineLabel}
            approvalUrl={url}
            retrying={retryingApproval}
            onDismiss={() => setDismissedApprovals((keys) => [...keys, url])}
            onRetry={
              bridge
                ? () => {
                    setRetryingApproval(true);
                    void bridge
                      .list()
                      .then((rows) => {
                        const machine = rows.find(
                          (row) =>
                            row.label === machineLabel ||
                            row.id ===
                              (blocked.tailscaleApproval?.machineId ??
                                blocked.machineId),
                        );
                        return machine
                          ? bridge.setConnected(machine.id, true)
                          : undefined;
                      })
                      .catch(() => undefined)
                      .finally(() => setRetryingApproval(false));
                  }
                : undefined
            }
          />
        );
      })()}
    </div>
  );
}
