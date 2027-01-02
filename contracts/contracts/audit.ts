import type {
  PermissionAuditEntry,
  PermissionAuditOutcome,
} from "../tools/permissions/permissionModes";

export interface AuditAppendInput extends PermissionAuditEntry {
  outcome: PermissionAuditOutcome;
  /** Raw session id; only its fingerprint is persisted. */
  sessionId?: string;
  executionId: string;
}

export interface DurableAuditEntry extends PermissionAuditEntry {
  outcome: PermissionAuditOutcome;
  seq: number;
  prevHash: string;
  hash: string;
  sessionFingerprint?: string;
  executionId?: string;
}

export interface AuditVerification {
  ok: boolean;
  checked: number;
  error?: string;
}

export interface AuditListResult {
  entries: DurableAuditEntry[];
  total: number;
  verification: AuditVerification;
}

/** Browser-specific metadata events; page or form content is never accepted. */
export const BROWSER_AUDIT_EVENT_TYPES = [
  "pair",
  "revoke",
  "connect",
  "disconnect",
  "grant",
  "deny",
  "request",
  "approve",
  "result",
  "stop",
  "cancel",
  "security-reject",
] as const;

export type BrowserAuditEventType = (typeof BROWSER_AUDIT_EVENT_TYPES)[number];

export const BROWSER_AUDIT_ACTION_TYPES = [
  "list-tabs",
  "read-page",
  "read-cursor",
  "wait",
  "scroll",
  "click",
  "fill",
  "select",
  "set-checked",
  "press-key",
  "action-plan",
  "submit-form",
  "read-console",
  "run-javascript",
] as const;

export type BrowserAuditActionType =
  (typeof BROWSER_AUDIT_ACTION_TYPES)[number];

export const BROWSER_AUDIT_DECISION_SOURCES = [
  "user",
  "browser-policy",
  "chrome-permission",
  "broker",
] as const;

export type BrowserAuditDecisionSource =
  (typeof BROWSER_AUDIT_DECISION_SOURCES)[number];

export const BROWSER_AUDIT_OUTCOMES = [
  "allowed",
  "denied",
  "approved",
  "completed",
  "cancelled",
  "rejected",
  "failed",
] as const;

export type BrowserAuditOutcome = (typeof BROWSER_AUDIT_OUTCOMES)[number];

export const BROWSER_AUDIT_REASON_CODES = [
  "none",
  "not-paired",
  "pairing-window-closed",
  "pairing-timeout",
  "fingerprint-mismatch",
  "signature-invalid",
  "session-invalid",
  "origin-not-granted",
  "origin-changed",
  "chrome-permission-missing",
  "restricted-page",
  "high-impact",
  "sensitive-field",
  "ambiguous-target",
  "approval-required",
  "approval-denied",
  "approval-expired",
  "stop-latched",
  "stale-workspace",
  "stale-engine",
  "stale-target",
  "stale-run",
  "cancelled",
  "audit-failure",
  "protocol-invalid",
  "rate-limited",
  "unsupported",
  "disconnected",
  "busy",
] as const;

export type BrowserAuditReasonCode =
  (typeof BROWSER_AUDIT_REASON_CODES)[number];

export interface BrowserAuditAppendInput {
  timestamp: number;
  eventType: BrowserAuditEventType;
  installationId: string;
  pairingId?: string;
  sessionId?: string;
  workspaceId?: string;
  agentRunId?: string;
  /** Must be an origin only, never a URL/path/query/fragment. */
  origin?: string;
  /** Session-local Chrome tab id; only a fingerprint is persisted. */
  tabId?: number | string;
  actionType?: BrowserAuditActionType;
  decisionSource?: BrowserAuditDecisionSource;
  outcome?: BrowserAuditOutcome;
  reasonCode: BrowserAuditReasonCode;
  /** SHA-256 of an exact, bounded action plan. Never action contents. */
  planHash?: string;
  actionCount?: number;
}

export interface DurableBrowserAuditEntry {
  kind: "browser";
  schemaVersion: 2;
  eventId: string;
  timestamp: number;
  eventType: BrowserAuditEventType;
  installationFingerprint: string;
  pairingFingerprint?: string;
  sessionFingerprint?: string;
  workspaceFingerprint?: string;
  agentRunFingerprint?: string;
  origin?: string;
  tabFingerprint?: string;
  actionType?: BrowserAuditActionType;
  decisionSource?: BrowserAuditDecisionSource;
  outcome?: BrowserAuditOutcome;
  reasonCode: BrowserAuditReasonCode;
  planHash?: string;
  actionCount?: number;
  seq: number;
  prevHash: string;
  hash: string;
}

export interface BrowserAuditListResult {
  entries: DurableBrowserAuditEntry[];
  total: number;
  verification: AuditVerification;
}
