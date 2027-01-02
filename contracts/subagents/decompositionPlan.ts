import { z } from "zod";

import type { PlanDocument } from "../index";

/**
 * Bounded decomposition planning contracts (issue #16, M2.S2).
 *
 * Pure module: deterministic complexity assessment, a versioned
 * subtask schema, and validation that runs before any worker starts.
 * Planner output is untrusted. Strict objects reject unknown fields,
 * so a planner cannot smuggle permissions or extra capabilities
 * past validation. Write subtasks (issue #25, M5.S2) exist in the
 * schema but validation rejects them unless the caller explicitly
 * passes allowWriteTasks after presenting the plan for approval:
 * declaring a write kind never grants write permission by itself.
 */

export const DECOMPOSITION_PLAN_SCHEMA_VERSION = 1;

/** Generic per-worker context floor. A subtask budget below this is
 * repaired up to the floor before dispatch, never sent tiny. Capacity
 * above the floor is measured by the backend, not assumed here. */
export const MIN_WORKER_CONTEXT_TOKENS = 32768;

export const DECOMPOSITION_CAPS = {
  maxTasks: 8,
  minTasks: 2,
  maxDependenciesPerTask: 4,
  maxDependencyDepth: 4,
  maxAcceptanceCriteria: 6,
  objectiveChars: 600,
  maxTaskContextChars: 12000,
  acceptanceChars: 300,
  idChars: 64,
  maxPlannerOutputChars: 32000,
} as const;

/** Read capabilities a subtask may request. Mirrors the Phase A allowlist. */
export const READ_CAPABILITIES = [
  "ls",
  "grep_search",
  "file_glob_search",
  "read_file",
  "read_file_range",
] as const;
export type ReadCapability = (typeof READ_CAPABILITIES)[number];

/** Write capabilities a write subtask may request. Phase B allowlist subset. */
export const WRITE_CAPABILITIES = [
  "write_file",
  "edit_file",
  "delete_file",
] as const;
export type WriteCapability = (typeof WRITE_CAPABILITIES)[number];

/** Safe defaults when a planner omits write metadata. Declaring these
 * in a plan grants no permission: execution and Apply stay separate. */
export const DEFAULT_WRITE_CAPABILITIES: readonly WriteCapability[] = [
  "edit_file",
];
export const DEFAULT_WRITE_BUDGET = {
  contextTokens: MIN_WORKER_CONTEXT_TOKENS,
  toolCalls: 20,
  timeSeconds: 300,
} as const;

/** Capability labels are future worker allowlist entries, not callable
 * tools. Map the real Agent tool names a model may send by mistake. */
export const WRITE_CAPABILITY_ALIASES: Record<string, WriteCapability> = {
  create_new_file: "write_file",
  edit_existing_file: "edit_file",
  single_find_and_replace: "edit_file",
  multi_edit: "edit_file",
  rename_file: "edit_file",
};

const budgetSchema = z
  .object({
    contextTokens: z.number().int().min(0).max(200000),
    toolCalls: z.number().int().min(0).max(100),
    timeSeconds: z.number().int().min(0).max(3600),
    costUsd: z.number().min(0).max(1000).optional(),
  })
  .strict();
export type SubtaskBudget = z.infer<typeof budgetSchema>;

export const decompositionSubtaskSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(DECOMPOSITION_CAPS.idChars)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/),
    objective: z.string().min(1).max(DECOMPOSITION_CAPS.objectiveChars),
    context: z.string().max(DECOMPOSITION_CAPS.maxTaskContextChars).optional(),
    files: z.array(z.string().min(1).max(300)).max(40).optional(),
    acceptanceCriteria: z
      .array(z.string().min(1).max(DECOMPOSITION_CAPS.acceptanceChars))
      .min(1)
      .max(DECOMPOSITION_CAPS.maxAcceptanceCriteria),
    dependencies: z
      .array(z.string().min(1).max(DECOMPOSITION_CAPS.idChars))
      .max(DECOMPOSITION_CAPS.maxDependenciesPerTask)
      .default([]),
    requiredReadCapabilities: z
      .array(z.enum(READ_CAPABILITIES))
      .min(1)
      .max(READ_CAPABILITIES.length),
    requiresVision: z.boolean().default(false),
    // Explicit task kind (issue #25). Default read: a planner that
    // omits kind gets read-only work, never write access.
    kind: z.enum(["read", "write"]).default("read"),
    writeCapabilities: z
      .array(z.enum(WRITE_CAPABILITIES))
      .max(WRITE_CAPABILITIES.length)
      .default([]),
    risk: z.enum(["low", "normal", "high"]),
    budget: budgetSchema,
    // A planner may only propose pending work. Claiming any other
    // status is a validation failure. Mode must agree with kind,
    // checked in validateDecompositionPlan.
    status: z.literal("pending").default("pending"),
    mode: z.enum(["read-only", "write"]).default("read-only"),
  })
  .strict();
export type DecompositionSubtask = z.infer<typeof decompositionSubtaskSchema>;

export const decompositionPlanSchema = z
  .object({
    schemaVersion: z.literal(DECOMPOSITION_PLAN_SCHEMA_VERSION),
    objective: z.string().min(1).max(DECOMPOSITION_CAPS.objectiveChars),
    subtasks: z
      .array(decompositionSubtaskSchema)
      .min(1)
      .max(DECOMPOSITION_CAPS.maxTasks),
  })
  .strict();
export type DecompositionPlan = z.infer<typeof decompositionPlanSchema>;

export interface DecompositionBudgetLimits {
  maxContextTokens: number;
  maxToolCalls: number;
  maxTimeSeconds: number;
  /** Undefined means no configured cost cap. Unknown cost never bypasses a cap. */
  maxCostUsd?: number;
}

export const DEFAULT_DECOMPOSITION_LIMITS: DecompositionBudgetLimits = {
  maxContextTokens: DECOMPOSITION_CAPS.maxTasks * MIN_WORKER_CONTEXT_TOKENS,
  maxToolCalls: 120,
  maxTimeSeconds: 1800,
};

export type PlanValidationResult =
  | {
      ok: true;
      plan: DecompositionPlan;
      /** Subtask ids in stable sequential execution order. */
      order: string[];
      totals: Required<Omit<SubtaskBudget, "costUsd">> & { costUsd?: number };
      planHash: string;
    }
  | { ok: false; errors: string[] };

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Validate untrusted planner output. Every check runs before any
 * worker could start: schema shape, string and count limits,
 * duplicate ids, unknown or self dependencies, cycles, dependency
 * depth, capability escalation (strict schema plus read-only enum),
 * and aggregate budgets.
 */
export interface DecompositionValidationOptions {
  /**
   * Permit write subtasks in the validated plan. Default false:
   * planner output alone can never grant write permission. Only a
   * caller that presents the complete write plan for explicit
   * human approval before dispatch may pass true (issue #25).
   */
  allowWriteTasks?: boolean;
  allowSingleWriteTask?: boolean;
}

export function validateDecompositionPlan(
  input: unknown,
  limits: DecompositionBudgetLimits = DEFAULT_DECOMPOSITION_LIMITS,
  options: DecompositionValidationOptions = {},
): PlanValidationResult {
  const parsed = decompositionPlanSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues
        .slice(0, 12)
        .map((issue) => `${issue.path.join(".") || "plan"}: ${issue.message}`),
    };
  }
  const plan = parsed.data;
  const errors: string[] = [];
  if (plan.subtasks.length < DECOMPOSITION_CAPS.minTasks) {
    const isApprovedSingleWrite =
      options.allowSingleWriteTask === true &&
      plan.subtasks.length === 1 &&
      plan.subtasks[0].kind === "write" &&
      options.allowWriteTasks === true;
    if (!isApprovedSingleWrite) {
      errors.push(
        `plan needs at least ${DECOMPOSITION_CAPS.minTasks} subtasks; a single task is allowed only for an explicitly approved isolated write dispatch`,
      );
    }
  }
  const ids = new Set<string>();
  for (const task of plan.subtasks) {
    if (ids.has(task.id)) errors.push(`duplicate subtask id: ${task.id}`);
    ids.add(task.id);
    const caps = new Set(task.requiredReadCapabilities);
    if (caps.size !== task.requiredReadCapabilities.length) {
      errors.push(`duplicate read capability in subtask ${task.id}`);
    }
    const deps = new Set(task.dependencies);
    if (deps.size !== task.dependencies.length) {
      errors.push(`duplicate dependency in subtask ${task.id}`);
    }
    const writeCaps = new Set(task.writeCapabilities);
    if (writeCaps.size !== task.writeCapabilities.length) {
      errors.push(`duplicate write capability in subtask ${task.id}`);
    }
    if (task.kind === "write") {
      if (task.mode !== "write") {
        errors.push(`write subtask ${task.id} must declare mode write`);
      }
      if (task.writeCapabilities.length === 0) {
        errors.push(`write subtask ${task.id} must declare writeCapabilities`);
      }
      if (!options.allowWriteTasks) {
        errors.push(
          `write subtask ${task.id} is not permitted without explicit write plan approval`,
        );
      }
    } else {
      if (task.mode !== "read-only") {
        errors.push(`read subtask ${task.id} must declare mode read-only`);
      }
      if (task.writeCapabilities.length > 0) {
        errors.push(
          `read subtask ${task.id} cannot request write capabilities`,
        );
      }
    }
  }
  for (const task of plan.subtasks) {
    for (const dep of task.dependencies) {
      if (dep === task.id) {
        errors.push(`subtask ${task.id} depends on itself`);
      } else if (!ids.has(dep)) {
        errors.push(`subtask ${task.id} depends on unknown subtask ${dep}`);
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  // Stable topological order: ready tasks keep planner order.
  const byId = new Map(plan.subtasks.map((task) => [task.id, task]));
  const depth = new Map<string, number>();
  const order: string[] = [];
  const done = new Set<string>();
  let progressed = true;
  while (order.length < plan.subtasks.length && progressed) {
    progressed = false;
    for (const task of plan.subtasks) {
      if (done.has(task.id)) continue;
      if (task.dependencies.every((dep) => done.has(dep))) {
        const taskDepth =
          task.dependencies.length === 0
            ? 1
            : Math.max(...task.dependencies.map((dep) => depth.get(dep) ?? 1)) +
              1;
        depth.set(task.id, taskDepth);
        done.add(task.id);
        order.push(task.id);
        progressed = true;
      }
    }
  }
  if (order.length < plan.subtasks.length) {
    const cyclic = plan.subtasks
      .filter((task) => !done.has(task.id))
      .map((task) => task.id);
    return {
      ok: false,
      errors: [`dependency cycle involving: ${cyclic.join(", ")}`],
    };
  }
  const maxDepth = Math.max(...depth.values());
  if (maxDepth > DECOMPOSITION_CAPS.maxDependencyDepth) {
    errors.push(
      `dependency depth ${maxDepth} exceeds limit ${DECOMPOSITION_CAPS.maxDependencyDepth}`,
    );
  }

  const totals = {
    contextTokens: plan.subtasks.reduce(
      (sum, t) => sum + t.budget.contextTokens,
      0,
    ),
    toolCalls: plan.subtasks.reduce((sum, t) => sum + t.budget.toolCalls, 0),
    timeSeconds: plan.subtasks.reduce(
      (sum, t) => sum + t.budget.timeSeconds,
      0,
    ),
    costUsd: plan.subtasks.every((t) => t.budget.costUsd !== undefined)
      ? plan.subtasks.reduce((sum, t) => sum + (t.budget.costUsd ?? 0), 0)
      : undefined,
  };
  if (totals.contextTokens > limits.maxContextTokens) {
    errors.push(
      `aggregate context budget ${totals.contextTokens} exceeds limit ${limits.maxContextTokens}`,
    );
  }
  if (totals.toolCalls > limits.maxToolCalls) {
    errors.push(
      `aggregate tool budget ${totals.toolCalls} exceeds limit ${limits.maxToolCalls}`,
    );
  }
  if (totals.timeSeconds > limits.maxTimeSeconds) {
    errors.push(
      `aggregate time budget ${totals.timeSeconds} exceeds limit ${limits.maxTimeSeconds}`,
    );
  }
  if (limits.maxCostUsd !== undefined) {
    if (totals.costUsd === undefined) {
      errors.push("aggregate cost is unknown and cannot bypass the cost cap");
    } else if (totals.costUsd > limits.maxCostUsd) {
      errors.push(
        `aggregate cost budget ${totals.costUsd} exceeds limit ${limits.maxCostUsd}`,
      );
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const orderedPlan: DecompositionPlan = {
    ...plan,
    subtasks: order.map((id) => byId.get(id) as DecompositionSubtask),
  };
  return {
    ok: true,
    plan: orderedPlan,
    order,
    totals,
    planHash: stableHash(JSON.stringify(orderedPlan)),
  };
}

export interface ComplexitySignals {
  taskType: "simple" | "standard" | "complex";
  /** Files in scope. Alone this never triggers decomposition. */
  scopeFiles: number;
  /** Estimated context tokens for the request, when known. */
  contextTokens?: number;
  /** Usable context limit, when known. */
  contextLimit?: number;
  /** Independent areas that can be investigated separately. */
  independentAreas: number;
  /** Distinct acceptance criteria in the request. */
  acceptanceCriteria: number;
  risk: "low" | "normal" | "high";
}

export interface ComplexityAssessment {
  decompose: boolean;
  score: number;
  reasons: string[];
}

/**
 * Deterministic threshold. Decomposition needs independent areas and
 * distinct acceptance criteria plus a score from task type, context
 * pressure, areas and criteria. Multi-file scope alone scores zero.
 */
export function assessDecomposition(
  signals: ComplexitySignals,
): ComplexityAssessment {
  const reasons: string[] = [];
  let score = 0;
  if (signals.taskType === "complex") {
    score += 2;
    reasons.push("complex task type");
  } else if (signals.taskType === "standard") {
    score += 1;
    reasons.push("standard task type");
  }
  const pressure =
    signals.contextTokens !== undefined &&
    signals.contextLimit !== undefined &&
    signals.contextLimit > 0 &&
    Number.isFinite(signals.contextTokens) &&
    Number.isFinite(signals.contextLimit)
      ? signals.contextTokens / signals.contextLimit
      : undefined;
  if (pressure !== undefined && pressure >= 0.7) {
    score += 2;
    reasons.push("high context pressure");
  } else if (pressure !== undefined && pressure >= 0.5) {
    score += 1;
    reasons.push("moderate context pressure");
  }
  if (signals.independentAreas >= 3) {
    score += 2;
    reasons.push("three or more independent areas");
  } else if (signals.independentAreas === 2) {
    score += 1;
    reasons.push("two independent areas");
  }
  if (signals.acceptanceCriteria >= 4) {
    score += 2;
    reasons.push("four or more acceptance criteria");
  } else if (signals.acceptanceCriteria >= 2) {
    score += 1;
    reasons.push("multiple acceptance criteria");
  }
  if (signals.scopeFiles >= 10 && signals.independentAreas >= 2) {
    score += 1;
    reasons.push("wide scope across independent areas");
  }
  const decompose =
    score >= 4 &&
    signals.independentAreas >= 2 &&
    signals.acceptanceCriteria >= 2;
  if (!decompose) {
    reasons.push("below decomposition threshold, single-agent path");
  }
  return { decompose, score, reasons };
}


/** Read capabilities that are actually active in the central registry.
 * Undefined means the caller has no registry snapshot (legacy contract
 * use); every frontend construction site passes its active tool names,
 * so an inactive capability such as a disabled glob tool is never
 * required from a worker. */
export function activeReadCapabilities(
  activeToolNames?: Iterable<string>,
): ReadCapability[] {
  if (!activeToolNames) return [...READ_CAPABILITIES];
  const active = new Set(activeToolNames);
  return READ_CAPABILITIES.filter((capability) => active.has(capability));
}

export function workerContextBudget(requested?: number): number {
  return Number.isFinite(requested)
    ? Math.min(200000, Math.max(MIN_WORKER_CONTEXT_TOKENS, Math.ceil(requested as number)))
    : MIN_WORKER_CONTEXT_TOKENS;
}

const FALLBACK_AREAS = [
  "frontend",
  "backend",
  "tests",
  "docs",
  "ui",
  "api",
  "database",
  "security",
  "performance",
  "accessibility",
] as const;

export function deterministicResearchPlan(
  objective: string,
  slices: string[],
  activeToolNames?: Iterable<string>,
): DecompositionPlan | undefined {
  const capabilities = activeReadCapabilities(activeToolNames);
  const cleanSlices = [...new Set(slices.map((slice) => slice.trim()).filter(Boolean))].slice(0, 4);
  if (cleanSlices.length < 2 || capabilities.length === 0) return undefined;
  const plan: DecompositionPlan = {
    schemaVersion: 1,
    objective: objective.trim().slice(0, DECOMPOSITION_CAPS.objectiveChars) || "Review the requested areas",
    subtasks: cleanSlices.map((slice, index) => ({
      id: `slice-${index + 1}`,
      objective: `Review ${slice} read-only with exact file evidence`.slice(0, DECOMPOSITION_CAPS.objectiveChars),
      context: `Original request: ${objective.trim().slice(0, 1200)}\nInvestigate only the ${slice} slice. Do not edit files. If a tool is unavailable, use another active read tool or record an explicit blocker; do not retry an identical failing call.`,
      acceptanceCriteria: ["Exact evidence cited or explicit blocker recorded"],
      dependencies: [],
      requiredReadCapabilities: capabilities,
      requiresVision: false,
      kind: "read" as const,
      writeCapabilities: [],
      risk: "normal" as const,
      budget: {
        contextTokens: MIN_WORKER_CONTEXT_TOKENS,
        toolCalls: 12,
        timeSeconds: 300,
      },
      status: "pending" as const,
      mode: "read-only" as const,
    })),
  };
  const validated = validateDecompositionPlan(plan);
  return validated.ok ? validated.plan : undefined;
}

/** Deterministic split for a 0 or 1 subtask read plan: investigation
 * plus independent evidence verification. The original subtask id,
 * objective, files, context, criteria, capabilities, and budget are
 * preserved where present (budget clamped only so the pair fits the
 * aggregate caps). Read-only only: write work is never split here and
 * no capability is widened beyond the repaired active registry set. */
function splitReadPlanForRepair(
  raw: Record<string, any>,
  repairedSubtasks: any[],
  capabilities: ReadCapability[],
): DecompositionPlan | undefined {
  const base =
    repairedSubtasks.length === 1 &&
    repairedSubtasks[0] &&
    typeof repairedSubtasks[0] === "object" &&
    !Array.isArray(repairedSubtasks[0])
      ? repairedSubtasks[0]
      : {};
  if (base.kind === "write") return undefined;
  const planObjective =
    typeof raw.objective === "string" && raw.objective.trim()
      ? raw.objective.trim().slice(0, DECOMPOSITION_CAPS.objectiveChars)
      : "Review the requested work read-only";
  const objective =
    typeof base.objective === "string" && base.objective.trim()
      ? base.objective.slice(0, DECOMPOSITION_CAPS.objectiveChars)
      : planObjective;
  const id =
    typeof base.id === "string" &&
    base.id.length <= DECOMPOSITION_CAPS.idChars &&
    /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(base.id)
      ? base.id
      : "investigation";
  const verifyId =
    `${id.slice(0, DECOMPOSITION_CAPS.idChars - "-verify".length)}-verify`;
  const validFiles: string[] = Array.isArray(base.files)
    ? base.files.filter(
        (file: unknown): file is string =>
          typeof file === "string" && !!file.trim() && file.length <= 300,
      )
    : [];
  const files = [...new Set(validFiles)].slice(0, 40);
  const context =
    typeof base.context === "string" && base.context.trim()
      ? base.context.slice(0, DECOMPOSITION_CAPS.maxTaskContextChars)
      : `Plan objective: ${planObjective}\nInvestigate read-only with exact file evidence. Do not edit files. If a tool is unavailable, use another active read tool or record an explicit blocker; do not retry an identical failing call.`;
  const acceptanceCriteria = (
    Array.isArray(base.acceptanceCriteria)
      ? base.acceptanceCriteria.filter(
          (criterion: unknown) =>
            typeof criterion === "string" &&
            criterion.trim() &&
            criterion.length <= DECOMPOSITION_CAPS.acceptanceChars,
        )
      : []
  ).slice(0, DECOMPOSITION_CAPS.maxAcceptanceCriteria);
  const requested = Array.isArray(base.requiredReadCapabilities)
    ? base.requiredReadCapabilities.filter((capability: string) =>
        (capabilities as readonly string[]).includes(capability),
      )
    : [];
  const requiredReadCapabilities = requested.length ? requested : capabilities;
  const rawBudget =
    base.budget && typeof base.budget === "object" ? base.budget : {};
  const budget: SubtaskBudget = {
    contextTokens: Math.min(
      workerContextBudget(rawBudget.contextTokens),
      Math.floor(DEFAULT_DECOMPOSITION_LIMITS.maxContextTokens / 2),
    ),
    toolCalls: Math.min(
      Number.isInteger(rawBudget.toolCalls)
        ? Math.min(100, Math.max(1, rawBudget.toolCalls))
        : 12,
      Math.floor(DEFAULT_DECOMPOSITION_LIMITS.maxToolCalls / 2),
    ),
    timeSeconds: Math.min(
      Number.isInteger(rawBudget.timeSeconds)
        ? Math.min(3600, Math.max(1, rawBudget.timeSeconds))
        : 300,
      Math.floor(DEFAULT_DECOMPOSITION_LIMITS.maxTimeSeconds / 2),
    ),
    ...(Number.isFinite(rawBudget.costUsd) &&
    rawBudget.costUsd >= 0 &&
    rawBudget.costUsd <= 1000
      ? { costUsd: rawBudget.costUsd }
      : {}),
  };
  const shared = {
    ...(files.length ? { files } : {}),
    acceptanceCriteria: acceptanceCriteria.length
      ? acceptanceCriteria
      : ["Exact evidence cited or explicit blocker recorded"],
    dependencies: [] as string[],
    requiredReadCapabilities,
    requiresVision: base.requiresVision === true,
    kind: "read" as const,
    writeCapabilities: [] as WriteCapability[],
    risk: ["low", "normal", "high"].includes(base.risk)
      ? base.risk
      : ("normal" as const),
    budget,
    status: "pending" as const,
    mode: "read-only" as const,
  };
  const plan: DecompositionPlan = {
    schemaVersion: 1,
    objective: planObjective,
    subtasks: [
      { ...shared, id, objective, context },
      {
        ...shared,
        id: verifyId,
        objective: `Independently verify evidence for: ${objective}`.slice(
          0,
          DECOMPOSITION_CAPS.objectiveChars,
        ),
        context: `Independent evidence verification: recheck the same scope yourself with exact file evidence, confirm or refute the investigation claims, and record explicit blockers. Do not edit files.\n\n${context}`.slice(
          0,
          DECOMPOSITION_CAPS.maxTaskContextChars,
        ),
      },
    ],
  };
  const validated = validateDecompositionPlan(plan);
  return validated.ok ? validated.plan : undefined;
}

export interface DecompositionRepairResult {
  plan?: DecompositionPlan;
  repairs: string[];
  errors: string[];
}

/** Repair a model or caller supplied decomposition plan into the exact
 * backend contract: budget floor, active registry capabilities only,
 * deduped dependencies, explicit read-only defaults. When the supplied
 * plan still cannot validate, fall back to a deterministic read-only
 * decomposition from its own subtask objectives or named areas, and a
 * 0 or 1 subtask read plan splits into investigation plus independent
 * evidence verification, so one invalid plan never becomes repeated
 * identical validation failures with no workers started. */
export function repairDecompositionPlan(
  input: unknown,
  activeToolNames?: Iterable<string>,
): DecompositionRepairResult {
  const repairs: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { repairs, errors: ["plan: must be an object"] };
  }
  const capabilities = activeReadCapabilities(activeToolNames);
  if (capabilities.length === 0) {
    return {
      repairs,
      errors: ["no active read capability in the central tool registry; no worker was started"],
    };
  }
  const raw = input as Record<string, any>;
  const rawSubtasks = Array.isArray(raw.subtasks) ? raw.subtasks : [];
  const ids = new Set(
    rawSubtasks.map((task: any) => task?.id).filter((id: unknown) => typeof id === "string"),
  );
  const subtasks = rawSubtasks.map((task: any) => {
    if (!task || typeof task !== "object" || Array.isArray(task)) return task;
    const budget = task.budget && typeof task.budget === "object" ? task.budget : {};
    const contextTokens = workerContextBudget(budget.contextTokens);
    if (budget.contextTokens !== contextTokens) {
      repairs.push(`subtask ${task.id ?? "?"} context budget raised to ${contextTokens}`);
    }
    const requested = Array.isArray(task.requiredReadCapabilities)
      ? task.requiredReadCapabilities
      : [];
    const kept = [...new Set(requested.filter((capability: string) =>
      (capabilities as readonly string[]).includes(capability),
    ))];
    const dropped = requested.filter((capability: string) => !kept.includes(capability));
    if (dropped.length) {
      repairs.push(`subtask ${task.id ?? "?"} dropped inactive capabilities ${dropped.join(", ")}`);
    }
    const requiredReadCapabilities = kept.length ? kept : capabilities;
    if (!kept.length) {
      repairs.push(`subtask ${task.id ?? "?"} capabilities set to active registry tools`);
    }
    const dependencies = Array.isArray(task.dependencies)
      ? [...new Set(task.dependencies.filter((dep: string) => dep !== task.id && ids.has(dep)))]
      : [];
    return {
      ...task,
      acceptanceCriteria:
        Array.isArray(task.acceptanceCriteria) && task.acceptanceCriteria.length
          ? task.acceptanceCriteria
          : ["Exact evidence cited or explicit blocker recorded"],
      dependencies,
      requiredReadCapabilities,
      kind: task.kind === "write" ? "write" : "read",
      writeCapabilities: task.kind === "write" ? task.writeCapabilities ?? [] : [],
      risk: ["low", "normal", "high"].includes(task.risk) ? task.risk : "normal",
      budget: {
        ...budget,
        contextTokens,
        toolCalls: Number.isInteger(budget.toolCalls)
          ? Math.min(100, Math.max(1, budget.toolCalls))
          : 12,
        timeSeconds: Number.isInteger(budget.timeSeconds)
          ? Math.min(3600, Math.max(1, budget.timeSeconds))
          : 300,
      },
      status: "pending",
      mode: task.kind === "write" ? "write" : "read-only",
    };
  });
  const candidate = { schemaVersion: 1, objective: raw.objective, subtasks };
  const validated = validateDecompositionPlan(candidate, DEFAULT_DECOMPOSITION_LIMITS, {
    allowWriteTasks: subtasks.some((task: any) => task?.kind === "write"),
    allowSingleWriteTask: subtasks.length === 1 && subtasks[0]?.kind === "write",
  });
  if (validated.ok) return { plan: validated.plan, repairs, errors: [] };
  // A write subtask is never split or converted into read work here.
  if (
    subtasks.length <= 1 &&
    subtasks.some((task: any) => task?.kind === "write")
  ) {
    return { repairs, errors: validated.errors };
  }
  // A usable single read subtask (only the minimum count failed) splits
  // with its identity preserved, so Resume result mapping keeps the
  // original subtask id instead of area slice ids.
  if (
    subtasks.length === 1 &&
    validated.errors.length === 1 &&
    validated.errors[0].startsWith("plan needs at least")
  ) {
    const split = splitReadPlanForRepair(raw, subtasks, capabilities);
    if (split) {
      repairs.push(
        "single read plan split into investigation plus independent evidence verification",
      );
      return { plan: split, repairs, errors: [] };
    }
  }
  const objective = typeof raw.objective === "string" ? raw.objective : "";
  const slicesFromTasks = rawSubtasks
    .map((task: any) => (typeof task?.objective === "string" ? task.objective : ""))
    .filter(Boolean);
  const lower = objective.toLowerCase();
  const slicesFromAreas = FALLBACK_AREAS.filter((area) =>
    new RegExp(`\\b${area === "tests" ? "tests?" : area === "docs" ? "docs|documentation" : area}\\b`).test(lower),
  );
  const fallback = deterministicResearchPlan(
    objective || slicesFromTasks.join("; "),
    slicesFromTasks.length >= 2 ? slicesFromTasks : [...slicesFromAreas],
    activeToolNames,
  );
  if (fallback) {
    repairs.push("invalid decomposition replaced by deterministic read-only fallback");
    return { plan: fallback, repairs, errors: [] };
  }
  if (subtasks.length <= 1) {
    const split = splitReadPlanForRepair(raw, subtasks, capabilities);
    if (split) {
      repairs.push(
        subtasks.length === 0
          ? "empty read plan split into investigation plus independent evidence verification"
          : "single read plan split into investigation plus independent evidence verification",
      );
      return { plan: split, repairs, errors: [] };
    }
  }
  return { repairs, errors: validated.errors };
}

export function repairDelegateResearchArguments(
  args: unknown,
  activeToolNames?: Iterable<string>,
): { args: Record<string, unknown>; repairs: string[]; errors: string[] } {
  if (!args || typeof args !== "object" || Array.isArray(args)) {
    return { args: {}, repairs: [], errors: ["delegate_research arguments must be an object"] };
  }
  const record = args as Record<string, unknown>;
  if (!("plan" in record) || record.plan === undefined) {
    return { args: record, repairs: [], errors: [] };
  }
  const repaired = repairDecompositionPlan(record.plan, activeToolNames);
  if (!repaired.plan) {
    return { args: record, repairs: repaired.repairs, errors: repaired.errors };
  }
  return {
    args: { ...record, plan: repaired.plan },
    repairs: repaired.repairs,
    errors: [],
  };
}

/** Map a validated plan onto the existing PLAN.md task contract. */
export function decompositionToPlanDocument(
  plan: DecompositionPlan,
  meta: { id: string; title: string; now: number },
): PlanDocument {
  return {
    id: meta.id,
    title: meta.title,
    objective: plan.objective,
    summary: `Sequential decomposition, schema v${plan.schemaVersion}, ${plan.subtasks.length} subtasks, ${plan.subtasks.filter((task) => task.kind === "write").length} write.`,
    tasks: plan.subtasks.map((task) => ({
      id: task.id,
      title: task.objective.slice(0, 120),
      description: task.objective,
      context: task.context,
      files: [...(task.files ?? [])],
      status: "pending" as const,
      execution: task.kind === "read" ? "research" : "agent",
      dependencies: task.dependencies,
      acceptanceCriteria: task.acceptanceCriteria,
    })),
    risks: plan.subtasks
      .filter((task) => task.risk === "high")
      .map((task) => `High risk subtask ${task.id}: ${task.objective}`),
    testStrategy: [],
    status: "draft",
    createdAt: meta.now,
    updatedAt: meta.now,
  };
}
