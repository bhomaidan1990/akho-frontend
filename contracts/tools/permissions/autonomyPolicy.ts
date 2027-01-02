// Autonomy policy: permission modes tied to durable audit log.

import type { ToolPolicy } from "../terminalSecurity";
import type { PermissionAuditOutcome, PermissionMode } from "./permissionModes";
import { outcomeForPolicy, sanitizePermissionMode } from "./permissionModes";

export interface AutonomySettings {
  mode: PermissionMode;
  /** Derived from the selected permission mode: selecting Autonomous is the opt-in. */
  autonomousOptedIn: boolean;
}

export const DEFAULT_AUTONOMY_SETTINGS: AutonomySettings = {
  mode: "smart",
  autonomousOptedIn: false,
};
export const FAIL_CLOSED_AUTONOMY_SETTINGS: AutonomySettings = {
  mode: "manual",
  autonomousOptedIn: false,
};

export function resolveAutonomySettings(
  settings: Partial<AutonomySettings> | undefined | null,
): AutonomySettings {
  if (!settings) {
    return { ...FAIL_CLOSED_AUTONOMY_SETTINGS };
  }
  const mode =
    settings.mode === undefined
      ? DEFAULT_AUTONOMY_SETTINGS.mode
      : sanitizePermissionMode(settings.mode);
  return {
    mode,
    // Selecting Autonomous is the opt-in. A stale per-session flag
    // must not reintroduce approval prompts in a new session.
    autonomousOptedIn: mode === "autonomous",
  };
}

/** All outcomes are audited; auto-approval is gated on audit success. */
export function auditRequiredBeforeExecution(policy: ToolPolicy): boolean {
  return policy === "allowedWithoutPermission";
}

export interface AuditGateResult {
  policy: ToolPolicy;
  outcome: PermissionAuditOutcome;
  /** True when an auto-approval was downgraded because auditing failed. */
  downgraded: boolean;
}

export interface DurableAuditProof {
  durable: true;
  entryId: string;
  seq: number;
  prevHash: string;
  executionId: string;
  toolName: string;
  outcome: PermissionAuditOutcome;
}

export interface ExpectedAuditProof {
  executionId: string;
  toolName: string;
  outcome: PermissionAuditOutcome;
}

const AUDIT_HASH_RE = /^[a-f0-9]{64}$/;

export function isDurableAuditProof(
  v: unknown,
  expected?: ExpectedAuditProof,
): v is DurableAuditProof {
  if (!v || typeof v !== "object" || !expected) return false;
  const proof = v as DurableAuditProof;
  return (
    proof.durable === true &&
    AUDIT_HASH_RE.test(proof.entryId) &&
    Number.isSafeInteger(proof.seq) &&
    proof.seq > 0 &&
    AUDIT_HASH_RE.test(proof.prevHash) &&
    proof.executionId === expected.executionId &&
    proof.toolName === expected.toolName &&
    proof.outcome === expected.outcome
  );
}

export function applyAuditGate(
  policy: ToolPolicy,
  auditProof: DurableAuditProof | boolean | undefined | null,
  expected?: ExpectedAuditProof,
): AuditGateResult {
  if (
    auditRequiredBeforeExecution(policy) &&
    !isDurableAuditProof(auditProof, expected)
  ) {
    return {
      policy: "allowedWithPermission",
      outcome: "ask",
      downgraded: true,
    };
  }
  return { policy, outcome: outcomeForPolicy(policy), downgraded: false };
}
