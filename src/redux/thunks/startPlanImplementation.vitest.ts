import { describe, expect, it } from "vitest";
import {
  backendPlanRecordStatus,
  mapBackendPlanExecutionRecords,
} from "./startPlanImplementation";

describe("backend plan execution consumption gap-H", () => {
  it("backend record status wins, unknown never completed", () => {
    const snapshot = {
      found: true,
      records: [
        { id: "a", status: "unknown" },
        { id: "b", status: "verifying" },
      ],
    };
    expect(backendPlanRecordStatus(snapshot, "a")).toBe("unknown");
    expect(backendPlanRecordStatus(snapshot, "b")).toBe("verifying");
    expect(backendPlanRecordStatus(snapshot, "missing")).toBeUndefined();
    expect(
      backendPlanRecordStatus({ found: false, records: snapshot.records }, "a"),
    ).toBeUndefined();
    expect(backendPlanRecordStatus(undefined, "a")).toBeUndefined();
  });
});

describe("backend-owned research plan recovery", () => {
  const task = { id: "research-a" } as never;
  const completedResult = {
    status: "completed",
    summary: "Verified findings",
    findings: [],
    filesRead: ["src/a.ts"],
    blockers: [],
  };
  it("uses only a settled backend record with a completed typed result", () => {
    const recovered = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [
        {
          id: "research-a",
          status: "completed",
          result: completedResult as never,
        },
      ],
    });
    expect(recovered?.get("research-a")?.status).toBe("completed");
    expect(recovered?.get("research-a")?.researchResult).toEqual(
      completedResult,
    );
  });
  it("keeps missing, ambiguous, blocked, and untyped records blocked", () => {
    const missing = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [],
    });
    expect(missing?.get("research-a")?.status).toBe("blocked");
    const ambiguous = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [
        {
          id: "research-a",
          status: "completed",
          result: completedResult as never,
        },
        {
          id: "research-a",
          status: "completed",
          result: completedResult as never,
        },
      ],
    });
    expect(ambiguous?.get("research-a")?.status).toBe("blocked");
    const blocked = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [
        {
          id: "research-a",
          status: "blocked",
          result: {
            ...completedResult,
            status: "blocked",
            blockers: ["missing evidence"],
          } as never,
        },
      ],
    });
    expect(blocked?.get("research-a")?.status).toBe("blocked");
    const untyped = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [{ id: "research-a", status: "completed" }],
    });
    expect(untyped?.get("research-a")?.status).toBe("blocked");
  });
  it("does not treat an unsettled or absent backend run as recoverable completion", () => {
    expect(
      mapBackendPlanExecutionRecords([task], {
        found: true,
        settled: false,
        records: [],
      }),
    ).toBeUndefined();
    expect(
      mapBackendPlanExecutionRecords([task], { found: false }),
    ).toBeUndefined();
  });
});
describe("PR36 review fixes", () => {
  const plan = {
    id: "plan-1",
    objective: "Review the frontend",
    tasks: [],
  } as never;
  const researchTask = {
    id: "research-a",
    title: "Research A",
    description: "Inspect A with evidence",
    files: ["src/a.ts"],
    status: "pending",
    execution: "research",
    acceptanceCriteria: ["Exact file evidence"],
    attempts: 0,
  } as never;

  it("single-task dispatch with a persisted runId uses the plan shape backend honors", async () => {
    const { buildResearchDispatchArguments } =
      await import("./startPlanImplementation");
    const args = buildResearchDispatchArguments(
      plan,
      [researchTask],
      undefined,
      {
        runId: "plan-research-plan-1-abc-research-a-1",
      },
    ) as Record<string, unknown>;
    expect(args.runId).toBe("plan-research-plan-1-abc-research-a-1");
    expect(args.tasks).toBeUndefined();
    expect((args.plan as { subtasks: unknown[] }).subtasks).toHaveLength(1);
  });

  it("research run id is scoped to plan and task content", async () => {
    const { planResearchRunId } =
      (await import("./startPlanImplementation")) as never as {
        planResearchRunId: (
          plan: never,
          tasks: never[],
          attempt: number,
        ) => string;
      };
    const first = planResearchRunId(plan, [researchTask], 1);
    expect(planResearchRunId(plan, [researchTask], 1)).toBe(first);
    expect(
      planResearchRunId(
        { ...(plan as object), objective: "Different objective" } as never,
        [researchTask],
        1,
      ),
    ).not.toBe(first);
    expect(
      planResearchRunId(
        plan,
        [
          {
            ...(researchTask as object),
            description: "Inspect B instead",
          } as never,
        ],
        1,
      ),
    ).not.toBe(first);
    expect(planResearchRunId(plan, [researchTask], 2)).not.toBe(first);
  });

  it("restored completed record needs evidence and malformed results never throw", () => {
    const task = {
      id: "research-a",
      title: "Research A",
      description: "Inspect A with evidence",
    } as never;
    const withEvidence = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [
        {
          id: "research-a",
          objective: "Research A: Inspect A with evidence",
          status: "completed",
          result: {
            status: "completed",
            summary: "Verified",
            findings: [
              {
                claim: "A",
                evidence: [{ path: "src/a.ts", observation: "seen" }],
              },
            ],
            filesRead: ["src/a.ts"],
            blockers: [],
          } as never,
        },
      ],
    });
    expect(withEvidence?.get("research-a")?.status).toBe("completed");
    const summaryOnly = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [
        {
          id: "research-a",
          status: "completed",
          result: {
            status: "completed",
            summary: "Trust me",
            findings: [],
            filesRead: [],
            blockers: [],
          } as never,
        },
      ],
    });
    expect(summaryOnly?.get("research-a")?.status).toBe("blocked");
    const malformed = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [
        {
          id: "research-a",
          status: "completed",
          result: { status: "completed", blockers: "nope" } as never,
        },
      ],
    });
    expect(malformed?.get("research-a")?.status).toBe("blocked");
    const crossPlan = mapBackendPlanExecutionRecords([task], {
      found: true,
      settled: true,
      records: [
        {
          id: "research-a",
          objective: "Other task: Different work",
          status: "completed",
          result: {
            status: "completed",
            summary: "Verified",
            findings: [],
            filesRead: ["src/a.ts"],
            blockers: [],
          } as never,
        },
      ],
    });
    expect(crossPlan?.get("research-a")?.status).toBe("blocked");
  });

  it("inspect distinguishes found, not-found, unsupported and error", async () => {
    const { inspectBackendPlanExecution } =
      (await import("./startPlanImplementation")) as never as {
        inspectBackendPlanExecution: (
          messenger: never,
          runId: string,
        ) => Promise<{ kind: string }>;
      };
    const messenger = (response: unknown) =>
      ({ request: async () => response }) as never;
    await expect(
      inspectBackendPlanExecution(
        messenger({
          status: "success",
          content: { found: true, settled: true, records: [] },
        }),
        "r",
      ),
    ).resolves.toMatchObject({ kind: "found" });
    await expect(
      inspectBackendPlanExecution(
        messenger({ status: "success", content: { found: false } }),
        "r",
      ),
    ).resolves.toMatchObject({ kind: "not-found" });
    await expect(
      inspectBackendPlanExecution(
        messenger({
          status: "error",
          error: "Unknown message type subagents/planExecution",
        }),
        "r",
      ),
    ).resolves.toMatchObject({ kind: "unsupported" });
    await expect(
      inspectBackendPlanExecution(
        messenger({ status: "error", error: "journal unreadable" }),
        "r",
      ),
    ).resolves.toMatchObject({ kind: "error" });
    await expect(
      inspectBackendPlanExecution(
        messenger({ status: "success", content: { found: "yes" } }),
        "r",
      ),
    ).resolves.toMatchObject({ kind: "error" });
  });

  it("duplicate backend records are blocked, not first-wins", () => {
    expect(
      backendPlanRecordStatus(
        {
          found: true,
          records: [
            { id: "a", status: "completed" },
            { id: "a", status: "failed" },
          ],
        },
        "a",
      ),
    ).toBe("blocked");
  });
});
