export interface ComplexityAssessment {
  schemaVersion: 1;
  band: "trivial" | "single_step" | "multi_step" | "complex";
  estimatedSteps: number;
  independentSubtasks: number;
  dependencyDepth: number;
  ambiguity: "low" | "medium" | "high";
  risk: "low" | "medium" | "high";
  contextPressure: "low" | "medium" | "high";
  needsInvestigation: boolean;
  splitRecommended: boolean;
  planRecommended: boolean;
  explicitPlanRequest: boolean;
  confidence: number;
  rationale: string;
  subtaskOutline: string[];
}

const BANDS = ["trivial", "single_step", "multi_step", "complex"];
const LEVELS = ["low", "medium", "high"];
function asNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value.trim().replace(/%$/, ""));
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function asInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const parsed = asNumber(value);
  if (parsed === undefined) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function asBool(value: unknown): boolean {
  return value === true || value === 1 || value === "true" || value === "yes";
}

function asLevel(value: unknown, fallback: "low" | "medium" | "high") {
  const text = String(value ?? "")
    .toLowerCase()
    .trim();
  if (text === "moderate" || text === "med") return "medium" as const;
  return LEVELS.includes(text) ? (text as "low" | "medium" | "high") : fallback;
}

function asBand(value: unknown): ComplexityAssessment["band"] | undefined {
  const text = String(value ?? "")
    .toLowerCase()
    .trim()
    .replace(/[\s-]+/g, "_");
  if (text === "simple" || text === "single") return "single_step";
  if (text === "moderate" || text === "multi") return "multi_step";
  if (text === "high") return "complex";
  return BANDS.includes(text)
    ? (text as ComplexityAssessment["band"])
    : undefined;
}

function jsonCandidates(raw: string): string[] {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/```(?:json)?/gi, "");
  const candidates: string[] = [];
  for (
    let start = cleaned.indexOf("{");
    start >= 0;
    start = cleaned.indexOf("{", start + 1)
  ) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < cleaned.length; i++) {
      const c = cleaned[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === "\\") escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (c === '"') inString = true;
      else if (c === "{") depth += 1;
      else if (c === "}") {
        depth -= 1;
        if (depth === 0) {
          candidates.push(cleaned.slice(start, i + 1));
          break;
        }
      }
    }
  }
  return candidates;
}

function normalizeAssessment(value: any): ComplexityAssessment | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const band = asBand(value.band);
  if (!band) return undefined;
  if (value.schemaVersion !== undefined && asNumber(value.schemaVersion) !== 1)
    return undefined;
  // A bare band is not an assessment: require at least one measured field
  // so garbage JSON can never trigger a Plan suggestion.
  if (
    value.estimatedSteps === undefined &&
    value.confidence === undefined &&
    value.planRecommended === undefined
  )
    return undefined;
  const confidenceRaw = asNumber(value.confidence);
  const confidence =
    confidenceRaw === undefined
      ? 0.5
      : Math.min(
          1,
          Math.max(0, confidenceRaw > 1 ? confidenceRaw / 100 : confidenceRaw),
        );
  const outline = (
    Array.isArray(value.subtaskOutline)
      ? value.subtaskOutline
      : typeof value.subtaskOutline === "string" && value.subtaskOutline.trim()
        ? [value.subtaskOutline]
        : []
  )
    .filter((x: unknown) => typeof x === "string" && x.trim())
    .slice(0, 8)
    .map((x: string) => x.slice(0, 120));
  return {
    schemaVersion: 1,
    band,
    estimatedSteps: asInt(
      value.estimatedSteps,
      1,
      50,
      band === "trivial" ? 1 : band === "single_step" ? 2 : 5,
    ),
    independentSubtasks: asInt(value.independentSubtasks, 0, 12, 0),
    dependencyDepth: asInt(value.dependencyDepth, 0, 6, 0),
    ambiguity: asLevel(value.ambiguity, "medium"),
    risk: asLevel(value.risk, "medium"),
    contextPressure: asLevel(value.contextPressure, "low"),
    needsInvestigation: asBool(value.needsInvestigation),
    splitRecommended: asBool(value.splitRecommended),
    planRecommended:
      value.planRecommended === undefined
        ? band === "complex"
        : asBool(value.planRecommended),
    explicitPlanRequest: asBool(value.explicitPlanRequest),
    confidence,
    rationale:
      typeof value.rationale === "string" ? value.rationale.slice(0, 280) : "",
    subtaskOutline: outline,
  };
}

export function parseComplexityAssessment(
  raw: string,
): ComplexityAssessment | undefined {
  for (const candidate of jsonCandidates(raw)) {
    try {
      const parsed = JSON.parse(candidate.replace(/,\s*([}\]])/g, "$1"));
      const assessment = normalizeAssessment(parsed);
      if (assessment) return assessment;
    } catch {
      continue;
    }
  }
  return undefined;
}

export function shouldAutoStartPlan(
  plan:
    | {
        status: string;
        currentTaskId?: string;
        originalRequest?: string;
        tasks: Array<{
          id?: string;
          status: string;
          attempts?: number;
          dispatchId?: string;
          writeDispatchId?: string;
        }>;
      }
    | undefined,
  mode: string,
  isStreaming: boolean,
  needsApproval: boolean,
  autonomous = false,
): boolean {
  if (!plan || isStreaming) return false;
  if (needsApproval && !autonomous) return false;
  if (autonomous) {
    if (mode !== "agent" && mode !== "plan") return false;
    if (!plan.tasks.length || isPlanOnlyRequest(plan.originalRequest))
      return false;
    if (!["draft", "approved", "in_progress", "partial"].includes(plan.status))
      return false;
    const incomplete = plan.tasks.filter((task) => task.status !== "completed");
    if (!incomplete.length) return false;
    return incomplete.some((task) => (task.attempts ?? 0) < 3);
  }
  const currentTask = plan.currentTaskId
    ? plan.tasks.find((task) => task.id === plan.currentTaskId)
    : undefined;
  if (currentTask?.status === "in_progress") return false;
  if (mode !== "agent" && mode !== "plan") return false;
  if (plan.status !== "draft" && plan.status !== "approved") return false;
  if (!plan.tasks.length) return false;
  // Auto start is only for a fresh plan. Any settled, failed, completed,
  // or dispatched task means reload or Resume owns the next dispatch.
  if (
    plan.tasks.some(
      (task) =>
        task.status !== "pending" ||
        task.dispatchId ||
        task.writeDispatchId ||
        (task.attempts ?? 0) > 0,
    )
  )
    return false;
  return (
    mode === "agent" ||
    plan.status === "approved" ||
    !isPlanOnlyRequest(plan.originalRequest)
  );
}

export function trackAutoStartedPlan(
  keys: Set<string>,
  key: string,
  run: Promise<unknown>,
  ran: () => boolean,
): Promise<void> {
  return run.then(
    () => {
      if (!ran()) keys.delete(key);
    },
    () => {
      keys.delete(key);
    },
  );
}

export function isSynthesisPlanTask(task: {
  title: string;
  description: string;
  dependencies?: string[];
}): boolean {
  return (
    Boolean(task.dependencies?.length) &&
    /\b(synthes\w*|cross[-\s]review|consolidat\w*)\b/i.test(
      task.title + " " + task.description,
    )
  );
}

export function existingPlanBlocksCreatePlan(
  plan:
    | {
        status: string;
        currentTaskId?: string;
        objective?: string;
        originalRequest?: string;
        tasks: Array<{
          id: string;
          title: string;
          description: string;
          status: string;
          attempts?: number;
          dispatchId?: string;
          dependencies?: string[];
        }>;
      }
    | undefined,
  requestedObjective?: string,
  historyRequest?: string,
): boolean {
  if (!plan) return false;
  if (plan.currentTaskId) return true;
  const dispatched = plan.tasks.some(
    (task) =>
      task.dispatchId ||
      (task.attempts ?? 0) > 0 ||
      ["completed", "blocked", "in_progress"].includes(task.status),
  );
  if (!dispatched) return false;
  const norm = (value?: string) =>
    value?.trim().toLowerCase().replace(/\s+/g, " ");
  const existing = [norm(plan.objective), norm(plan.originalRequest)].filter(
    Boolean,
  );
  const sameObjective = [norm(requestedObjective), norm(historyRequest)].some(
    (value) => value && existing.includes(value),
  );
  if (sameObjective) return true;
  const freshDifferent = Boolean(
    historyRequest &&
    plan.originalRequest &&
    norm(historyRequest) !== norm(plan.originalRequest) &&
    norm(requestedObjective) === norm(historyRequest),
  );
  if (freshDifferent) return false;
  const synthesisPending = plan.tasks.some(
    (task) =>
      isSynthesisPlanTask(task) &&
      ["pending", "in_progress"].includes(task.status) &&
      (task.dependencies ?? []).some(
        (id) => plan.tasks.find((c) => c.id === id)?.status === "completed",
      ) &&
      (task.dependencies ?? []).every((id) =>
        ["completed", "blocked"].includes(
          plan.tasks.find((c) => c.id === id)?.status ?? "",
        ),
      ),
  );
  return (
    synthesisPending || plan.status === "completed" || plan.status === "partial"
  );
}

export function freshPromptReplacesPlan(
  plan:
    | {
        status: string;
        currentTaskId?: string;
        tasks: Array<{
          status: string;
          attempts?: number;
          dispatchId?: string;
        }>;
      }
    | undefined,
): boolean {
  if (!plan || plan.status === "completed") return true;
  if (plan.currentTaskId) return false;
  if (plan.tasks.some((task) => task.status === "in_progress")) return false;
  if (plan.tasks.some((task) => task.status === "blocked")) return true;
  return (
    plan.status !== "draft" &&
    plan.tasks.some((task) => task.dispatchId || (task.attempts ?? 0) > 0)
  );
}

export function shouldAutoExecutePlanRequest(
  text: string | undefined,
): boolean {
  if (!text) return false;
  return (
    /\b(execute|run|implement)\s+(it|the plan|this plan)\b/i.test(text) ||
    /\bplan\s+first\b[\s\S]*\bexecute\b/i.test(text) ||
    /\bcreate\s+(a\s+)?plan\b[\s\S]*\bexecute\b/i.test(text)
  );
}

function enumeratedSlices(promptText: string): string[] {
  const head = promptText.split(
    /\b(?:separately|independently|in parallel|consolidate|cross[-\s]check|cross[-\s]review|synthesize)\b/i,
  )[0];
  const clause =
    head
      .split(/[.;\n]/)
      .map((part) => part.trim())
      .filter(Boolean)
      .at(-1) ?? "";
  const seen = new Set<string>();
  const items = clause
    .split(/\s*\/\s*|,\s*(?:and\s+)?|\s+and\s+/i)
    .map((item) =>
      item
        .trim()
        .replace(
          /^(?:please\s+)?(?:review|check|investigate|audit|inspect|compare|analy[sz]e|verify|fix|update|implement|refactor)\s+(?:the\s+|this\s+|a\s+)?/i,
          "",
        )
        .replace(/^(?:the|this|a|an)\s+/i, "")
        .replace(/[:.]+$/, "")
        .trim(),
    )
    .filter((item) => {
      const key = item.toLowerCase();
      if (!item || item.split(/\s+/).length > 4 || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 4);
  return items.length >= 3 ? items : [];
}

function deterministicSlices(
  promptText: string,
  strict: boolean,
): { slices: string[]; explicitPlanRequest: boolean } | undefined {
  const text = promptText.toLowerCase();
  const explicitPlanRequest =
    /\b(create|make|write|draft|prepare)\s+(a\s+)?plan\b/.test(text) ||
    /\bplan\s+first\b/.test(text) ||
    /\bexecute\s+(the\s+)?plan\b/.test(text);
  const areas = [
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
  ].filter((area) =>
    new RegExp(
      `\\b${area === "tests" ? "tests?" : area === "docs" ? "docs|documentation" : area}\\b`,
    ).test(text),
  );
  const separate = /\b(separately|independently|in parallel)\b/.test(text);
  const consolidation =
    /\b(consolidate|consolidated|cross[-\s]check|cross[-\s]review|synthesize|synthesis|prioritized report)\b/.test(
      text,
    );
  const strongSplit = separate || consolidation;
  const work =
    /\b(review|audit|investigate|check|verify|fix|implement|update|refactor|add|remove|migrate|build|compare|analy[sz]e|inspect)\b/.test(
      text,
    );
  const enumerated = enumeratedSlices(promptText);
  const enumeratedSlicesDetected =
    enumerated.length >= 3 && separate && consolidation;
  if (strict) {
    if (areas.length >= 2 && strongSplit) {
      return { slices: areas.slice(0, 4), explicitPlanRequest };
    }
    if (areas.length >= 3 && work) {
      return { slices: areas.slice(0, 4), explicitPlanRequest };
    }
    if (enumeratedSlicesDetected) {
      return { slices: enumerated, explicitPlanRequest };
    }
    if (explicitPlanRequest) {
      return {
        slices: areas.length >= 2 ? areas.slice(0, 4) : enumerated,
        explicitPlanRequest,
      };
    }
    return undefined;
  }
  const splitSignal =
    strongSplit || /\b(review|audit|investigate)\b/.test(text);
  if (
    explicitPlanRequest ||
    areas.length >= 3 ||
    (areas.length >= 2 && splitSignal)
  ) {
    return { slices: areas.slice(0, 4), explicitPlanRequest };
  }
  if (enumeratedSlicesDetected) {
    return { slices: enumerated, explicitPlanRequest };
  }
  return undefined;
}

export function fallbackComplexityAssessment(
  promptText: string,
): ComplexityAssessment | undefined {
  const detected = deterministicSlices(promptText, false);
  if (!detected) return undefined;
  const independentSubtasks = Math.min(12, detected.slices.length);
  return {
    schemaVersion: 1,
    band: "complex",
    estimatedSteps: Math.max(4, independentSubtasks + 2),
    independentSubtasks,
    dependencyDepth: 2,
    ambiguity: "medium",
    risk: "medium",
    contextPressure: "medium",
    needsInvestigation: true,
    splitRecommended: independentSubtasks >= 2,
    planRecommended: true,
    explicitPlanRequest: detected.explicitPlanRequest,
    confidence: 0.55,
    rationale:
      "Complexity model output was invalid, so deterministic fallback detected a multi-area request that should be planned and split before execution.",
    subtaskOutline: detected.slices.map(
      (slice) => `Review ${slice} with file evidence`,
    ),
  };
}

export function applyDeterministicComplexityOverride(
  assessment: ComplexityAssessment,
  promptText: string,
): ComplexityAssessment {
  if (planOffered(assessment)) return assessment;
  const detected = deterministicSlices(promptText, true);
  if (!detected) return assessment;
  const independentSubtasks = Math.min(12, detected.slices.length);
  return {
    ...assessment,
    band: "complex",
    estimatedSteps: Math.max(
      assessment.estimatedSteps,
      independentSubtasks + 2,
    ),
    independentSubtasks,
    dependencyDepth: Math.max(2, assessment.dependencyDepth),
    needsInvestigation: true,
    splitRecommended: independentSubtasks >= 2,
    planRecommended: true,
    explicitPlanRequest:
      detected.explicitPlanRequest || assessment.explicitPlanRequest,
    confidence: Math.max(0.9, assessment.confidence),
    rationale:
      detected.slices.length >= 2
        ? `Deterministic detection found independent slices (${detected.slices.join(", ")}), so the collective plan overrides the ${assessment.band} model assessment.`
        : "The user explicitly requested a plan, so the collective plan overrides the model assessment.",
    subtaskOutline: detected.slices.map(
      (slice) => `Review ${slice} with file evidence`,
    ),
  };
}

/** Deterministic policy. Model output is evidence, not authority. */
export function planOffered(a: ComplexityAssessment): boolean {
  if (a.explicitPlanRequest) return true;
  if (a.band === "trivial" || a.band === "single_step") {
    return a.dependencyDepth >= 3 || a.independentSubtasks >= 3;
  }
  if (a.planRecommended && a.confidence >= 0.6) return true;
  if (a.band === "complex") return true;
  if (a.dependencyDepth >= 3 || a.independentSubtasks >= 3) return true;
  if (a.risk === "high" && a.ambiguity === "high") return true;
  if (a.confidence < 0.45) return true;
  return false;
}

/**
 * Explain deterministic Agent routing using the exact assessment fields
 * consumed by planOffered. Model-provided rationale is not trusted as the
 * sole explanation for a policy decision.
 */
export function explainAgentRoute(a: ComplexityAssessment): string {
  const shape = `Assessment: ${a.band}, dependency depth ${a.dependencyDepth}, ${a.independentSubtasks} independent subtask(s), confidence ${a.confidence.toFixed(2)}.`;
  if (
    (a.band === "trivial" || a.band === "single_step") &&
    a.dependencyDepth < 3 &&
    a.independentSubtasks < 3
  ) {
    return `Continuing in Agent: the request was assessed as ${a.band} and does not meet the Plan threshold for dependency depth or independent subtasks. ${shape}`;
  }
  return `Continuing in Agent: the request did not meet the deterministic Plan-routing policy. ${shape}`;
}

export function autoPlanOutline(
  assessment: ComplexityAssessment,
  promptText: string,
): string[] {
  const clean = (items: string[]) =>
    [...new Set(items.map((item) => item.trim()).filter(Boolean))].slice(0, 4);
  const outline = clean(assessment.subtaskOutline);
  if (outline.length >= 2) return outline;
  const fallback = clean(
    fallbackComplexityAssessment(promptText)?.subtaskOutline ?? [],
  );
  if (fallback.length >= 2) return fallback;
  return [
    "Gather evidence for the first independent part of the request",
    "Gather evidence for the remaining parts, risks, and verification",
  ];
}

export function isPlanOnlyRequest(text: string | undefined): boolean {
  if (!text) return false;
  return /\b(plan only|only (create|make|write) (a )?plan|do not execute|don't execute|without executing|for review only|review (the )?plan first|wait for (my )?approval)\b/i.test(
    text,
  );
}

export function hasDoNotEditInstruction(text: string | undefined): boolean {
  if (!text) return false;
  return (
    /\b(do not|don.t|never|no)\s+(edit|modify|change|write)\b/i.test(text) ||
    /\bread[- ]only\b/i.test(text)
  );
}

/**
 * Synthesis is coordinator work over completed dependency results, not a
 * research worker task: a worker must produce its own file evidence, so a
 * synthesis routed there fails validation with no tools or files read.
 * The coordinator always runs as agent; a do-not-edit request is carried
 * as a read-only instruction in its task packet instead.
 */
export function autoPlanSynthesisExecution(_promptText: string): "agent" {
  return "agent";
}

export interface DeterministicPlanTaskInput {
  title: string;
  description: string;
  execution: "research" | "agent";
  dependencies?: number[];
  acceptance_criteria: string[];
}

export function deterministicReadOnlyPlanTasks(
  promptText: string | undefined,
): DeterministicPlanTaskInput[] | undefined {
  if (!promptText || !hasDoNotEditInstruction(promptText)) return undefined;
  const assessment = fallbackComplexityAssessment(promptText);
  if (!assessment) return undefined;
  const outline = autoPlanOutline(assessment, promptText);
  if (outline.length < 2) return undefined;
  return [
    ...outline.map((title) => ({
      title,
      description: `${title}. Investigate only this slice in parallel with the other workers. Cite exact evidence, severity, and a prioritized recommendation. Do not edit files. If a tool fails, do not retry it unchanged and do not stop the whole task: use a narrower read, list the workspace root instead of an invented path, or record this slice as an explicit blocker with the evidence already gathered.`,
      execution: "research" as const,
      acceptance_criteria: [
        "Exact evidence cited or explicit blocker recorded",
      ],
    })),
    {
      title: "Cross-review, challenge, and synthesize findings",
      description:
        "Cross-review all worker findings: challenge weak claims, surface disagreements and gaps, credit each agent contribution, then synthesize a prioritized final report from the completed dependency results. Do not edit files and do not delegate this synthesis to a research worker. If a tool fails, recover with a narrower call or an explicit blocker, do not retry it unchanged. Do not invent evidence.",
      execution: "agent" as const,
      dependencies: outline.map((_, index) => index + 1),
      acceptance_criteria: ["Prioritized report with file evidence"],
    },
  ];
}

export function hasEditOrDeployPlanTask(
  tasks: Array<{ title: string; execution?: string; status?: string }>,
): boolean {
  return tasks.some(
    (task) =>
      task.status !== "completed" &&
      (task.execution === "write" ||
        /^\s*(address|fix|implement|edit|modify|deploy|release|publish|merge|proceed[^.]*(deploy|deployment|release))/i.test(
          task.title,
        )),
  );
}

export function assessmentPrompt(promptText: string): string {
  return [
    "Assess this user request before any tool runs. Reply with one JSON object only, no markdown.",
    "Judge semantic structure, not length or punctuation. One operation with constraints and verification is single_step.",
    "Dependent phases across investigation, design, implementation and tests are multi_step or complex.",
    "Schema: {schemaVersion:1,band:trivial|single_step|multi_step|complex,estimatedSteps:1-50,independentSubtasks:0-12,dependencyDepth:0-6,ambiguity:low|medium|high,risk:low|medium|high,contextPressure:low|medium|high,needsInvestigation:boolean,splitRecommended:boolean,planRecommended:boolean,explicitPlanRequest:boolean,confidence:0-1,rationale:string max 280 chars,subtaskOutline:string[] max 8}",
    'All keys are required. Numbers and booleans must not be strings. Example shape only: {"schemaVersion":1,"band":"single_step","estimatedSteps":2,"independentSubtasks":0,"dependencyDepth":1,"ambiguity":"low","risk":"low","contextPressure":"low","needsInvestigation":false,"splitRecommended":false,"planRecommended":false,"explicitPlanRequest":false,"confidence":0.9,"rationale":"short reason","subtaskOutline":[]}',
    "Request:",
    promptText.slice(0, 8000),
  ].join("\n");
}

/** Exactly-once decision resolver keyed by turnId. */
export class PlanDecisionGate {
  private pending = new Map<string, (decision: "plan" | "agent") => void>();
  private settled = new Set<string>();
  wait(
    turnId: string,
    timeoutMs: number,
    timeoutDecision: "plan" | "agent" = "plan",
  ): Promise<"plan" | "agent"> {
    if (this.settled.has(turnId)) return Promise.resolve(timeoutDecision);
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => this.resolve(turnId, timeoutDecision),
        timeoutMs,
      );
      this.pending.set(turnId, (decision) => {
        clearTimeout(timer);
        resolve(decision);
      });
    });
  }
  resolve(turnId: string, decision: "plan" | "agent"): boolean {
    if (this.settled.has(turnId)) return false;
    this.settled.add(turnId);
    const waiter = this.pending.get(turnId);
    this.pending.delete(turnId);
    waiter?.(decision);
    return true;
  }
}
export const planDecisionGate = new PlanDecisionGate();

export const AUTO_START_CLAIM_KEY = "akho.autoStartedPlans";

export function claimAutoStartPlan(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined,
  key: string,
): boolean {
  if (!storage) return true;
  try {
    const claimed = JSON.parse(storage.getItem(AUTO_START_CLAIM_KEY) ?? "[]");
    const list = Array.isArray(claimed)
      ? claimed.filter((v) => typeof v === "string")
      : [];
    if (list.includes(key)) return false;
    storage.setItem(
      AUTO_START_CLAIM_KEY,
      JSON.stringify([...list.slice(-49), key]),
    );
    return true;
  } catch {
    return true;
  }
}
