import { z } from "zod";

import { CapacitySnapshot, parseCapacitySnapshot } from "./capacityTelemetry";
import { parseRepairReplanState, RepairReplanState } from "./repairReplan";
import { CheckOutcome, CheckRecord, parseCheckRecords } from "./verification";

/**
 * Phase A subagent contracts (issue #418).
 *
 * Pure module shared by backend orchestration and the chat UI. It holds
 * the worker lifecycle, the typed result schema, context caps, and the
 * robust JSON extraction ported as an invariant from PR #129. It does
 * not restore any part of the fleet platform removed in PR #169.
 */

export const WORKER_RESULT_SCHEMA_VERSION = 1;

export const workerStatusSchema = z.enum([
  "queued",
  "running",
  "cancelling",
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "budget_exhausted",
  "blocked",
  "interrupted",
  "partial",
  "verifying",
  "unknown",
]);
export type WorkerStatus = z.infer<typeof workerStatusSchema>;

export const TERMINAL_WORKER_STATUSES: ReadonlySet<WorkerStatus> = new Set([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "budget_exhausted",
  "blocked",
  "interrupted",
  "partial",
]);

/**
 * Legal lifecycle transitions, ported as an invariant from PR #118 and
 * rewritten for the Phase A state set. Terminal states have no exits, so
 * a late result can never overwrite a cancelled or timed out worker.
 */
const LEGAL_TRANSITIONS: Record<WorkerStatus, readonly WorkerStatus[]> = {
  queued: ["running", "cancelling", "cancelled", "interrupted", "blocked", "unknown"],
  running: [
    "cancelling",
    "completed",
    "failed",
    "cancelled",
    "timed_out",
    "budget_exhausted",
    "blocked",
    "interrupted",
    "partial",
    "verifying",
    "unknown",
  ],
  verifying: ["completed", "failed", "blocked", "interrupted", "unknown", "cancelling"],
  unknown: ["queued", "running", "verifying", "completed", "failed", "blocked", "interrupted", "cancelled"],
  cancelling: ["cancelled", "timed_out", "failed", "interrupted"],
  completed: [],
  failed: [],
  cancelled: [],
  timed_out: [],
  budget_exhausted: [],
  blocked: [],
  interrupted: [],
  partial: [],
};

export function canTransitionWorker(
  from: WorkerStatus,
  to: WorkerStatus,
): boolean {
  return LEGAL_TRANSITIONS[from].includes(to);
}

export function transitionWorker(
  from: WorkerStatus,
  to: WorkerStatus,
): WorkerStatus {
  if (!canTransitionWorker(from, to)) {
    throw new Error(`Illegal worker transition: ${from} -> ${to}`);
  }
  return to;
}

export const RESULT_CAPS = {
  summaryChars: 1200,
  maxFindings: 12,
  claimChars: 600,
  maxEvidencePerFinding: 6,
  pathChars: 300,
  observationChars: 400,
  maxFilesRead: 40,
  maxBlockers: 8,
  blockerChars: 400,
  /** About 2k tokens per worker at roughly 4 chars per token. */
  resultChars: 8000,
  /** About 6k tokens total returned to the parent. */
  totalResultChars: 24000,
} as const;

const cappedString = (max: number) => z.string().min(1).max(max);

export const workerEvidenceSchema = z.object({
  path: cappedString(RESULT_CAPS.pathChars),
  line: z.number().int().min(1).optional(),
  observation: cappedString(RESULT_CAPS.observationChars),
  /**
   * Set by the orchestrator, never trusted from the model: true only
   * when the file was actually accessed during the run and the line,
   * when given, exists in that file. Absent or false means the
   * location is model-reported and unverified.
   */
  verified: z.boolean().optional(),
});
export type WorkerEvidence = z.infer<typeof workerEvidenceSchema>;

export const workerFindingSchema = z.object({
  claim: cappedString(RESULT_CAPS.claimChars),
  evidence: z
    .array(workerEvidenceSchema)
    .max(RESULT_CAPS.maxEvidencePerFinding),
});
export type WorkerFinding = z.infer<typeof workerFindingSchema>;

export const workerResultStatusSchema = z.enum([
  "completed",
  "failed",
  "cancelled",
  "timed_out",
  "budget_exhausted",
  "blocked",
  "partial",
]);
export type WorkerResultStatus = z.infer<typeof workerResultStatusSchema>;

export const workerResultSchema = z.object({
  schemaVersion: z.literal(WORKER_RESULT_SCHEMA_VERSION),
  status: workerResultStatusSchema,
  summary: z.string().max(RESULT_CAPS.summaryChars),
  findings: z.array(workerFindingSchema).max(RESULT_CAPS.maxFindings),
  filesRead: z
    .array(cappedString(RESULT_CAPS.pathChars))
    .max(RESULT_CAPS.maxFilesRead),
  blockers: z
    .array(cappedString(RESULT_CAPS.blockerChars))
    .max(RESULT_CAPS.maxBlockers),
  truncated: z.boolean().optional(),
  provenance: z
    .object({
      source: z.literal("local-swarm-mcp"),
      externalTaskId: z.string().min(1).max(200).optional(),
      kind: z.string().min(1).max(80),
      endpointId: z.string().min(1).max(300).optional(),
      deviceId: z.string().min(1).max(200).optional(),
      instanceId: z.string().min(1).max(200).optional(),
      modelId: z.string().min(1).max(200).optional(),
      modelIdentityId: z.string().min(1).max(512).optional(),
    })
    .optional(),
});
export type WorkerResult = z.infer<typeof workerResultSchema>;

export function emptyWorkerResult(
  status: WorkerResultStatus,
  summary: string,
  blockers: string[] = [],
): WorkerResult {
  return {
    schemaVersion: WORKER_RESULT_SCHEMA_VERSION,
    status,
    summary: summary.slice(0, RESULT_CAPS.summaryChars),
    findings: [],
    filesRead: [],
    blockers: blockers
      .slice(0, RESULT_CAPS.maxBlockers)
      .map((blocker) => blocker.slice(0, RESULT_CAPS.blockerChars)),
  };
}

function truncateText(
  value: string,
  max: number,
): { text: string; truncated: boolean } {
  if (value.length <= max) {
    return { text: value, truncated: false };
  }
  const marker = " [truncated]";
  return {
    text: value.slice(0, Math.max(0, max - marker.length)) + marker,
    truncated: true,
  };
}

/**
 * Enforce field and total caps with visible truncation. Applied to every
 * result before it reaches the parent, whatever the model produced.
 */
export function capWorkerResult(input: WorkerResult): WorkerResult {
  let truncated = input.truncated === true;
  const cap = (value: string, max: number): string => {
    const result = truncateText(value, max);
    truncated = truncated || result.truncated;
    return result.text;
  };

  const findings = input.findings
    .slice(0, RESULT_CAPS.maxFindings)
    .map((finding) => ({
      claim: cap(finding.claim, RESULT_CAPS.claimChars),
      evidence: finding.evidence
        .slice(0, RESULT_CAPS.maxEvidencePerFinding)
        .map((evidence) => ({
          path: cap(evidence.path, RESULT_CAPS.pathChars),
          ...(evidence.line !== undefined ? { line: evidence.line } : {}),
          observation: cap(evidence.observation, RESULT_CAPS.observationChars),
          ...(evidence.verified !== undefined
            ? { verified: evidence.verified }
            : {}),
        })),
    }));
  if (input.findings.length > RESULT_CAPS.maxFindings) {
    truncated = true;
  }

  const result: WorkerResult = {
    schemaVersion: WORKER_RESULT_SCHEMA_VERSION,
    status: input.status,
    summary: cap(input.summary, RESULT_CAPS.summaryChars),
    findings,
    filesRead: [...new Set(input.filesRead)]
      .slice(0, RESULT_CAPS.maxFilesRead)
      .map((path) => cap(path, RESULT_CAPS.pathChars)),
    blockers: input.blockers
      .slice(0, RESULT_CAPS.maxBlockers)
      .map((blocker) => cap(blocker, RESULT_CAPS.blockerChars)),
  };

  while (
    JSON.stringify(result).length > RESULT_CAPS.resultChars &&
    result.findings.length > 0
  ) {
    if (!trimOneFinding(result)) break;
    truncated = true;
  }
  while (
    JSON.stringify(result).length > RESULT_CAPS.resultChars &&
    result.filesRead.length > 0
  ) {
    result.filesRead.pop();
    truncated = true;
  }
  if (truncated) {
    result.truncated = true;
  }
  return result;
}

function hasVerifiedEvidence(finding: WorkerFinding): boolean {
  return finding.evidence.some((evidence) => evidence.verified === true);
}

/**
 * Remove one finding for budget trimming, preserving evidence: findings
 * without verified evidence go first, and the last verified finding is
 * never removed, so a trimmed result still carries its proof location.
 */
function trimOneFinding(result: WorkerResult): boolean {
  let index = -1;
  for (let i = result.findings.length - 1; i >= 0; i--) {
    if (!hasVerifiedEvidence(result.findings[i])) {
      index = i;
      break;
    }
  }
  if (index === -1 && result.findings.length > 1) {
    index = result.findings.length - 1;
  }
  if (index === -1) return false;
  result.findings.splice(index, 1);
  return true;
}

/** Cap the combined payload returned to the parent, visibly. */
export function capTotalResults(results: WorkerResult[]): WorkerResult[] {
  const capped = results.map(capWorkerResult);
  const size = (result: WorkerResult) => JSON.stringify(result).length;
  let total = capped.reduce((sum, result) => sum + size(result), 0);
  // Fair allocation: always trim the currently largest result, so one
  // task cannot keep its full budget while a later task loses every
  // finding to the shared cap.
  while (total > RESULT_CAPS.totalResultChars) {
    const candidates = capped
      .filter((result) => result.findings.length > 0)
      .sort((a, b) => size(b) - size(a));
    let trimmed = false;
    for (const result of candidates) {
      const before = size(result);
      if (trimOneFinding(result)) {
        result.truncated = true;
        total -= before - size(result);
        trimmed = true;
        break;
      }
    }
    if (!trimmed) {
      const withFiles = capped
        .filter((result) => result.filesRead.length > 0)
        .sort((a, b) => size(b) - size(a))[0];
      if (!withFiles) break;
      const before = size(withFiles);
      withFiles.filesRead.pop();
      withFiles.truncated = true;
      total -= before - size(withFiles);
    }
  }
  return capped;
}

/**
 * Extract the first balanced JSON object from model text. Handles code
 * fences, leading prose, and trailing tokens after the object, the
 * failure mode fixed in PR #129. Returns undefined when no balanced
 * object exists.
 */
export function extractJsonObject(text: string): unknown {
  const start = text.indexOf("{");
  if (start === -1) {
    return undefined;
  }
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth++;
    } else if (char === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

export type ParsedWorkerResult =
  { ok: true; result: WorkerResult } | { ok: false; error: string };

/**
 * Validate a candidate result from a submit_result tool call or from
 * extracted JSON text. Missing schemaVersion and status are filled by
 * the orchestrator, never trusted from the model.
 */
export function parseWorkerResult(
  candidate: unknown,
  status: WorkerResultStatus = "completed",
): ParsedWorkerResult {
  if (candidate === null || typeof candidate !== "object") {
    return { ok: false, error: "Result is not a JSON object." };
  }
  const record = candidate as Record<string, unknown>;
  // Caps truncate visibly instead of rejecting: a small model that
  // writes a long observation still produced real evidence, and the
  // parent sees the [truncated] marker. Types stay strict.
  let truncated = false;
  const capStr = (value: unknown, max: number): unknown => {
    if (typeof value !== "string") {
      return value;
    }
    const result = truncateText(value, max);
    truncated = truncated || result.truncated;
    return result.text;
  };
  const findings = Array.isArray(record.findings)
    ? record.findings.slice(0, RESULT_CAPS.maxFindings).map((finding) => {
        if (finding === null || typeof finding !== "object") {
          return finding;
        }
        const f = finding as Record<string, unknown>;
        return {
          claim: capStr(f.claim, RESULT_CAPS.claimChars),
          evidence: Array.isArray(f.evidence)
            ? f.evidence
                .slice(0, RESULT_CAPS.maxEvidencePerFinding)
                .map((evidence) => {
                  if (evidence === null || typeof evidence !== "object") {
                    return evidence;
                  }
                  const e = evidence as Record<string, unknown>;
                  return {
                    path: capStr(e.path, RESULT_CAPS.pathChars),
                    ...(typeof e.line === "number"
                      ? { line: Math.max(1, Math.floor(e.line)) }
                      : {}),
                    observation: capStr(
                      e.observation,
                      RESULT_CAPS.observationChars,
                    ),
                    // verified is orchestrator-set; a model-supplied
                    // value is deliberately not copied here.
                  };
                })
            : f.evidence,
        };
      })
    : [];
  if (
    Array.isArray(record.findings) &&
    record.findings.length > RESULT_CAPS.maxFindings
  ) {
    truncated = true;
  }
  const capList = (value: unknown, maxItems: number, maxChars: number) =>
    Array.isArray(value)
      ? value.slice(0, maxItems).map((item) => capStr(item, maxChars))
      : [];
  // A model may honestly declare blocked, failed, or partial, never a
  // terminal state owned by the orchestrator such as cancelled.
  const declaredStatus =
    record.status === "blocked" ||
    record.status === "failed" ||
    record.status === "partial"
      ? record.status
      : status;
  const normalized = {
    schemaVersion: WORKER_RESULT_SCHEMA_VERSION,
    status: declaredStatus,
    summary:
      typeof record.summary === "string"
        ? capStr(record.summary, RESULT_CAPS.summaryChars)
        : "",
    findings,
    filesRead: capList(
      record.filesRead,
      RESULT_CAPS.maxFilesRead,
      RESULT_CAPS.pathChars,
    ),
    blockers: capList(
      record.blockers,
      RESULT_CAPS.maxBlockers,
      RESULT_CAPS.blockerChars,
    ),
    ...(truncated ? { truncated: true } : {}),
  };
  const parsed = workerResultSchema.safeParse(normalized);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: `Invalid worker result at ${issue.path.join(".") || "root"}: ${issue.message}`,
    };
  }
  return { ok: true, result: capWorkerResult(parsed.data) };
}

export interface WorkerDiffFile {
  path: string;
  status: string;
  additions?: number;
  deletions?: number;
  binary?: boolean;
  renamedFrom?: string;
}

export interface WorkerDiffSummary {
  baseCommit: string;
  files: WorkerDiffFile[];
  patchPreview: string;
  truncated?: boolean;
  /** Complete-diff content hash rechecked at Apply, issue #24. */
  contentHash?: string;
}

/**
 * Truthful isolation state for a write worker, issue #24. A git
 * worktree is workspace isolation only, never an OS sandbox.
 * Repository test execution is either blocked or explicitly
 * approved host execution; there is no implicit sandbox claim.
 */
export interface WorkerIsolationState {
  workspace: "git-worktree";
  process: "host";
  testExecution: "blocked" | "host-approved";
  description: string;
}

/** Bounded scheduling explanation for one worker, issue #23. */
export interface WorkerSchedulingState {
  /** Parallel read-only admission enabled for this run. */
  parallelEnabled: boolean;
  origin: "local" | "ssh" | "remote" | "cloud" | "unknown";
  /** Effective resource limit governing this worker. */
  resourceLimit: number;
  poolKey: string;
  capacityStatus: string;
  requiredContextTokens?: number | null;
  autoStart?: boolean | null;
  queueState?: string | null;
  /** Bounded usage. Undefined cost means unknown, never zero. */
  usage: {
    contextTokens: number;
    toolCalls: number;
    tokens: number;
    costUsd?: number;
  };
}

export interface WorkerRoutingTrace {
  traceVersion: 1;
  policyVersion: 1;
  modelSetVersion: string;
  modelId: string;
  source: "explicit" | "pinned" | "automatic" | "default" | "none";
  origin: "local" | "ssh" | "remote" | "cloud" | "unknown";
  tier?: "fast" | "balanced" | "strong";
  estimatedCost?: number;
  reason: string;
  excluded: Array<{
    modelId: string;
    reasons: string[];
  }>;
}

export interface WorkerFleetContextEvidence {
  provider?: string | null;
  loadedContextTokens?: number | null;
  configuredContextTokens?: number | null;
  contextPerSlot?: number | null;
  parallelSlots?: number | null;
  activeSlots?: number | null;
  vramFreeMiB?: number | null;
  vramTotalMiB?: number | null;
  vramPerSlotMiB?: number | null;
  modelWeightsMiB?: number | null;
  kvCacheBytesPerToken?: number | null;
  kvCacheMiBPerSlot?: number | null;
  requiredVramMiBPerSlot?: number | null;
  measuredSlots?: number | null;
  capacityScore?: number | null;
  observedAt?: number | null;
}

export interface WorkerContextRequirement {
  systemTokens: number;
  toolTokens: number;
  taskTokens: number;
  evidenceTokens: number;
  outputReserveTokens: number;
  safetyTokens: number;
  requiredTokens: number;
}

export interface WorkerFleetContext {
  allocationKey?: string | null;
  sessionId?: string | null;
  requestedTokens?: number | null;
  requirement?: WorkerContextRequirement | null;
  queued?: boolean | null;
  queueReason?: string | null;
  requiredContextTokens?: number | null;
  allocatedTokens?: number | null;
  budgetTokens?: number | null;
  usedTokens?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  modelContextTokens?: number | null;
  effectiveContextTokens?: number | null;
  source?: string | null;
  isolation?: string | null;
  fallbackReason?: string | null;
  vramUsedBytes?: number | null;
  vramTotalBytes?: number | null;
  kvCacheBytes?: number | null;
  kvCacheTokens?: number | null;
  evidence?: string | WorkerFleetContextEvidence | null;
  vramEvidence?: string | null;
  kvEvidence?: string | null;
}

export interface WorkerFleetProvenance {
  agentId: string;
  machine: string;
  origin: "local" | "ssh" | "remote" | "cloud" | "unknown";
  endpointId?: string;
  deviceId?: string;
  instanceId?: string;
  modelId: string;
  modelIdentityId?: string;
  modelTitle: string;
  architecture?: string;
  family?: string;
  quantization?: string;
  quant?: string;
  parameterSize?: string | number;
  parameters?: string | number;
  parameterCount?: string | number;
  contextLength?: number | null;
  metadata?: Record<string, unknown>;
  details?: Record<string, unknown>;
  task: string;
  status: WorkerStatus;
  resultSummary?: string;
  blocker?: string;
  requiredContextTokens?: number | null;
  autoStart?: boolean | null;
  queueState?: string | null;
  context?: WorkerFleetContext;
}

export interface FleetBlocker {
  kind: "tailscale-approval";
  machine: string;
  user?: string;
  sshPort: number;
  remotePort: number;
  approvalUrl: string;
  recordedAt: number;
  expiresAt: number;
}

export function validateTailscaleApprovalUrl(
  value: unknown,
): string | undefined {
  if (typeof value !== "string" || value.length > 512) return undefined;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return undefined;
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "login.tailscale.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    !/^\/a\/[A-Za-z0-9_-]{1,256}$/.test(url.pathname)
  ) {
    return undefined;
  }
  return url.toString();
}

export function normalizeFleetBlocker(
  value: unknown,
): FleetBlocker | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const approvalUrl = validateTailscaleApprovalUrl(record.approvalUrl);
  const machine =
    typeof record.machine === "string" ? record.machine.trim() : "";
  const user =
    typeof record.user === "string" && record.user.trim()
      ? record.user.trim()
      : undefined;
  const sshPort = record.sshPort;
  const remotePort = record.remotePort;
  const recordedAt = record.recordedAt;
  const expiresAt = record.expiresAt;
  if (
    record.kind !== "tailscale-approval" ||
    !approvalUrl ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(machine) ||
    machine.includes("..") ||
    (user !== undefined &&
      !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(user)) ||
    !Number.isInteger(sshPort) ||
    (sshPort as number) < 1 ||
    (sshPort as number) > 65535 ||
    !Number.isInteger(remotePort) ||
    (remotePort as number) < 1 ||
    (remotePort as number) > 65535 ||
    typeof recordedAt !== "number" ||
    !Number.isFinite(recordedAt) ||
    recordedAt <= 0 ||
    typeof expiresAt !== "number" ||
    !Number.isFinite(expiresAt) ||
    expiresAt <= recordedAt
  ) {
    return undefined;
  }
  return {
    kind: "tailscale-approval",
    machine,
    ...(user ? { user } : {}),
    sshPort: sshPort as number,
    remotePort: remotePort as number,
    approvalUrl,
    recordedAt,
    expiresAt,
  };
}

export function fleetBlockerKey(blocker: FleetBlocker): string {
  return [
    blocker.machine,
    blocker.user ?? "",
    blocker.sshPort,
    blocker.remotePort,
    blocker.approvalUrl,
    blocker.expiresAt,
  ].join("|");
}

export interface WorkerSnapshot {
  workerId: string;
  modelIdentityId?: string;
  agentId?: string;
  agentTitle?: string;
  machineId?: string;
  machineLabel?: string;
  endpointId?: string;
  deviceId?: string;
  instanceId?: string;
  objective?: string;
  tailscaleApproval?: {
    machineId?: string;
    machineLabel?: string;
    approvalUrl: string;
  };
  /** Execution attempt, 1-based. Retry creates a new attempt (442). */
  attempt?: number;
  attemptId?: string;
  /** Owning run for this worker when a snapshot merges parallel runs. */
  runId?: string;
  /** Decomposition subtask id when this worker runs a plan subtask. */
  subtaskId?: string;
  /** Explicit dependency or budget waiting reason, issue #17. */
  waitingReason?: string;
  requiredContextTokens?: number | null;
  autoStart?: boolean | null;
  queueState?: string | null;
  scheduling?: WorkerSchedulingState;
  routing?: WorkerRoutingTrace;
  fleet?: WorkerFleetProvenance;
  repairAttempts?: number;
  decisionReason?: string;
  title: string;
  status: WorkerStatus;
  modelTitle: string;
  modelLocation: string;
  startedAt?: number;
  endedAt?: number;
  elapsedMs: number;
  tokensUsed: number;
  contextTokens: number;
  toolsAllowed: string[];
  toolsCalled: string[];
  validationFailures: number;
  error?: string;
  result?: WorkerResult;
  mode?: "read" | "write";
  isolation?: WorkerIsolationState;
  diff?: WorkerDiffSummary;
  applyState?:
    "pending" | "applied" | "rejected" | "conflict" | "abandoned" | "none";
  /** Verification checks bound to this worker diff, issue #26. */
  checks?: CheckRecord[];
  verificationOutcome?: CheckOutcome;
  /** Why Apply is unavailable, when verification does not pass. */
  applyBlockedReason?: string;
}

export interface WorkerRunSynthesis {
  status: string;
  objective?: string;
  totals?: {
    contextTokens: number;
    toolCalls: number;
    tokens: number;
    wallMs: number;
    costUsd?: number;
    repairTurns: number;
  };
  subtasks?: Array<{
    id: string;
    status: string;
    attempt?: number;
    waitingReason?: string;
    repairTurns?: number;
    decisionReason?: string;
    blockers?: string[];
  }>;
}

export interface WorkerRunSnapshot {
  runId: string;
  status?: string;
  synthesis?: string | WorkerRunSynthesis;
  synthesisState?: WorkerRunSynthesis;
  notice?: string;
  workersStarted?: number;
  sessionId?: string;
  toolCallId?: string;
  createdAt: number;
  workers: WorkerSnapshot[];
  /**
   * Durable journal health when Phase C journaling is configured.
   * durable is false whenever persistence is degraded: the run is
   * then session-only and must not be presented as durable.
   */
  persistence?: {
    durable: boolean;
    degraded: boolean;
    error?: string;
  };
  /** Deterministic verification checks for this run (issue #19). */
  checks?: CheckRecord[];
  verificationOutcome?: CheckOutcome;
  /** Repair, replan, approval, and blocker state, issue #20. */
  repairReplan?: RepairReplanState;
  /** Bounded capacity snapshot behind scheduling, issue #21. */
  capacity?: CapacitySnapshot;
  blockers?: FleetBlocker[];
}

export const workerSnapshotSchema = z.object({
  workerId: z.string(),
  modelIdentityId: z.string().min(1).max(512).optional(),
  agentId: z.string().min(1).max(200).optional(),
  agentTitle: z.string().min(1).max(200).optional(),
  machineId: z.string().min(1).max(200).optional(),
  machineLabel: z.string().min(1).max(200).optional(),
  endpointId: z.string().min(1).max(300).optional(),
  deviceId: z.string().min(1).max(200).optional(),
  instanceId: z.string().min(1).max(200).optional(),
  objective: z.string().min(1).max(2000).optional(),
  tailscaleApproval: z
    .object({
      machineId: z.string().min(1).max(200).optional(),
      machineLabel: z.string().min(1).max(200).optional(),
      approvalUrl: z.string().min(1).max(2048),
    })
    .strict()
    .optional(),
  attempt: z.number().int().min(1).optional(),
  runId: z.string().optional(),
  subtaskId: z.string().optional(),
  waitingReason: z.string().max(512).optional(),
  requiredContextTokens: z.number().min(0).max(10_000_000).nullish(),
  autoStart: z.boolean().nullish(),
  queueState: z.string().max(128).nullish(),
  scheduling: z
    .object({
      parallelEnabled: z.boolean(),
      origin: z.enum(["local", "ssh", "remote", "cloud", "unknown"]),
      resourceLimit: z.number().int().min(1).max(64),
      poolKey: z.string().max(256),
      capacityStatus: z.string().max(64),
      requiredContextTokens: z.number().min(0).max(10_000_000).nullish(),
      autoStart: z.boolean().nullish(),
      queueState: z.string().max(128).nullish(),
      usage: z.object({
        contextTokens: z.number().min(0).max(10_000_000),
        toolCalls: z.number().int().min(0).max(100_000),
        tokens: z.number().min(0).max(10_000_000),
        costUsd: z.number().min(0).max(1_000_000).optional(),
      }),
    })
    .optional(),
  routing: z
    .object({
      traceVersion: z.literal(1),
      policyVersion: z.literal(1),
      modelSetVersion: z.string().max(32),
      modelId: z.string().max(128),
      source: z.enum(["explicit", "pinned", "automatic", "default", "none"]),
      origin: z.enum(["local", "ssh", "remote", "cloud", "unknown"]),
      tier: z.enum(["fast", "balanced", "strong"]).optional(),
      estimatedCost: z.number().nonnegative().optional(),
      reason: z.string().max(240),
      excluded: z
        .array(
          z.object({
            modelId: z.string().max(128),
            reasons: z.array(z.string().max(80)).max(2),
          }),
        )
        .max(2),
    })
    .optional(),
  fleet: z
    .object({
      agentId: z.string().min(1).max(128),
      machine: z.string().min(1).max(128),
      origin: z.enum(["local", "ssh", "remote", "cloud", "unknown"]),
      endpointId: z.string().min(1).max(512).optional(),
      deviceId: z.string().min(1).max(200).optional(),
      instanceId: z.string().min(1).max(200).optional(),
      modelId: z.string().min(1).max(300),
      modelIdentityId: z.string().min(1).max(512).optional(),
      modelTitle: z.string().min(1).max(300),
      architecture: z.string().max(200).optional(),
      family: z.string().max(200).optional(),
      quantization: z.string().max(100).optional(),
      quant: z.string().max(100).optional(),
      parameterSize: z.union([z.string().max(100), z.number().nonnegative()]).optional(),
      parameters: z.union([z.string().max(100), z.number().nonnegative()]).optional(),
      parameterCount: z.union([z.string().max(100), z.number().nonnegative()]).optional(),
      contextLength: z.number().min(0).max(10_000_000).nullish(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      details: z.record(z.string(), z.unknown()).optional(),
      task: z.string().min(1).max(600),
      status: workerStatusSchema,
      resultSummary: z.string().max(1200).optional(),
      blocker: z.string().max(1024).optional(),
      requiredContextTokens: z.number().min(0).max(10_000_000).nullish(),
      autoStart: z.boolean().nullish(),
      queueState: z.string().max(128).nullish(),
      context: z
        .object({
          allocationKey: z.string().max(1024).nullish(),
          sessionId: z.string().max(512).nullish(),
          requestedTokens: z.number().min(0).max(10_000_000).nullish(),
          requirement: z
            .object({
              systemTokens: z.number().min(0),
              toolTokens: z.number().min(0),
              taskTokens: z.number().min(0),
              evidenceTokens: z.number().min(0),
              outputReserveTokens: z.number().min(0),
              safetyTokens: z.number().min(0),
              requiredTokens: z.number().min(0),
            })
            .nullish(),
          queued: z.boolean().nullish(),
          queueReason: z.string().max(1024).nullish(),
          requiredContextTokens: z.number().min(0).max(10_000_000).nullish(),
          allocatedTokens: z.number().min(0).max(10_000_000).nullish(),
          budgetTokens: z.number().min(0).max(10_000_000).nullish(),
          usedTokens: z.number().min(0).max(10_000_000).nullish(),
          inputTokens: z.number().min(0).max(10_000_000).nullish(),
          outputTokens: z.number().min(0).max(10_000_000).nullish(),
          modelContextTokens: z.number().min(0).max(10_000_000).nullish(),
          effectiveContextTokens: z
            .number()
            .min(0)
            .max(10_000_000)
            .nullish(),
          source: z.string().max(128).nullish(),
          isolation: z.string().max(128).nullish(),
          fallbackReason: z.string().max(1024).nullish(),
          vramUsedBytes: z.number().min(0).max(1_000_000_000_000).nullish(),
          vramTotalBytes: z.number().min(0).max(1_000_000_000_000).nullish(),
          kvCacheBytes: z.number().min(0).max(1_000_000_000_000).nullish(),
          kvCacheTokens: z.number().min(0).max(10_000_000).nullish(),
          evidence: z
            .union([
              z.string().max(1024),
              z
                .object({
                  provider: z.string().max(128).nullish(),
                  loadedContextTokens: z.number().min(0).nullish(),
                  configuredContextTokens: z.number().min(0).nullish(),
                  contextPerSlot: z.number().min(0).nullish(),
                  parallelSlots: z.number().min(0).nullish(),
                  activeSlots: z.number().min(0).nullish(),
                  vramFreeMiB: z.number().min(0).nullish(),
                  vramTotalMiB: z.number().min(0).nullish(),
                  vramPerSlotMiB: z.number().min(0).nullish(),
                  modelWeightsMiB: z.number().min(0).nullish(),
                  kvCacheBytesPerToken: z.number().min(0).nullish(),
                  kvCacheMiBPerSlot: z.number().min(0).nullish(),
                  requiredVramMiBPerSlot: z.number().min(0).nullish(),
                  measuredSlots: z.number().min(0).nullish(),
                  capacityScore: z.number().min(0).nullish(),
                  observedAt: z.number().min(0).nullish(),
                }),
            ])
            .nullish(),
          vramEvidence: z.string().max(1024).nullish(),
          kvEvidence: z.string().max(1024).nullish(),
        })
        .optional(),
    })
    .optional(),
  repairAttempts: z.number().int().min(0).max(32).optional(),
  decisionReason: z.string().max(512).optional(),
  title: z.string(),
  status: workerStatusSchema,
  modelTitle: z.string(),
  modelLocation: z.string(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  elapsedMs: z.number(),
  tokensUsed: z.number(),
  contextTokens: z.number(),
  toolsAllowed: z.array(z.string()),
  toolsCalled: z.array(z.string()),
  validationFailures: z.number(),
  error: z.string().optional(),
  result: workerResultSchema.optional(),
  mode: z.enum(["read", "write"]).optional(),
  isolation: z
    .object({
      workspace: z.literal("git-worktree"),
      process: z.literal("host"),
      testExecution: z.enum(["blocked", "host-approved"]),
      description: z.string().max(512),
    })
    .optional(),
  diff: z
    .object({
      baseCommit: z.string(),
      files: z.array(
        z.object({
          path: z.string(),
          status: z.string(),
          additions: z.number().optional(),
          deletions: z.number().optional(),
          binary: z.boolean().optional(),
          renamedFrom: z.string().optional(),
        }),
      ),
      patchPreview: z.string(),
      truncated: z.boolean().optional(),
      contentHash: z.string().max(128).optional(),
    })
    .optional(),
  applyState: z
    .enum(["pending", "applied", "rejected", "conflict", "abandoned", "none"])
    .optional(),
  checks: z.array(z.record(z.string(), z.unknown())).max(64).optional(),
  verificationOutcome: z
    .enum(["PASS", "FAIL", "SKIPPED", "NOT RUN"])
    .optional(),
  applyBlockedReason: z.string().max(1024).optional(),
});

const workerRunSynthesisSchema = z.object({
  status: z.string().min(1).max(64),
  objective: z.string().max(600).optional(),
  totals: z
    .object({
      contextTokens: z.number().min(0).max(10_000_000),
      toolCalls: z.number().int().min(0).max(100_000),
      tokens: z.number().min(0).max(10_000_000),
      wallMs: z.number().min(0).max(86_400_000),
      costUsd: z.number().min(0).max(1_000_000).optional(),
      repairTurns: z.number().int().min(0).max(32),
    })
    .optional(),
  subtasks: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        status: z.string().min(1).max(64),
        attempt: z.number().int().min(0).max(32).optional(),
        waitingReason: z.string().max(512).optional(),
        repairTurns: z.number().int().min(0).max(32).optional(),
        decisionReason: z.string().max(512).optional(),
        blockers: z.array(z.string().max(400)).max(8).optional(),
      }),
    )
    .max(64)
    .optional(),
});

export const workerRunSnapshotSchema = z.object({
  runId: z.string(),
  status: z.string().max(64).optional(),
  synthesis: z
    .union([z.string().max(20000), workerRunSynthesisSchema])
    .optional(),
  synthesisState: workerRunSynthesisSchema.optional(),
  notice: z.string().max(4000).optional(),
  workersStarted: z.number().int().min(0).max(1000).optional(),
  verification: z
    .union([
      z.enum(["PASS", "FAIL", "SKIPPED", "NOT RUN"]),
      z.record(z.string(), z.unknown()),
    ])
    .optional(),
  sessionId: z.string().optional(),
  toolCallId: z.string().optional(),
  createdAt: z.number(),
  workers: z.array(workerSnapshotSchema),
  persistence: z
    .object({
      durable: z.boolean(),
      degraded: z.boolean(),
      error: z.string().optional(),
    })
    .optional(),
  checks: z.array(z.record(z.string(), z.unknown())).max(64).optional(),
  verificationOutcome: z
    .enum(["PASS", "FAIL", "SKIPPED", "NOT RUN"])
    .optional(),
  repairReplan: z.record(z.string(), z.unknown()).optional(),
  capacity: z.record(z.string(), z.unknown()).optional(),
  blockers: z.array(z.record(z.string(), z.unknown())).max(32).optional(),
});

function jsonObjectAt(
  text: string,
  start: number,
): { value: unknown; end: number } | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) {
        try {
          return { value: JSON.parse(text.slice(start, i + 1)), end: i + 1 };
        } catch {
          return undefined;
        }
      }
    }
  }
  return undefined;
}

function verificationOutcomeOf(value: unknown): CheckOutcome | undefined {
  const raw =
    typeof value === "string"
      ? value
      : value && typeof value === "object"
        ? ((value as Record<string, unknown>).outcome ??
          (value as Record<string, unknown>).status)
        : undefined;
  return raw === "PASS" || raw === "FAIL" || raw === "SKIPPED" || raw === "NOT RUN"
    ? raw
    : undefined;
}

function normalizedSnapshotRecord(
  candidate: unknown,
  depth: number,
): Record<string, unknown> | undefined {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    return undefined;
  }
  const record = candidate as Record<string, unknown>;
  if (depth < 3 && typeof record.contextText === "string") {
    const inner = parseWorkerRunSnapshot(record.contextText, depth + 1);
    if (inner) {
      return {
        ...(inner as unknown as Record<string, unknown>),
        ...(typeof record.notice === "string" ? { notice: record.notice } : {}),
        ...(typeof record.workersStarted === "number"
          ? { workersStarted: record.workersStarted }
          : {}),
      };
    }
  }
  const nested =
    record.snapshot &&
    typeof record.snapshot === "object" &&
    !Array.isArray(record.snapshot)
      ? (record.snapshot as Record<string, unknown>)
      : undefined;
  const merged: Record<string, unknown> = nested
    ? {
        ...nested,
        status: record.status ?? nested.status,
        synthesis: record.synthesis ?? nested.synthesis,
        synthesisState: record.synthesisState ?? nested.synthesisState,
        notice: record.notice ?? nested.notice,
        workersStarted: record.workersStarted ?? nested.workersStarted,
        verification: record.verification ?? nested.verification,
        verificationOutcome:
          nested.verificationOutcome ??
          verificationOutcomeOf(record.verification ?? nested.verification),
      }
    : {
        ...record,
        verificationOutcome:
          record.verificationOutcome ??
          verificationOutcomeOf(record.verification),
      };
  const normalizeStatus = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    const status = value.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if (status === "partially_completed" || status === "partially_complete") {
      return "partial";
    }
    if (status === "complete" || status === "succeeded" || status === "success") {
      return "completed";
    }
    if (status === "error" || status === "errored") return "failed";
    return status;
  };
  merged.status = normalizeStatus(merged.status);
  if (
    typeof merged.verificationOutcome === "string" &&
    merged.verificationOutcome.toUpperCase() === "PARTIAL"
  ) {
    merged.status = "partial";
    merged.verificationOutcome = undefined;
  }
  const synthesisState =
    merged.synthesisState &&
    typeof merged.synthesisState === "object" &&
    !Array.isArray(merged.synthesisState)
      ? (merged.synthesisState as Record<string, unknown>)
      : undefined;
  if (synthesisState) {
    synthesisState.status = normalizeStatus(synthesisState.status);
    if (synthesisState.status === "partial") {
      merged.status = "partial";
    } else if (
      merged.status === undefined &&
      typeof synthesisState.status === "string"
    ) {
      merged.status = synthesisState.status;
    }
  }
  if (typeof merged.synthesis === "string") {
    merged.synthesis = merged.synthesis.slice(0, 20000);
  } else if (
    merged.synthesis &&
    typeof merged.synthesis === "object" &&
    !Array.isArray(merged.synthesis)
  ) {
    const synthesis = merged.synthesis as Record<string, unknown>;
    synthesis.status = normalizeStatus(synthesis.status);
    if (typeof synthesis.objective === "string") {
      synthesis.objective = synthesis.objective.slice(0, 600);
    }
    if (synthesis.status === "partial") {
      merged.status = "partial";
    } else if (merged.status === undefined && typeof synthesis.status === "string") {
      merged.status = synthesis.status;
    }
  }
  if (typeof merged.notice === "string") {
    merged.notice = merged.notice.slice(0, 4000);
  }
  merged.createdAt ??= 0;
  for (const worker of Array.isArray(merged.workers) ? merged.workers : []) {
    if (!worker || typeof worker !== "object") continue;
    const w = worker as Record<string, unknown>;
    const text = (...values: unknown[]) =>
      values.find((value) => typeof value === "string" && value) as
        | string
        | undefined;
    w.status = normalizeStatus(w.status);
    w.agentTitle ??= text(w.agentName, w.agent);
    w.machineLabel ??= text(w.machineName, w.machine);
    w.endpointId ??= text(w.endpoint);
    w.deviceId ??= text(w.device);
    w.objective ??= text(w.task);
    if (typeof w.objective === "string") {
      w.objective = w.objective.slice(0, 2000);
    }
    const fleet =
      w.fleet && typeof w.fleet === "object"
        ? (w.fleet as Record<string, unknown>)
        : undefined;
    if (fleet) {
      fleet.status = normalizeStatus(fleet.status ?? w.status);
      fleet.agentId ??= text(w.agentId, w.workerId);
      fleet.machine ??= text(w.machineLabel, w.machineName, w.machine);
      fleet.origin ??=
        typeof w.modelLocation === "string" &&
        /^ssh\b/i.test(w.modelLocation)
          ? "ssh"
          : typeof w.modelLocation === "string" &&
              /^local\b/i.test(w.modelLocation)
            ? "local"
            : "unknown";
      fleet.modelTitle ??= text(w.modelTitle, fleet.modelId);
      fleet.modelId ??= text(fleet.modelTitle, w.modelTitle);
      fleet.task = text(fleet.task, w.objective, w.title, w.workerId)?.slice(
        0,
        600,
      );
      if (!fleet.machine || !fleet.modelId || !fleet.modelTitle || !fleet.task) {
        delete w.fleet;
      }
    }
    const fleetNow =
      w.fleet && typeof w.fleet === "object"
        ? (w.fleet as Record<string, unknown>)
        : undefined;
    w.modelIdentityId ??= text(fleetNow?.modelIdentityId);
    w.title ??= text(w.objective, w.subtaskId, w.workerId) ?? "Worker";
    w.modelTitle ??=
      text(fleetNow?.modelTitle, fleetNow?.modelId) ?? "Model not reported";
    w.modelLocation ??=
      fleetNow && typeof fleetNow.origin === "string" && fleetNow.origin !== "unknown"
        ? `${fleetNow.origin === "ssh" ? "SSH" : fleetNow.origin === "local" ? "Local" : fleetNow.origin} ${text(fleetNow.machine) ?? ""}`.trim()
        : (text(w.machineLabel) ?? "Location not reported");
    w.elapsedMs ??= 0;
    w.tokensUsed ??= 0;
    w.contextTokens ??= 0;
    w.toolsAllowed ??= [];
    w.toolsCalled ??= [];
    w.validationFailures ??= 0;
    if (
      typeof w.verificationOutcome === "string" &&
      w.verificationOutcome.toUpperCase() === "PARTIAL"
    ) {
      w.verificationOutcome = "FAIL";
    }
    const result =
      w.result && typeof w.result === "object"
        ? (w.result as Record<string, unknown>)
        : undefined;
    if (result) {
      result.schemaVersion ??= WORKER_RESULT_SCHEMA_VERSION;
      result.status = normalizeStatus(result.status ?? w.status);
      result.summary ??= text(w.error) ?? "";
      result.findings ??= [];
      result.filesRead ??= [];
      result.blockers ??= text(w.error) ? [text(w.error)] : [];
    }
    if (!w.tailscaleApproval && typeof w.approvalUrl === "string") {
      w.tailscaleApproval = {
        machineLabel:
          typeof w.machineLabel === "string" ? w.machineLabel : undefined,
        approvalUrl: w.approvalUrl,
      };
    }
  }
  return merged;
}

function snapshotCandidate(
  candidate: unknown,
  depth: number,
): WorkerRunSnapshot | undefined {
  const merged = normalizedSnapshotRecord(candidate, depth);
  if (!merged) return undefined;
  const parsed = workerRunSnapshotSchema.safeParse(merged);
  if (!parsed.success) return undefined;
  const { verification: _verification, ...data } = parsed.data;
  return {
    ...data,
    workers: parsed.data.workers.map((worker) => ({
      ...worker,
      checks: worker.checks ? parseCheckRecords(worker.checks) : undefined,
    })),
    checks: parsed.data.checks
      ? parseCheckRecords(parsed.data.checks)
      : undefined,
    repairReplan: parsed.data.repairReplan
      ? parseRepairReplanState(parsed.data.repairReplan)
      : undefined,
    capacity: parsed.data.capacity
      ? parseCapacitySnapshot(parsed.data.capacity)
      : undefined,
    blockers: parsed.data.blockers
      ? [
          ...new Map(
            parsed.data.blockers
              .map((blocker) => normalizeFleetBlocker(blocker))
              .filter(
                (blocker): blocker is FleetBlocker => blocker !== undefined,
              )
              .map((blocker) => [fleetBlockerKey(blocker), blocker]),
          ).values(),
        ]
      : undefined,
  };
}

/** Parse a run snapshot from tool output text, for the chat UI. */
export function parseWorkerRunSnapshot(
  text: string,
  depth = 0,
): WorkerRunSnapshot | undefined {
  let scanned = 0;
  for (let index = text.indexOf("{"); index !== -1 && scanned < 64; ) {
    scanned++;
    const found = jsonObjectAt(text, index);
    if (found) {
      const snapshot = snapshotCandidate(found.value, depth);
      if (snapshot) return snapshot;
      index = text.indexOf("{", found.end);
    } else {
      index = text.indexOf("{", index + 1);
    }
  }
  return undefined;
}

// Precise bounded contract failure, so invalid snapshots fail closed visibly.
export function explainWorkerRunSnapshotFailure(
  text: string,
): string | undefined {
  let best: { score: number; reason: string } | undefined;
  let scanned = 0;
  for (let index = text.indexOf("{"); index !== -1 && scanned < 64; ) {
    scanned++;
    const found = jsonObjectAt(text, index);
    if (!found) {
      index = text.indexOf("{", index + 1);
      continue;
    }
    index = text.indexOf("{", found.end);
    const candidate = found.value;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      continue;
    }
    const record = candidate as Record<string, unknown>;
    const nested =
      record.snapshot && typeof record.snapshot === "object"
        ? (record.snapshot as Record<string, unknown>)
        : undefined;
    const score = ["runId", "workers", "workersStarted", "synthesis", "notice"]
      .filter((key) => key in record || (nested ? key in nested : false))
      .length;
    if (score === 0) continue;
    const merged = normalizedSnapshotRecord(candidate, 0);
    if (!merged) continue;
    const parsed = workerRunSnapshotSchema.safeParse(merged);
    if (parsed.success) return undefined;
    const issues = [
      ...new Set(
        parsed.error.issues.map((issue) => {
          const path = issue.path.length ? issue.path.join(".") : "snapshot";
          return `${path}: ${issue.message}`;
        }),
      ),
    ].slice(0, 4);
    const reason = issues.join("; ").slice(0, 512);
    if (!best || score > best.score) best = { score, reason };
  }
  return best?.reason ?? "no JSON worker snapshot object was found";
}

export const SUBAGENT_PHASE_A_LIMITS = {
  maxWorkers: 3,
  maxStepsPerWorker: 12,
  runTimeoutMs: 10 * 60 * 1000,
  maxToolsPerWorker: 8,
  parentOverheadTokenBudget: 600,
} as const;

export function clampMaxWorkers(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return SUBAGENT_PHASE_A_LIMITS.maxWorkers;
  }
  return Math.min(
    SUBAGENT_PHASE_A_LIMITS.maxWorkers,
    Math.max(1, Math.floor(value)),
  );
}

export const SUBAGENT_PHASE_C_LIMITS = {
  defaultMaxWriters: 2,
  hardMaxWriters: 3,
} as const;

/** Phase C writer cap: default 2, hard max 3, minimum 1. */
export function clampMaxWriters(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return SUBAGENT_PHASE_C_LIMITS.defaultMaxWriters;
  }
  return Math.min(
    SUBAGENT_PHASE_C_LIMITS.hardMaxWriters,
    Math.max(1, Math.floor(value)),
  );
}
