import type { ModelOrigin } from "../llm/modelRouter";

/**
 * Resource capacity telemetry (issue #21, M4.S1).
 *
 * Pure module: turns provider, host, and MCP tool-server capacity
 * signals into bounded snapshots a scheduler can explain. Origin is
 * recorded separately from capacity and is never proof of capacity.
 * Missing, stale, unsupported, or inconsistent telemetry resolves to
 * capacity one, so concurrency never increases on absent evidence.
 * Local model hosts stay serial by default: a higher local capacity
 * needs an explicit override backed by a measurement reference.
 * Different model names on one host share one pool, because a model
 * name does not prove independent GPU capacity. MCP tool servers use
 * their own pool kind, independent from model-host capacity.
 */

export type CapacityResourceKind = "model-host" | "mcp-tool-server";

export type CapacityStatus =
  | "trusted"
  | "serial-default"
  | "unknown"
  | "stale"
  | "unsupported"
  | "inconsistent";

export interface CapacitySignal {
  kind: CapacityResourceKind;
  /** Host or server identity. Model names must not be used here. */
  resourceId?: string;
  origin?: ModelOrigin;
  providerId?: string;
  /** Recorded for explanation only, never part of the pool key. */
  modelId?: string;
  /** ISO timestamp the signal was observed. */
  observedAt?: string;
  /** Where the signal came from, for scheduler explanation. */
  source?: string;
  supported?: boolean;
  providerLimit?: number;
  modelConcurrency?: number;
  hostConcurrency?: number;
  gpuAvailable?: boolean;
  queueDepth?: number;
  activeCount?: number;
  /** Explicit configured concurrency, local hosts included. */
  explicitConcurrencyOverride?: number;
  /** Measurement evidence backing an explicit override. */
  overrideMeasurementRef?: string;
}

export interface CapacitySnapshot {
  schemaVersion: 1;
  kind: CapacityResourceKind;
  poolKey: string;
  origin: ModelOrigin;
  providerId?: string;
  modelId?: string;
  capacity: number;
  status: CapacityStatus;
  reasons: string[];
  source: string;
  observedAt?: string;
  ageMs?: number;
  providerLimit?: number;
  modelConcurrency?: number;
  hostConcurrency?: number;
  gpuAvailable?: boolean;
  queueDepth?: number;
  activeCount?: number;
  explicitConcurrencyOverride?: number;
  overrideMeasurementRef?: string;
  explanation: string;
}

export const MAX_CAPACITY = 64;
const MAX_TEXT = 128;
const MAX_REASONS = 8;

function boundedText(value: string | undefined): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, MAX_TEXT) : undefined;
}

function validLimit(value: number | undefined): boolean {
  return (
    value === undefined ||
    (Number.isInteger(value) && value >= 1 && value <= MAX_CAPACITY)
  );
}

function validCount(value: number | undefined): boolean {
  return (
    value === undefined ||
    (Number.isInteger(value) && value >= 0 && value <= 100_000)
  );
}

/**
 * Pool identity. Model-host pools key on kind, origin, and host or
 * provider identity, never on the model name, so two local models on
 * one host share one GPU pool. A missing local resource id means the
 * single local host. MCP servers pool separately by server id.
 */




function maxDefined(values: Array<number | undefined>): number | undefined {
  const defined = values.filter(
    (value): value is number => value !== undefined,
  );
  return defined.length ? Math.max(...defined) : undefined;
}

const CAPACITY_STATUSES: ReadonlySet<string> = new Set([
  "trusted",
  "serial-default",
  "unknown",
  "stale",
  "unsupported",
  "inconsistent",
]);

/**
 * Parse a serialized snapshot, for replay and UI rendering. A
 * capacity above one survives only with trusted status, so a
 * tampered or stale record cannot raise concurrency.
 */
export function parseCapacitySnapshot(
  value: unknown,
): CapacitySnapshot | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  if (
    record.schemaVersion !== 1 ||
    (record.kind !== "model-host" && record.kind !== "mcp-tool-server") ||
    typeof record.poolKey !== "string" ||
    typeof record.capacity !== "number" ||
    typeof record.status !== "string" ||
    !CAPACITY_STATUSES.has(record.status)
  ) {
    return undefined;
  }
  const status = record.status as CapacityStatus;
  const capacity =
    status === "trusted"
      ? Math.max(1, Math.min(MAX_CAPACITY, Math.floor(record.capacity)))
      : 1;
  const reasons = Array.isArray(record.reasons)
    ? record.reasons
        .filter((entry): entry is string => typeof entry === "string")
        .slice(0, MAX_REASONS)
        .map((entry) => entry.slice(0, 256))
    : [];
  return {
    schemaVersion: 1,
    kind: record.kind,
    poolKey: record.poolKey.slice(0, MAX_TEXT),
    origin: (["local", "ssh", "remote", "cloud", "unknown"].includes(
      record.origin as string,
    )
      ? record.origin
      : "unknown") as ModelOrigin,
    providerId: boundedText(record.providerId as string),
    modelId: boundedText(record.modelId as string),
    capacity,
    status,
    reasons,
    source: boundedText(record.source as string) ?? "none",
    observedAt: boundedText(record.observedAt as string),
    explanation:
      typeof record.explanation === "string"
        ? record.explanation.slice(0, 512)
        : "",
  };
}
