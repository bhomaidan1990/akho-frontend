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
}

export function isDurableAuditProof(v: unknown): v is DurableAuditProof {
  return (
    !!v &&
    typeof v === "object" &&
    (v as DurableAuditProof).durable === true &&
    typeof (v as DurableAuditProof).entryId === "string" &&
    (v as DurableAuditProof).entryId.length > 0
  );
}

export function applyAuditGate(
  policy: ToolPolicy,
  auditProof: DurableAuditProof | boolean | undefined | null,
): AuditGateResult {
  if (
    auditRequiredBeforeExecution(policy) &&
    !isDurableAuditProof(auditProof)
  ) {
    return {
      policy: "allowedWithPermission",
      outcome: "ask",
      downgraded: true,
    };
  }
  return { policy, outcome: outcomeForPolicy(policy), downgraded: false };
}
