import { describe, expect, it, vi } from "vitest";
import {
  ComplexityAssessment,
  parseComplexityAssessment,
  PlanDecisionGate,
  planOffered,
  explainAgentRoute,
  fallbackComplexityAssessment,
  shouldAutoExecutePlanRequest,
  claimAutoStartPlan,
  shouldAutoStartPlan,
  trackAutoStartedPlan,
  freshPromptReplacesPlan,
  isPlanOnlyRequest,
  autoPlanOutline,
  autoPlanSynthesisExecution,
  hasDoNotEditInstruction,
  applyDeterministicComplexityOverride,
} from "./planAssessment";

const base: ComplexityAssessment = {
  schemaVersion: 1,
  band: "single_step",
  estimatedSteps: 2,
  independentSubtasks: 0,
  dependencyDepth: 1,
  ambiguity: "low",
  risk: "low",
  contextPressure: "low",
  needsInvestigation: false,
  splitRecommended: false,
  planRecommended: false,
  explicitPlanRequest: false,
  confidence: 0.9,
  rationale: "One operation plus verification.",
  subtaskOutline: [],
};

// Labeled eval cases: model assessment in, policy decision out.
const cases: [string, Partial<ComplexityAssessment>, boolean][] = [
  ["FFmpeg single vertical edit with caption and verify", {}, false],
  ["typo fix", { band: "trivial", estimatedSteps: 1 }, false],
  ["explain this function", { band: "trivial", estimatedSteps: 1 }, false],
  ["long single-operation prompt", { estimatedSteps: 3 }, false],
  [
    "short complex refactor",
    {
      band: "complex",
      estimatedSteps: 6,
      dependencyDepth: 3,
      splitRecommended: true,
      planRecommended: true,
    },
    true,
  ],
  [
    "schema migration plus API plus UI plus tests",
    {
      band: "multi_step",
      estimatedSteps: 5,
      dependencyDepth: 3,
      planRecommended: true,
    },
    true,
  ],
  [
    "ambiguous high risk change",
    {
      band: "multi_step",
      ambiguity: "high",
      risk: "high",
      planRecommended: false,
    },
    true,
  ],
  ["explicit plan request", { explicitPlanRequest: true }, true],
  [
    "low confidence multi step",
    { band: "multi_step", confidence: 0.3, planRecommended: false },
    true,
  ],
  [
    "confident multi step no plan",
    {
      band: "multi_step",
      estimatedSteps: 3,
      dependencyDepth: 1,
      planRecommended: false,
    },
    false,
  ],
];

describe("plan assessment policy eval", () => {
  it.each(cases)("%s", (_name, patch, expected) => {
    expect(planOffered({ ...base, ...patch })).toBe(expected);
  });
  it("explains why a simple single-step request stays in Agent", () => {
    const explanation = explainAgentRoute({
      ...base,
      band: "single_step",
      estimatedSteps: 2,
      dependencyDepth: 1,
      independentSubtasks: 0,
    });
    expect(explanation).toContain("Continuing in Agent");
    expect(explanation).toContain("single_step");
    expect(explanation).toContain("does not meet the Plan threshold");
    expect(explanation).toContain("dependency depth 1");
    expect(explanation).toContain("0 independent subtask");
  });

  it("parses strict schema and normalizes common model output", () => {
    expect(parseComplexityAssessment(JSON.stringify(base))).toEqual(base);
    expect(
      parseComplexityAssessment(
        "Here is the assessment:\n```json\n" +
          JSON.stringify({
            ...base,
            band: "multi-step",
            estimatedSteps: "5",
            planRecommended: "true",
            confidence: 85,
            rationale: "x".repeat(400),
            extra: 1,
          }) +
          ",\n```",
      ),
    ).toMatchObject({
      band: "multi_step",
      estimatedSteps: 5,
      planRecommended: true,
      confidence: 0.85,
    });
    expect(
      parseComplexityAssessment(
        '<think>{"band":"complex"}</think>{"band":"complex","estimatedSteps":6,"confidence":0.8}',
      ),
    ).toMatchObject({ band: "complex", planRecommended: true });
    expect(parseComplexityAssessment("not json")).toBeUndefined();
    expect(parseComplexityAssessment('{"band":"complex"}')).toBeUndefined();
    expect(parseComplexityAssessment('{"hello":"world"}')).toBeUndefined();
  });
  it("falls back deterministically for explicit multi-area plan requests", () => {
    const assessment = fallbackComplexityAssessment(
      "Review this repo frontend, backend, tests, and docs separately. Consolidate a prioritized report. Create a plan first and execute it.",
    );
    expect(assessment).toMatchObject({
      band: "complex",
      explicitPlanRequest: true,
      planRecommended: true,
      independentSubtasks: 4,
    });
    expect(planOffered(assessment!)).toBe(true);
    expect(fallbackComplexityAssessment("Fix this typo")).toBeUndefined();
  });
  it("deterministic multi-area slices override a valid single_step verdict", () => {
    const overridden = applyDeterministicComplexityOverride(
      base,
      "Review the frontend, backend, tests, and docs separately. Cross-check the findings and consolidate a prioritized report.",
    );
    expect(overridden).toMatchObject({
      band: "complex",
      planRecommended: true,
      splitRecommended: true,
      independentSubtasks: 4,
    });
    expect(planOffered(overridden)).toBe(true);
    expect(overridden.subtaskOutline).toEqual([
      "Review frontend with file evidence",
      "Review backend with file evidence",
      "Review tests with file evidence",
      "Review docs with file evidence",
    ]);
    const slices = applyDeterministicComplexityOverride(
      base,
      "Check auth, billing, and search separately, cross-check them, and consolidate the findings.",
    );
    expect(slices.subtaskOutline).toEqual([
      "Review auth with file evidence",
      "Review billing with file evidence",
      "Review search with file evidence",
    ]);
    expect(planOffered(slices)).toBe(true);
  });
  it("valid single verdict stays single for simple and coupled requests", () => {
    expect(
      applyDeterministicComplexityOverride(
        base,
        "Fix this typo in the frontend docs",
      ),
    ).toBe(base);
    expect(
      applyDeterministicComplexityOverride(
        base,
        "Investigate why the tests fail against the api",
      ),
    ).toBe(base);
    expect(
      applyDeterministicComplexityOverride(
        base,
        "Explain frontend, backend, tests, and docs",
      ),
    ).toBe(base);
  });
  it("explicit plan-only multi-area request overrides a valid single verdict", () => {
    const overridden = applyDeterministicComplexityOverride(
      base,
      "Create a plan only: review frontend, backend, tests, and docs separately, cross-check, and consolidate. Wait for my approval.",
    );
    expect(overridden.explicitPlanRequest).toBe(true);
    expect(planOffered(overridden)).toBe(true);
    expect(isPlanOnlyRequest("Create a plan only, do not execute")).toBe(true);
  });
  it("detects plan-only requests and outlines collective workers", () => {
    expect(isPlanOnlyRequest("Create a plan only, do not execute it")).toBe(
      true,
    );
    expect(isPlanOnlyRequest("Fix it and verify")).toBe(false);
    expect(autoPlanOutline(base, "Fix this typo")).toHaveLength(2);
  });
  it("synthesis coordinator always runs as agent, do-not-edit stays an instruction", () => {
    expect(
      autoPlanSynthesisExecution("Review frontend and backend, do not edit"),
    ).toBe("agent");
    expect(autoPlanSynthesisExecution("Fix the frontend and backend")).toBe(
      "agent",
    );
    expect(hasDoNotEditInstruction("Review, do not edit")).toBe(true);
    expect(hasDoNotEditInstruction("Fix the frontend")).toBe(false);
  });
  it("detects explicit execute-after-plan requests", () => {
    expect(
      shouldAutoExecutePlanRequest("Create a plan first and execute it."),
    ).toBe(true);
    expect(shouldAutoExecutePlanRequest("Create a plan for review")).toBe(
      false,
    );
  });
  it("decision gate is exactly once, timeout defaults to Plan", async () => {
    vi.useFakeTimers();
    const gate = new PlanDecisionGate();
    const waiting = gate.wait("t1", 10_000);
    expect(gate.resolve("t1", "plan")).toBe(true);
    expect(gate.resolve("t1", "agent")).toBe(false);
    await expect(waiting).resolves.toBe("plan");
    const timed = gate.wait("t2", 10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(timed).resolves.toBe("plan");
    vi.useRealTimers();
  });
});

describe("freshPromptReplacesPlan", () => {
  const plan = (
    status: string,
    tasks: Array<Record<string, unknown>>,
    extra = {},
  ) => ({ id: "p1", status, tasks, ...extra }) as any;
  it("replaces completed and settled blocked plans, never executing or draft review plans", () => {
    expect(freshPromptReplacesPlan(undefined)).toBe(true);
    expect(
      freshPromptReplacesPlan(plan("completed", [{ status: "completed" }])),
    ).toBe(true);
    expect(
      freshPromptReplacesPlan(
        plan("approved", [
          { status: "blocked", attempts: 4, dispatchId: "old" },
          { status: "pending" },
        ]),
      ),
    ).toBe(true);
    expect(
      freshPromptReplacesPlan(
        plan("in_progress", [
          { status: "completed", attempts: 1 },
          { status: "pending" },
        ]),
      ),
    ).toBe(true);
    expect(
      freshPromptReplacesPlan(plan("draft", [{ status: "pending" }])),
    ).toBe(false);
    expect(
      freshPromptReplacesPlan(plan("approved", [{ status: "pending" }])),
    ).toBe(false);
    expect(
      freshPromptReplacesPlan(
        plan("in_progress", [
          { status: "blocked", attempts: 4 },
          { status: "in_progress" },
        ]),
      ),
    ).toBe(false);
    expect(
      freshPromptReplacesPlan(
        plan("approved", [{ status: "blocked", attempts: 4 }], {
          currentTaskId: "t1",
        }),
      ),
    ).toBe(false);
  });
});

describe("shouldAutoStartPlan", () => {
  const plan = (status: string, extra = {}) =>
    ({
      id: "p1",
      status,
      tasks: [{ id: "t1", status: "pending" }],
      ...extra,
    }) as any;
  it("auto starts Agent draft and approved plans, not streaming or completed", () => {
    expect(shouldAutoStartPlan(plan("draft"), "agent", false, false)).toBe(
      true,
    );
    expect(shouldAutoStartPlan(plan("approved"), "agent", false, false)).toBe(
      true,
    );
    expect(shouldAutoStartPlan(plan("approved"), "plan", false, false)).toBe(
      true,
    );
    expect(
      shouldAutoStartPlan(
        plan("draft", {
          originalRequest:
            "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit",
        }),
        "plan",
        false,
        false,
      ),
    ).toBe(true);
    expect(
      shouldAutoStartPlan(
        plan("draft", {
          originalRequest: "Create a plan only, do not execute",
        }),
        "plan",
        false,
        false,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        plan("draft", {
          originalRequest: "Create a plan first and execute it",
        }),
        "plan",
        false,
        false,
      ),
    ).toBe(true);
    expect(shouldAutoStartPlan(plan("draft"), "agent", true, false)).toBe(
      false,
    );
    expect(shouldAutoStartPlan(plan("draft"), "agent", false, true)).toBe(
      false,
    );
    expect(shouldAutoStartPlan(plan("completed"), "agent", false, false)).toBe(
      false,
    );
    expect(
      shouldAutoStartPlan(plan("in_progress"), "agent", false, false),
    ).toBe(false);
  });
  it("reconciles stale currentTaskId instead of blocking a fresh plan", () => {
    expect(
      shouldAutoStartPlan(
        plan("approved", { currentTaskId: "missing-task" }),
        "agent",
        false,
        false,
      ),
    ).toBe(true);
    expect(
      shouldAutoStartPlan(
        plan("approved", { currentTaskId: "t1" }),
        "agent",
        false,
        false,
      ),
    ).toBe(true);
    expect(
      shouldAutoStartPlan(
        plan("approved", {
          currentTaskId: "t1",
          tasks: [{ id: "t1", status: "in_progress" }],
        }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        plan("approved", {
          currentTaskId: "t1",
          tasks: [{ id: "t1", status: "pending", attempts: 1 }],
        }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
  });
  it("Autonomous auto-proceeds partial, blocked, approval and stale synthesis, bounded by attempts, plan-only excluded", () => {
    expect(shouldAutoStartPlan(plan("draft"), "plan", false, true, true)).toBe(
      true,
    );
    expect(
      shouldAutoStartPlan(
        plan("partial", {
          tasks: [
            { id: "t1", status: "blocked", attempts: 1, dispatchId: "d1" },
          ],
        }),
        "agent",
        false,
        false,
        true,
      ),
    ).toBe(true);
    expect(
      shouldAutoStartPlan(
        plan("in_progress", {
          tasks: [{ id: "t1", status: "in_progress", attempts: 2 }],
        }),
        "agent",
        false,
        false,
        true,
      ),
    ).toBe(true);
    expect(
      shouldAutoStartPlan(
        plan("partial", {
          tasks: [{ id: "t1", status: "blocked", attempts: 3 }],
        }),
        "agent",
        false,
        false,
        true,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        plan("draft", {
          originalRequest: "Create a plan only, do not execute",
        }),
        "plan",
        false,
        false,
        true,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        plan("partial", {
          tasks: [{ id: "t1", status: "blocked", attempts: 1 }],
        }),
        "agent",
        false,
        false,
        false,
      ),
    ).toBe(false);
  });
  it("releases the auto-start key on rejection and duplicate no-run, keeps it after a real run", async () => {
    const rejected = new Set(["k1"]);
    await trackAutoStartedPlan(
      rejected,
      "k1",
      Promise.reject(new Error("boom")),
      () => true,
    );
    expect(rejected.has("k1")).toBe(false);
    const duplicate = new Set(["k2"]);
    await trackAutoStartedPlan(
      duplicate,
      "k2",
      Promise.resolve(undefined),
      () => false,
    );
    expect(duplicate.has("k2")).toBe(false);
    const ran = new Set(["k3"]);
    await trackAutoStartedPlan(
      ran,
      "k3",
      Promise.resolve(undefined),
      () => true,
    );
    expect(ran.has("k3")).toBe(true);
  });
  it("never auto starts a plan whose tasks were already dispatched, reload included", () => {
    const dispatched = (task: Record<string, unknown>) =>
      plan("approved", { tasks: [{ id: "t1", status: "pending", ...task }] });
    expect(
      shouldAutoStartPlan(
        dispatched({ status: "in_progress", attempts: 2, dispatchId: "d2" }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        dispatched({ status: "blocked", attempts: 3, dispatchId: "d3" }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(dispatched({ attempts: 1 }), "agent", false, false),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        dispatched({ dispatchId: "d1" }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        dispatched({ writeDispatchId: "plan-write-1" }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        plan("approved", {
          tasks: [
            { id: "t1", status: "failed" },
            { id: "t2", status: "pending" },
          ],
        }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
    expect(
      shouldAutoStartPlan(
        plan("approved", {
          tasks: [
            { id: "t1", status: "completed" },
            { id: "t2", status: "pending" },
          ],
        }),
        "agent",
        false,
        false,
      ),
    ).toBe(false);
    expect(shouldAutoStartPlan(plan("approved"), "chat", false, false)).toBe(
      false,
    );
  });
});

describe("claimAutoStartPlan reload guard", () => {
  it("claims once across reload, new plan key allowed", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    expect(claimAutoStartPlan(storage, "s:p:1")).toBe(true);
    expect(claimAutoStartPlan(storage, "s:p:1")).toBe(false);
    expect(claimAutoStartPlan(storage, "s:p:2")).toBe(true);
  });
});
