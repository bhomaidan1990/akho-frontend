import {
  DecompositionBudgetLimits,
  DecompositionPlan,
  validateDecompositionPlan,
} from "./decompositionPlan";
import {
  assessCheckProvenance,
  CheckRecord,
  normalizeCheckRecord,
} from "./verification";

/**
 * Bounded repair, evidence-based replanning, and approval gates
 * (issue #20, M3.S3).
 *
 * Pure module. Verification failures may drive at most two repair
 * attempts per task. After that the task is BLOCKED with evidence
 * and a next action, and worker retries cannot reset the count.
 * A replan is allowed only when executed deterministic verifier
 * evidence proves an assumption, dependency, evidence location, or
 * scope expectation was wrong. Stale evidence never qualifies.
 * Scope, cost, paid or cloud origin, capability, and write changes
 * require explicit approval. A read-to-write transition always
 * requires approval and is routed only through the M5 boundary:
 * this module never turns a read-only plan into write execution.
 * Repair history is recorded for provenance only and is never fed
 * into adaptive routing in this milestone.
 */

export const REPAIR_REPLAN_SCHEMA_VERSION = 1;
export const MAX_REPAIR_ATTEMPTS = 2;

export type FailureCategory =
  | "unsupported-claim"
  | "missing-evidence"
  | "scope-mismatch"
  | "dependency-wrong"
  | "assumption-wrong"
  | "validation-failure"
  | "stale-evidence"
  | "check-unavailable"
  | "budget-exhausted"
  | "unknown";

export type RepairOutcome =
  "repaired" | "still-failing" | "blocked" | "not-run";

export interface RepairHistoryEntry {
  schemaVersion: typeof REPAIR_REPLAN_SCHEMA_VERSION;
  id: string;
  subtaskId?: string;
  attempt: number;
  /** 1 or 2. A third repair attempt is never valid. */
  repairAttempt: number;
  failureCategory: FailureCategory;
  modelId?: string;
  outcome: RepairOutcome;
  tokens: number;
  latencyMs: number;
  /** Undefined means unknown cost, never treated as zero. */
  costUsd?: number;
  checkIds: string[];
  provenanceRef: string;
  startedAt: number;
  endedAt: number;
  reason?: string;
}

export type ApprovalReason =
  | "scope-change"
  | "cost-increase"
  | "paid-cloud-origin"
  | "write-access"
  | "capability-change"
  | "read-to-write"
  | "write-plan"
  | "test-execution";

export type ApprovalStatus = "pending" | "approved" | "denied" | "blocked";

export interface ApprovalState {
  schemaVersion: typeof REPAIR_REPLAN_SCHEMA_VERSION;
  id: string;
  kind:
    "replan" | "read-to-write" | "write-plan" | "paid-cloud" | "test-execution";
  status: ApprovalStatus;
  reasons: ApprovalReason[];
  decisionReason: string;
  originatingCheckIds: string[];
  planVersion?: number;
  proposedPlanHash?: string;
  requestedAt: number;
  decidedAt?: number;
  nextAction?: string;
}

export interface RepairReplanState {
  schemaVersion: typeof REPAIR_REPLAN_SCHEMA_VERSION;
  repairAttempts: number;
  replanCount: number;
  planVersion?: number;
  decisionReason?: string;
  approval?: ApprovalState;
  history: RepairHistoryEntry[];
  blocked?: {
    evidenceCheckIds: string[];
    nextAction: string;
  };
}

const CAPS = {
  idChars: 128,
  reasonChars: 512,
  maxCheckIds: 16,
  maxHistory: 32,
} as const;

const CATEGORIES: readonly FailureCategory[] = [
  "unsupported-claim",
  "missing-evidence",
  "scope-mismatch",
  "dependency-wrong",
  "assumption-wrong",
  "validation-failure",
  "stale-evidence",
  "check-unavailable",
  "budget-exhausted",
  "unknown",
];
const OUTCOMES: readonly RepairOutcome[] = [
  "repaired",
  "still-failing",
  "blocked",
  "not-run",
];
const APPROVAL_REASONS: readonly ApprovalReason[] = [
  "scope-change",
  "cost-increase",
  "paid-cloud-origin",
  "write-access",
  "capability-change",
  "read-to-write",
  "write-plan",
  "test-execution",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function bound(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max);
}
function cleanString(value: unknown, max: number): string | undefined {
  return typeof value === "string" && value.trim()
    ? bound(value.trim(), max)
    : undefined;
}
function cleanNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : fallback;
}
function cleanIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return [
    ...new Set(
      value
        .map((id) => cleanString(id, CAPS.idChars))
        .filter((id): id is string => id !== undefined),
    ),
  ].slice(0, CAPS.maxCheckIds);
}

/** Normalize one untrusted repair history entry, or reject it. */
export function normalizeRepairHistoryEntry(
  input: unknown,
): RepairHistoryEntry | undefined {
  if (
    !isRecord(input) ||
    input.schemaVersion !== REPAIR_REPLAN_SCHEMA_VERSION
  ) {
    return undefined;
  }
  const id = cleanString(input.id, CAPS.idChars);
  const provenanceRef = cleanString(input.provenanceRef, 300);
  const repairAttempt =
    typeof input.repairAttempt === "number" &&
    Number.isInteger(input.repairAttempt)
      ? input.repairAttempt
      : 0;
  if (
    !id ||
    !provenanceRef ||
    repairAttempt < 1 ||
    repairAttempt > MAX_REPAIR_ATTEMPTS
  ) {
    return undefined;
  }
  const startedAt = cleanNumber(input.startedAt);
  return {
    schemaVersion: REPAIR_REPLAN_SCHEMA_VERSION,
    id,
    ...(cleanString(input.subtaskId, CAPS.idChars)
      ? { subtaskId: cleanString(input.subtaskId, CAPS.idChars) }
      : {}),
    attempt:
      typeof input.attempt === "number" &&
      Number.isInteger(input.attempt) &&
      input.attempt >= 1
        ? input.attempt
        : 1,
    repairAttempt,
    failureCategory: CATEGORIES.includes(
      input.failureCategory as FailureCategory,
    )
      ? (input.failureCategory as FailureCategory)
      : "unknown",
    ...(cleanString(input.modelId, CAPS.idChars)
      ? { modelId: cleanString(input.modelId, CAPS.idChars) }
      : {}),
    outcome: OUTCOMES.includes(input.outcome as RepairOutcome)
      ? (input.outcome as RepairOutcome)
      : "not-run",
    tokens: Math.floor(cleanNumber(input.tokens)),
    latencyMs: Math.floor(cleanNumber(input.latencyMs)),
    ...(typeof input.costUsd === "number" &&
    Number.isFinite(input.costUsd) &&
    input.costUsd >= 0
      ? { costUsd: input.costUsd }
      : {}),
    checkIds: cleanIds(input.checkIds),
    provenanceRef,
    startedAt,
    endedAt: Math.max(startedAt, cleanNumber(input.endedAt, startedAt)),
    ...(cleanString(input.reason, CAPS.reasonChars)
      ? { reason: cleanString(input.reason, CAPS.reasonChars) }
      : {}),
  };
}

export function parseRepairHistory(input: unknown): RepairHistoryEntry[] {
  if (!Array.isArray(input)) {
    return [];
  }
  const seen = new Set<string>();
  return input
    .slice(0, CAPS.maxHistory)
    .map(normalizeRepairHistoryEntry)
    .filter((entry): entry is RepairHistoryEntry => {
      if (!entry || seen.has(entry.id)) {
        return false;
      }
      seen.add(entry.id);
      return true;
    });
}

/** Repair attempts already used for one task, across all retries. */
export function repairAttemptsUsed(
  history: RepairHistoryEntry[],
  subtaskId?: string,
): number {
  return history.filter(
    (entry) => subtaskId === undefined || entry.subtaskId === subtaskId,
  ).length;
}

export function normalizeApprovalState(
  input: unknown,
): ApprovalState | undefined {
  if (
    !isRecord(input) ||
    input.schemaVersion !== REPAIR_REPLAN_SCHEMA_VERSION
  ) {
    return undefined;
  }
  const id = cleanString(input.id, CAPS.idChars);
  const decisionReason = cleanString(input.decisionReason, CAPS.reasonChars);
  if (!id || !decisionReason) {
    return undefined;
  }
  const status: ApprovalStatus =
    input.status === "approved" ||
    input.status === "denied" ||
    input.status === "blocked"
      ? input.status
      : "pending";
  const requestedAt = cleanNumber(input.requestedAt);
  return {
    schemaVersion: REPAIR_REPLAN_SCHEMA_VERSION,
    id,
    kind:
      input.kind === "read-to-write" ||
      input.kind === "write-plan" ||
      input.kind === "paid-cloud" ||
      input.kind === "test-execution"
        ? input.kind
        : "replan",
    status,
    reasons: Array.isArray(input.reasons)
      ? [...new Set(input.reasons)].filter((reason): reason is ApprovalReason =>
          APPROVAL_REASONS.includes(reason as ApprovalReason),
        )
      : [],
    decisionReason,
    originatingCheckIds: cleanIds(input.originatingCheckIds),
    ...(typeof input.planVersion === "number" &&
    Number.isInteger(input.planVersion) &&
    input.planVersion >= 1
      ? { planVersion: input.planVersion }
      : {}),
    ...(cleanString(input.proposedPlanHash, 128)
      ? { proposedPlanHash: cleanString(input.proposedPlanHash, 128) }
      : {}),
    requestedAt,
    ...(typeof input.decidedAt === "number" && Number.isFinite(input.decidedAt)
      ? { decidedAt: Math.max(requestedAt, input.decidedAt) }
      : {}),
    ...(cleanString(input.nextAction, CAPS.reasonChars)
      ? { nextAction: cleanString(input.nextAction, CAPS.reasonChars) }
      : {}),
  };
}

export function parseRepairReplanState(
  input: unknown,
): RepairReplanState | undefined {
  if (
    !isRecord(input) ||
    input.schemaVersion !== REPAIR_REPLAN_SCHEMA_VERSION
  ) {
    return undefined;
  }
  const history = parseRepairHistory(input.history);
  const approval = normalizeApprovalState(input.approval);
  const blockedRaw = isRecord(input.blocked) ? input.blocked : undefined;
  const nextAction = blockedRaw
    ? cleanString(blockedRaw.nextAction, CAPS.reasonChars)
    : undefined;
  return {
    schemaVersion: REPAIR_REPLAN_SCHEMA_VERSION,
    repairAttempts: Math.min(
      CAPS.maxHistory,
      Math.floor(cleanNumber(input.repairAttempts, history.length)),
    ),
    replanCount: Math.min(16, Math.floor(cleanNumber(input.replanCount))),
    ...(typeof input.planVersion === "number" &&
    Number.isInteger(input.planVersion) &&
    input.planVersion >= 1
      ? { planVersion: input.planVersion }
      : {}),
    ...(cleanString(input.decisionReason, CAPS.reasonChars)
      ? { decisionReason: cleanString(input.decisionReason, CAPS.reasonChars) }
      : {}),
    ...(approval ? { approval } : {}),
    history,
    ...(nextAction
      ? {
          blocked: {
            evidenceCheckIds: cleanIds(blockedRaw?.evidenceCheckIds),
            nextAction,
          },
        }
      : {}),
  };
}

/** Deterministic failure category from one check record. */
export function classifyCheckFailure(check: CheckRecord): FailureCategory {
  const text = `${check.reason ?? ""} ${check.output}`.toLowerCase();
  if (text.includes("stale evidence") || text.includes("duplicate check")) {
    return "stale-evidence";
  }
  if (check.outcome === "NOT RUN" || check.outcome === "SKIPPED") {
    return "check-unavailable";
  }
  if (
    check.artifactRefs.some((ref) => ref.startsWith("dependency-wrong")) ||
    (text.includes("dependency") && text.includes("wrong"))
  ) {
    return "dependency-wrong";
  }
  if (
    check.artifactRefs.some((ref) => ref.startsWith("assumption-wrong")) ||
    (text.includes("assumption") && text.includes("wrong"))
  ) {
    return "assumption-wrong";
  }
  if (check.type === "diff-scope") {
    return "scope-mismatch";
  }
  if (check.type === "evidence") {
    return "missing-evidence";
  }
  if (check.type === "completion-claim") {
    return "unsupported-claim";
  }
  if (check.type === "command") {
    return "validation-failure";
  }
  if (text.includes("budget")) {
    return "budget-exhausted";
  }
  return "unknown";
}

const REPLAN_CATEGORIES: ReadonlySet<FailureCategory> = new Set([
  "missing-evidence",
  "scope-mismatch",
  "dependency-wrong",
  "assumption-wrong",
]);

export interface FailureAssessment {
  action: "none" | "repair" | "replan-eligible" | "blocked";
  failureCategory: FailureCategory;
  originatingCheckIds: string[];
  repairAttemptsUsed: number;
  decisionReason: string;
  nextAction?: string;
}


export interface ReplanProposalInput {
  currentPlan: unknown;
  proposedPlan: unknown;
  checks: CheckRecord[];
  expected: { runId: string; attempt: number; revision: string };
  originatingCheckIds: string[];
  currentPlanVersion: number;
  currentOrigin?: string;
  proposedOrigin?: string;
  requestedMode?: "read-only" | "write";
  limits?: DecompositionBudgetLimits;
  remainingBudget?: {
    contextTokens: number;
    toolCalls: number;
    timeSeconds: number;
    costUsd?: number;
  };
}

export type ReplanProposalResult =
  | {
      ok: true;
      plan: DecompositionPlan;
      order: string[];
      totals: {
        contextTokens: number;
        toolCalls: number;
        timeSeconds: number;
        costUsd?: number;
      };
      planHash: string;
      planVersion: number;
      approvalReasons: ApprovalReason[];
      requiresApproval: boolean;
      writeTransition: boolean;
      decisionReason: string;
      originatingCheckIds: string[];
    }
  | { ok: false; errors: string[] };

export function costIncreaseRequiresApproval(currentCostUsd: number | undefined, proposedCostUsd: number | undefined): boolean {
  return proposedCostUsd === undefined || (currentCostUsd !== undefined && proposedCostUsd > currentCostUsd);
}

function originNeedsApproval(
  currentOrigin: string | undefined,
  proposedOrigin: string | undefined,
): boolean {
  const current = (currentOrigin ?? "local").toLowerCase();
  const proposed = (proposedOrigin ?? current).toLowerCase();
  const paid = (origin: string) =>
    origin === "cloud" || origin === "paid" || origin === "unknown";
  return paid(proposed) && !paid(current);
}

function scopeChanged(
  current: DecompositionPlan,
  proposed: DecompositionPlan,
): boolean {
  if (current.objective !== proposed.objective) {
    return true;
  }
  const currentById = new Map(current.subtasks.map((task) => [task.id, task]));
  if (currentById.size !== proposed.subtasks.length) {
    return true;
  }
  return proposed.subtasks.some((task) => {
    const before = currentById.get(task.id);
    return (
      !before ||
      before.objective !== task.objective ||
      before.risk !== task.risk ||
      JSON.stringify(before.acceptanceCriteria) !==
        JSON.stringify(task.acceptanceCriteria) ||
      JSON.stringify([...before.dependencies].sort()) !==
        JSON.stringify([...task.dependencies].sort())
    );
  });
}

function capabilityChanged(
  current: DecompositionPlan,
  proposed: DecompositionPlan,
): boolean {
  const currentById = new Map(current.subtasks.map((task) => [task.id, task]));
  return proposed.subtasks.some((task) => {
    const before = currentById.get(task.id);
    if (!before) {
      return task.requiredReadCapabilities.length > 0;
    }
    return (
      JSON.stringify([...before.requiredReadCapabilities].sort()) !==
      JSON.stringify([...task.requiredReadCapabilities].sort())
    );
  });
}



