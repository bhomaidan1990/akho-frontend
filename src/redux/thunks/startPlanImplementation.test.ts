import {
  ChatHistoryItem,
  ModelDescription,
  PlanDocument,
  PlanTask,
  Session,
  Tool,
} from "@akho/contracts";
import { modelSelectionKey } from "@akho/contracts/llm/modelSelection";
import { DECOMPOSITION_CAPS } from "@akho/contracts/subagents/decompositionPlan";
import { BuiltInToolNames } from "@akho/contracts/tools/builtIn";
import { phaseBWriteWorkerRunId } from "@akho/contracts/subagents/writeRunIdentity";
import { renderPlanMarkdown } from "@akho/contracts/plan/planMarkdown";
import { fetchUrlContentTool } from "@akho/contracts/tools/definitions/fetchUrlContent";
import { loadToolsTool } from "@akho/contracts/tools/definitions/loadTools";
import { readSkillTool } from "@akho/contracts/tools/definitions/readSkill";
import { searchSkillsTool } from "@akho/contracts/tools/definitions/searchSkills";
import { delegateWriteTool } from "@akho/contracts/tools/definitions/delegateWrite";
import { delegateResearchTool } from "@akho/contracts/tools/definitions/delegateResearch";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { updateConfig } from "../slices/configSlice";
import { addPermissionRule, setToolPolicy } from "../slices/uiSlice";
import {
  cancelToolCall,
  newSession,
  setPlan,
  updateHistoryItemAtIndex,
} from "../slices/sessionSlice";
import { loadSession } from "./session";
import {
  approveChangedPlan,
  buildResearchDispatchArguments,
  mapPlanResearchWorkerResults,
  researchSchedulingExplanation,
  researchWorkerDispatchFallbackReason,
  researchWorkerSnapshots,
  buildPlanWriteDispatchArguments,
  formatWriteTaskForWorker,
  planWriteDispatchId,
  formatResearchTaskForAgent,
  formatResearchTaskForWorker,
  formatTaskForImplementation,
  formatValidationForImplementation,
  measurePlanTaskContext,
  parsePlanJudgeVerdict,
  planJudgePrompt,
  planTaskResumeAction,
  readyResearchBatch,
  researchRepairAllowed,
  reconcilePlanSynthesisTasks,
  reconcileReadOnlySalvagePlan,
  isStaleSynthesisTask,
  startPlanImplementation,
} from "./startPlanImplementation";
import { findPlanRequest } from "../../util/planRequest";

const REQUEST = "Rename the port setting,\nbut keep the old name working.";
const plan: PlanDocument = {
  id: "plan-1",
  title: "Rename port",
  objective: "Rename port to listenPort",
  summary: "Read both names.",
  tasks: [
    {
      id: "task-1",
      title: "Update the reader",
      description: "Accept both names",
      files: ["src/settings.ts"],
      status: "pending",
    },
  ],
  risks: [],
  testStrategy: [],
  status: "draft",
  createdAt: 1,
  updatedAt: 1,
};

function user(content: string, mode?: "plan"): ChatHistoryItem {
  return {
    message: { role: "user", content },
    contextItems: [],
    editorState: {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: content }] },
      ],
    },
    mode,
  };
}

function assistant(content: string): ChatHistoryItem {
  return {
    message: { role: "assistant", content },
    contextItems: [],
  };
}

function setup(
  implementationModel?: string,
  completeTasks = true,
  workspaceDirectory = "/workspace",
  sessionId = "planning",
) {
  const state = getEmptyRootState();
  state.config.config.selectedModelByRole.chat = {
    title: "Model",
    model: "model",
    provider: "ollama",
    underlyingProviderName: "ollama",
  };
  const cloud: ModelDescription = {
    title: "Cloud",
    model: "cloud",
    provider: "gemini",
    underlyingProviderName: "gemini",
  };
  state.config.config.modelsByRole.chat = [
    state.config.config.selectedModelByRole.chat,
    cloud,
  ];
  state.config.config.ui = { implementationModel };
  state.profiles.profiles = [
    {
      id: "local",
      fullSlug: { ownerSlug: "", packageSlug: "", versionSlug: "" },
      title: "Local",
      iconUrl: "",
      errors: undefined,
      uri: "",
    },
  ];
  state.profiles.selectedProfileId = "local";
  state.session = {
    ...state.session,
    id: sessionId,
    title: "Planning",
    mode: "plan",
    plan,
    history: [
      user(REQUEST, "plan"),
      assistant("PLANNING NOTES"),
      user("LATER ANSWER", "plan"),
      assistant("PLAN SAVED"),
    ] as typeof state.session.history,
  };
  const messenger = new MockIdeMessenger();
  const files = new Map<string, string>();
  messenger.responseHandlers["fileExists"] = async ({ filepath }) =>
    files.has(filepath);
  messenger.responseHandlers["readFile"] = async ({ filepath }) =>
    files.get(filepath) ?? "";
  messenger.responseHandlers["writeManagedPlanFile"] = async ({
    path,
    contents,
  }) => {
    files.set(path, contents);
  };
  const saved = new Map<string, Session>();
  messenger.responseHandlers["history/save"] = async (session) => {
    saved.set(session.sessionId, structuredClone(session));
  };
  messenger.responseHandlers["history/load"] = async ({ id }) => saved.get(id)!;
  state.session.workspaceDirectory = workspaceDirectory;
  const store = createMockStore(state, messenger);
  if (completeTasks) {
    // Simulate the Act model finishing its scoped task via update_plan.
    messenger.llmStreamChat = async function* () {
      const session = (store.getState() as typeof state).session;
      if (
        session.plan &&
        !session.plan.currentTaskId &&
        session.plan.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...session.plan, status: "completed" }));
      }
      if (session.plan?.currentTaskId) {
        store.dispatch(
          setPlan({
            ...session.plan,
            tasks: session.plan.tasks.map((task) =>
              task.id === session.plan!.currentTaskId
                ? { ...task, status: "completed" as const }
                : task,
            ),
          }),
        );
      }
      yield [{ role: "assistant", content: "task done" }] as any;
      return undefined;
    };
  }
  const request = vi.spyOn(messenger, "request");
  const start = () =>
    store.dispatch(startPlanImplementation({ explicitRetry: true })).unwrap();
  const session = () => (store.getState() as typeof state).session;
  const chatModel = () =>
    (store.getState() as typeof state).config.config.selectedModelByRole.chat;
  return {
    chatModel,
    files,
    cloud,
    config: state.config.config,
    messenger,
    request,
    saved,
    session,
    start,
    store,
  };
}

describe("Plan research dispatch", () => {
  const researchPlan: PlanDocument = {
    ...plan,
    originalRequest: REQUEST,
    tasks: [
      {
        ...plan.tasks[0],
        execution: "research",
        acceptanceCriteria: [
          "Identify the caller",
          "Cite file and line evidence",
        ],
      },
      {
        id: "task-2",
        title: "Trace tests",
        description: "Find regression coverage.",
        files: ["src/settings.test.ts"],
        status: "pending",
        execution: "research",
      },
    ],
  };

  it("normalizes GUI Plan evidence wording to exact file evidence in the worker packet", () => {
    const task: PlanTask = {
      ...researchPlan.tasks[0],
      title: "Review frontend with file evidence",
      description: "Cite exact evidence and severity.",
      acceptanceCriteria: ["Exact evidence cited or explicit blocker recorded"],
    };
    const packet = formatResearchTaskForWorker(
      { ...researchPlan, tasks: [task] },
      task,
      0,
    );
    expect(packet).toContain(
      "Return exact file evidence from files actually inspected",
    );
    const repairPacket = formatResearchTaskForWorker(
      { ...researchPlan, tasks: [task] },
      {
        ...task,
        status: "blocked",
        attempts: 1,
        result:
          "Verification failed (completion-claim). Repair attempt 1 of 2 is allowed.",
      },
      0,
    );
    expect(repairPacket).toContain("Automatic repair attempt 2 of 3");
    expect(repairPacket).toContain("Gather exact file evidence");
  });

  it("caps a grouped Plan research dispatch at three, independently of the generic decomposition cap", () => {
    const tasks = Array.from({ length: 6 }, (_, index) => ({
      ...researchPlan.tasks[0],
      id: `task-${index + 1}`,
      title: `Research task ${index + 1}`,
    }));
    const planWithManyResearchTasks = { ...researchPlan, tasks };

    expect(DECOMPOSITION_CAPS.maxTasks).toBe(8);
    expect(
      readyResearchBatch(
        planWithManyResearchTasks,
        0,
        DECOMPOSITION_CAPS.maxTasks,
      ).map((task) => task.id),
    ).toEqual(["task-1", "task-2", "task-3"]);
  });

  it("selects a dependency-aware frontier across completed and unready gaps, stopping at an unfinished non-research barrier", () => {
    const task = (id: string, overrides: Partial<PlanTask> = {}): PlanTask => ({
      id,
      title: id,
      description: id,
      files: [],
      status: "pending",
      execution: "research",
      ...overrides,
    });
    const frontierPlan: PlanDocument = {
      ...researchPlan,
      tasks: [
        task("done", { status: "completed" }),
        task("ready-1"),
        task("waiting", { dependencies: ["ready-1"] }),
        task("ready-2", { dependencies: ["done"] }),
        task("ready-2"),
        task("missing-dep", { dependencies: ["nope"] }),
        task("ready-3", { status: "blocked" }),
        task("barrier", { execution: "write" }),
        task("after-barrier"),
      ],
    };

    expect(
      readyResearchBatch(frontierPlan, 0, 8).map((entry) => entry.id),
    ).toEqual(["ready-1", "ready-2", "ready-3"]);
    expect(
      readyResearchBatch(frontierPlan, 0, 2).map((entry) => entry.id),
    ).toEqual(["ready-1", "ready-2"]);
    expect(readyResearchBatch(frontierPlan, 0, 0)).toEqual([]);
    const afterBarrierDone: PlanDocument = {
      ...frontierPlan,
      tasks: frontierPlan.tasks.map((entry) =>
        entry.id === "barrier" || entry.id === "ready-1"
          ? { ...entry, status: "completed" as const }
          : entry,
      ),
    };
    expect(
      readyResearchBatch(afterBarrierDone, 0, 8).map((entry) => entry.id),
    ).toEqual(["waiting", "ready-2", "ready-3"]);
    expect(
      readyResearchBatch(afterBarrierDone, 7, 8).map((entry) => entry.id),
    ).toEqual(["after-barrier"]);
  });

  it("builds a validated read-only decomposition for multiple independent research tasks", () => {
    const args = buildResearchDispatchArguments(
      researchPlan,
      researchPlan.tasks,
    ) as any;
    expect(args).not.toHaveProperty("waitForCompletion");
    expect(args.plan.schemaVersion).toBe(1);
    expect(args.plan.subtasks).toHaveLength(2);
    expect(args.plan.subtasks.map((task: any) => task.id)).toEqual([
      "task-1",
      "task-2",
    ]);
    expect(args.plan.subtasks[0].context).toContain(REQUEST);
    expect(args.plan.subtasks[0].context).not.toContain(
      "Task: Update the reader",
    );
    expect(args.plan.subtasks[0].context).not.toContain("Acceptance criteria:");
    expect(args.plan.subtasks[0].files).toEqual(["src/settings.ts"]);
    const firstPrompt = formatResearchTaskForWorker(
      researchPlan,
      researchPlan.tasks[0],
      0,
    );
    expect(firstPrompt).toContain(
      "Blockers are only for work that cannot be completed",
    );
    expect(firstPrompt.length).toBeLessThanOrEqual(
      DECOMPOSITION_CAPS.maxTaskContextChars,
    );
    expect(args.plan.subtasks[0].budget.contextTokens).toBeGreaterThanOrEqual(
      Math.ceil(firstPrompt.length / 4) + 600,
    );
    for (const task of args.plan.subtasks) {
      expect(task.kind).toBe("read");
      expect(task.mode).toBe("read-only");
      expect(task.writeCapabilities).toEqual([]);
      expect(task.requiredReadCapabilities).toContain("read_file");
      expect(task.budget.toolCalls).toBe(12);
      expect(task.budget.contextTokens).toBeGreaterThanOrEqual(32768);
    }
  });

  it("exact frontend backend docs review dispatch never constructs tiny budget or inactive capability", () => {
    const exactPlan: PlanDocument = {
      ...researchPlan,
      objective: "Review frontend, backend, and docs separately and synthesize",
      originalRequest:
        "Review frontend, backend, and docs separately, cross-check findings, and synthesize a prioritized report. Do not edit files.",
      tasks: ["frontend", "backend", "docs"].map((area, index) => ({
        id: `task-${index + 1}`,
        title: `Review ${area}`,
        description: `Review ${area} read-only with evidence.`,
        files: [],
        status: "pending" as const,
        execution: "research" as const,
        acceptanceCriteria: [
          "Exact evidence cited or explicit blocker recorded",
        ],
      })),
    };
    const active = [
      "ls",
      "grep_search",
      "read_file",
      "read_file_range",
      "delegate_research",
    ];
    const args = buildResearchDispatchArguments(
      exactPlan,
      exactPlan.tasks,
      active,
    ) as any;
    expect(args.plan.subtasks).toHaveLength(3);
    for (const task of args.plan.subtasks) {
      expect(task.budget.contextTokens).toBeGreaterThanOrEqual(32768);
      expect(task.requiredReadCapabilities).not.toContain("file_glob_search");
      expect(task.requiredReadCapabilities).toEqual([
        "ls",
        "grep_search",
        "read_file",
        "read_file_range",
      ]);
      expect(task.kind).toBe("read");
      expect(task.mode).toBe("read-only");
    }
    const single = buildResearchDispatchArguments(
      exactPlan,
      [exactPlan.tasks[0]],
      active,
    ) as any;
    expect(single.plan).toBeUndefined();
    expect(single.tasks).toHaveLength(1);
    expect(single.tasks[0].prompt).not.toContain("file_glob_search");
  });

  it("prioritizes typed dependency evidence when long historical context reaches the packet budget", () => {
    const dependencyResult = {
      schemaVersion: 1 as const,
      status: "completed" as const,
      summary: "Verified dependency outcome.",
      findings: [
        {
          claim: "Dependency claim.",
          evidence: [
            {
              path: "src/dep.ts",
              line: 19,
              observation: "The dependency path was read and verified.",
              verified: true,
            },
          ],
        },
      ],
      filesRead: ["src/dep.ts"],
      blockers: [],
    };
    const planWithDependency: PlanDocument = {
      ...researchPlan,
      originalRequest: `Original request context. ${"historical details ".repeat(600)}`,
      tasks: [
        {
          ...researchPlan.tasks[0],
          status: "completed",
          result: "Dependency complete.",
          researchResult: dependencyResult,
        },
        {
          ...researchPlan.tasks[1],
          dependencies: [researchPlan.tasks[0].id],
        },
      ],
    };

    const prompt = formatResearchTaskForWorker(
      planWithDependency,
      planWithDependency.tasks[1],
      1,
    );
    expect(prompt).toContain("Dependency task task-1");
    expect(prompt).toContain("Dependency claim.");
    expect(prompt).toContain("src/dep.ts:19");
    expect(prompt).toContain("verified in originating run");
    expect(prompt).toContain("Original user request excerpt");
    expect(prompt).toContain("Bounded packet: inspect at most 6 files");
    expect(prompt).not.toContain("historical details ".repeat(100));
    expect(prompt.length).toBeLessThanOrEqual(
      DECOMPOSITION_CAPS.maxTaskContextChars,
    );
  });

  it("fails visibly instead of clipping required task acceptance criteria", () => {
    const oversizedTask: PlanTask = {
      ...researchPlan.tasks[0],
      acceptanceCriteria: ["Required criterion ".repeat(25)],
    };
    expect(() =>
      buildResearchDispatchArguments(researchPlan, [oversizedTask]),
    ).toThrow(/acceptance criteria/);
  });

  it("dispatches research tasks whose description exceeds the objective cap", () => {
    const longTask: PlanTask = {
      ...researchPlan.tasks[0],
      description: "Trace every worker state to the user. ".repeat(60),
    };
    const args = buildResearchDispatchArguments(researchPlan, [
      longTask,
      researchPlan.tasks[1],
    ]) as any;
    expect(args.plan.subtasks[0].objective.length).toBeLessThanOrEqual(
      DECOMPOSITION_CAPS.objectiveChars,
    );
    expect(args.plan.subtasks[0].context).toContain(
      "Trace every worker state to the user.",
    );
  });

  it("uses the direct Phase A task shape for a single research task", () => {
    const args = buildResearchDispatchArguments(researchPlan, [
      researchPlan.tasks[0],
    ]) as any;
    expect(args).not.toHaveProperty("waitForCompletion");
    expect(args.tasks).toHaveLength(1);
    expect(args.tasks[0].workerId).toBe("task-1");
    expect(args.tasks[0].title).toBe("Update the reader");
    expect(args.tasks[0].prompt.length).toBeLessThanOrEqual(
      DECOMPOSITION_CAPS.maxTaskContextChars,
    );
    expect(args.tasks[0].prompt).toContain("Original user request");
    expect(args.tasks[0].prompt).toContain("Acceptance criteria");
    expect(args.tasks[0].prompt).toContain(
      "writes, and nested delegation are unavailable",
    );
    expect(args.tasks[0].prompt).toContain("nested delegation");
  });

  it("explicit Resume uses plan shape with resume true for one pending, blocked, or stale in-progress research task, never completed", () => {
    for (const status of ["pending", "blocked", "in_progress"] as const) {
      const task: PlanTask = { ...researchPlan.tasks[0], status, attempts: 0 };
      const args = buildResearchDispatchArguments(
        { ...researchPlan, tasks: [task] },
        [task],
        undefined,
        { resume: true, explicitRetry: true },
      ) as any;
      expect(args.resume).toBe(true);
      expect(args.tasks).toBeUndefined();
      expect(args.plan.subtasks).toHaveLength(1);
      expect(args.plan.subtasks[0].id).toBe("task-1");
    }
    const pending: PlanTask = {
      ...researchPlan.tasks[0],
      status: "pending",
      attempts: 0,
    };
    const notExplicit = buildResearchDispatchArguments(
      { ...researchPlan, tasks: [pending] },
      [pending],
      undefined,
      { resume: true },
    ) as any;
    expect(notExplicit.resume).toBeUndefined();
    expect(notExplicit.tasks).toHaveLength(1);
    const completed: PlanTask = {
      ...researchPlan.tasks[0],
      status: "completed",
      attempts: 1,
    };
    const completedArgs = buildResearchDispatchArguments(
      { ...researchPlan, tasks: [completed] },
      [completed],
      undefined,
      { resume: true, explicitRetry: true },
    ) as any;
    expect(completedArgs.resume).toBeUndefined();
  });

  it("explains serial, capacity-limited, parallel, and queued Plan research dispatch", () => {
    const base = {
      workerId: "task-1",
      subtaskId: "task-1",
      title: "Trace routing",
      status: "completed" as const,
      modelTitle: "Selected chat model",
      modelLocation: "Local",
      elapsedMs: 1,
      tokensUsed: 1,
      contextTokens: 1,
      toolsAllowed: ["read_file"],
      toolsCalled: ["read_file"],
      validationFailures: 0,
    };
    const flagSerial = researchSchedulingExplanation({
      ...base,
      scheduling: {
        parallelEnabled: false,
        origin: "local",
        resourceLimit: 3,
        poolKey: "pool-local",
        capacityStatus: "trusted",
        usage: { contextTokens: 1, toolCalls: 1, tokens: 1 },
      },
    } as any);
    expect(flagSerial).toContain(
      "serial because parallel research-plan subtasks are disabled",
    );

    const capacitySerial = researchSchedulingExplanation({
      ...base,
      scheduling: {
        parallelEnabled: true,
        origin: "ssh",
        resourceLimit: 1,
        poolKey: "pool-ssh",
        capacityStatus: "trusted",
        usage: { contextTokens: 1, toolCalls: 1, tokens: 1 },
      },
    } as any);
    expect(capacitySerial).toContain(
      "trusted ssh model-host capacity currently permits only 1",
    );

    const parallel = researchSchedulingExplanation({
      ...base,
      routing: { reason: "Selected by automatic task capability routing" },
      scheduling: {
        parallelEnabled: true,
        origin: "remote",
        resourceLimit: 3,
        poolKey: "pool-remote",
        capacityStatus: "trusted",
        usage: { contextTokens: 1, toolCalls: 1, tokens: 1 },
      },
    } as any);
    expect(parallel).toContain("parallel scheduling enabled");
    expect(parallel).toContain("effective limit of 3");
    expect(parallel).toContain("Model routing: Selected by automatic");

    const queued = researchSchedulingExplanation({
      ...base,
      status: "queued",
      waitingReason: "Waiting for a dependency and an available slot.",
      scheduling: {
        parallelEnabled: true,
        origin: "local",
        resourceLimit: 2,
        poolKey: "pool-local",
        capacityStatus: "trusted",
        usage: { contextTokens: 1, toolCalls: 1, tokens: 1 },
      },
    } as any);
    expect(queued).toContain("Queued: Waiting for a dependency");
  });

  it("explains backend single-agent fallbacks and unsettled asynchronous worker runs", () => {
    const fallback = researchWorkerDispatchFallbackReason({
      output: [
        {
          content: JSON.stringify({
            mode: "single-agent",
            notice: "Decomposition is disabled. No workers started.",
            workersStarted: 0,
          }),
        },
      ],
    } as any);
    expect(fallback).toContain("Research workers were not dispatched");
    expect(fallback).toContain("Decomposition is disabled");

    const unsettled = researchWorkerDispatchFallbackReason({
      output: [{ content: JSON.stringify({ async: true, ref: "run-ref" }) }],
    } as any);
    expect(unsettled).toContain("instead of returning settled results");
  });

  it("parses backend final snapshot shapes without losing fleet identity", () => {
    const worker = {
      workerId: "task-1",
      subtaskId: "task-1",
      title: "task-1",
      status: "completed",
      modelTitle: "Qwen3 Coder",
      modelLocation: "SSH ai-pc",
      elapsedMs: 1,
      tokensUsed: 1,
      contextTokens: 32768,
      toolsAllowed: ["read_file"],
      toolsCalled: ["read_file"],
      validationFailures: 0,
      fleet: {
        agentId: "agent-1",
        machine: "ai-pc",
        origin: "ssh",
        modelId: "qwen3-coder",
        modelIdentityId: "ssh:ai-pc:qwen3-coder",
        modelTitle: "Qwen3 Coder",
        task: "Inspect settings",
        status: "completed",
        context: { allocatedTokens: 32768, requiredContextTokens: 32768 },
      },
      result: {
        schemaVersion: 1,
        status: "completed",
        summary: "Verified",
        findings: [
          {
            claim: "Claim",
            evidence: [
              {
                path: "src/settings.ts",
                line: 42,
                observation: "Verified evidence.",
                verified: true,
              },
            ],
          },
        ],
        filesRead: ["src/settings.ts"],
        blockers: [],
      },
    };
    const snapshot = {
      runId: "run-final",
      createdAt: 1,
      verificationOutcome: "PASS",
      workers: [worker],
    };
    const wrapper = {
      snapshot,
      synthesis: "Settings reader verified.",
      verification: "PASS",
      notice: "Fleet settled.",
      workersStarted: 1,
    };
    const variants = [
      JSON.stringify({
        ...snapshot,
        synthesis: "x",
        verification: "PASS",
        notice: "n",
        workersStarted: 1,
      }),
      JSON.stringify(wrapper),
      `Fleet settled.\n${JSON.stringify(wrapper)}`,
      JSON.stringify({
        contextText: `Fleet settled. ${JSON.stringify(snapshot)}`,
        workersStarted: 1,
      }),
      // Backend before 89017aa: synthesis object, no top-level status.
      JSON.stringify({
        ...snapshot,
        synthesis: {
          status: "completed",
          objective: "Settings",
          totals: {
            contextTokens: 32768,
            toolCalls: 2,
            tokens: 120,
            wallMs: 12,
            repairTurns: 0,
          },
          subtasks: [
            { id: "task-1", status: "completed", attempt: 1, repairTurns: 0 },
          ],
        },
        notice: "Fleet settled.",
        workersStarted: 1,
      }),
      // Backend 89017aa: top-level status, string synthesis, synthesisState.
      JSON.stringify({
        ...snapshot,
        status: "completed",
        synthesis: "Settings reader verified.",
        synthesisState: {
          status: "completed",
          objective: "Settings",
          totals: {
            contextTokens: 32768,
            toolCalls: 2,
            tokens: 120,
            wallMs: 12,
            repairTurns: 0,
          },
          subtasks: [
            { id: "task-1", status: "completed", attempt: 1, repairTurns: 0 },
          ],
        },
        notice: "Fleet settled.",
        workersStarted: 1,
      }),
    ];
    for (const content of variants) {
      const parsed = researchWorkerSnapshots({
        output: [
          { content: "prose before the typed result" },
          { content, modelContent: content.slice(0, 40) },
        ],
      } as any);
      expect(parsed?.runId).toBe("run-final");
      expect(parsed?.workers[0].fleet?.machine).toBe("ai-pc");
      expect((parsed?.workers[0].fleet as any)?.modelIdentityId).toBe(
        "ssh:ai-pc:qwen3-coder",
      );
      expect(parsed?.workers[0].fleet?.context?.allocatedTokens).toBe(32768);
    }
    expect(
      researchWorkerSnapshots({
        output: [{ content: JSON.stringify(wrapper).slice(0, 60) }],
      } as any),
    ).toBeUndefined();
    expect(
      researchWorkerSnapshots({
        output: [{ content: JSON.stringify({ workers: "nope" }) }],
      } as any),
    ).toBeUndefined();
  });

  it("maps out-of-order workers by stable Plan task id and preserves full typed evidence", () => {
    const evidence = {
      path: "src/settings.ts",
      line: 42,
      observation: "The active model is selected here.",
      verified: true,
    };
    const worker = (workerId: string) => ({
      workerId,
      subtaskId: workerId,
      title: workerId,
      status: "completed",
      modelTitle: "Model",
      modelLocation: "Local",
      elapsedMs: 1,
      tokensUsed: 1,
      contextTokens: 1,
      toolsAllowed: ["read_file", "submit_result"],
      toolsCalled: ["read_file", "submit_result"],
      validationFailures: 0,
      result: {
        schemaVersion: 1,
        status: "completed",
        summary: `Evidence for ${workerId}`,
        findings: [{ claim: `Claim for ${workerId}`, evidence: [evidence] }],
        filesRead: ["src/settings.ts"],
        blockers: [],
      },
    });
    const mapped = mapPlanResearchWorkerResults(researchPlan.tasks, {
      runId: "run-1",
      createdAt: 1,
      workers: [worker("task-2"), worker("task-1")],
    } as any);

    expect(mapped.get("task-1")?.status).toBe("completed");
    expect(mapped.get("task-2")?.status).toBe("completed");
    expect(
      mapped.get("task-1")?.researchResult?.findings[0].evidence[0],
    ).toEqual(evidence);
  });

  it("blocks missing or duplicate worker identities instead of falling back to array position", () => {
    const worker = (workerId: string) => ({
      workerId,
      status: "completed",
      modelTitle: "Model",
      modelLocation: "Local",
      elapsedMs: 1,
      tokensUsed: 1,
      contextTokens: 1,
      toolsAllowed: [],
      toolsCalled: [],
      validationFailures: 0,
      result: {
        schemaVersion: 1,
        status: "completed",
        summary: "done",
        findings: [
          {
            claim: "Claim",
            evidence: [
              {
                path: "src/settings.ts",
                line: 42,
                observation: "Verified evidence.",
                verified: true,
              },
            ],
          },
        ],
        filesRead: ["src/settings.ts"],
        blockers: [],
      },
    });
    const snapshot = {
      runId: "run-2",
      createdAt: 1,
      workers: [worker("task-2"), worker("task-2")],
    } as any;
    const mapped = mapPlanResearchWorkerResults(researchPlan.tasks, snapshot);
    expect(mapped.get("task-1")?.status).toBe("blocked");
    expect(mapped.get("task-1")?.result).toContain("No worker result");
    expect(mapped.get("task-2")?.status).toBe("blocked");
    expect(mapped.get("task-2")?.result).toContain("duplicate entries");
    const stale = {
      ...worker("task-1"),
      attempt: 1,
      status: "blocked",
      result: {
        ...worker("task-1").result,
        status: "blocked",
        blockers: ["old"],
      },
    };
    const latest = { ...worker("task-1"), attempt: 2 };
    const reconciled = mapPlanResearchWorkerResults(researchPlan.tasks, {
      runId: "run-3",
      createdAt: 1,
      workers: [latest, stale],
    } as any);
    expect(reconciled.get("task-1")?.status).toBe("completed");
  });

  it("auto repairs blocked failed partial and missing worker outcomes without manual Resume", () => {
    for (const reason of [
      "Worker ended with status blocked.",
      "Worker result status was failed.",
      "Worker result status was partial: missing evidence",
      "Worker result status was missing.",
      "capacity unavailable",
    ]) {
      expect(researchRepairAllowed(reason, false, 1)).toBe(true);
    }
    expect(researchRepairAllowed("dispatch denied by policy", false, 1)).toBe(
      false,
    );
    expect(
      researchRepairAllowed("Worker ended with status blocked.", true, 1),
    ).toBe(false);
    expect(
      researchRepairAllowed("Worker ended with status blocked.", false, 3),
    ).toBe(false);
  });

  it("preserves independently verified tasks when another task fails aggregate verification", () => {
    const makeWorker = (workerId: string, verified: boolean) => ({
      workerId,
      subtaskId: workerId,
      title: workerId,
      status: "completed",
      modelTitle: "Model",
      modelLocation: "Local",
      elapsedMs: 1,
      tokensUsed: 1,
      contextTokens: 1,
      toolsAllowed: [],
      toolsCalled: [],
      validationFailures: 0,
      result: {
        schemaVersion: 1,
        status: "completed",
        summary: workerId,
        findings: [
          {
            claim: workerId,
            evidence: [
              {
                path: `src/${workerId}.ts`,
                line: 12,
                observation: "Evidence from the worker run.",
                verified,
              },
            ],
          },
        ],
        filesRead: [`src/${workerId}.ts`],
        blockers: [],
      },
    });
    const partial = mapPlanResearchWorkerResults(researchPlan.tasks, {
      runId: "run-partial",
      createdAt: 1,
      verificationOutcome: "FAIL",
      workers: [makeWorker("task-2", false), makeWorker("task-1", true)],
    } as any);

    expect(partial.get("task-1")?.status).toBe("completed");
    expect(
      partial.get("task-1")?.researchResult?.findings[0].evidence[0].verified,
    ).toBe(true);
    expect(partial.get("task-2")?.status).toBe("blocked");
    expect(partial.get("task-2")?.result).toContain("independently verified");
  });

  it("accepts a truncated result when checks PASS and verified evidence locations remain", () => {
    const worker = (workerId: string, verified: boolean) => ({
      workerId,
      status: "completed",
      title: workerId,
      modelTitle: "Model",
      modelLocation: "Local",
      elapsedMs: 1,
      tokensUsed: 1,
      contextTokens: 1,
      toolsAllowed: [],
      toolsCalled: [],
      validationFailures: 0,
      verificationOutcome: "PASS",
      result: {
        schemaVersion: 1,
        status: "completed",
        summary: "Verified findings, extra detail omitted.",
        truncated: true,
        findings: [
          {
            claim: "Claim",
            evidence: [
              {
                path: "src/settings.ts",
                line: 42,
                observation: "Verified.",
                verified,
              },
            ],
          },
        ],
        filesRead: ["src/settings.ts"],
        blockers: [],
      },
    });
    const mapped = mapPlanResearchWorkerResults([researchPlan.tasks[0]], {
      runId: "run-truncated",
      createdAt: 1,
      verificationOutcome: "PASS",
      workers: [worker("task-1", true)],
    } as any);
    expect(mapped.get("task-1")?.status).toBe("completed");
    expect(mapped.get("task-1")?.result).toContain(
      "omitted by the shared result budget",
    );
    const incomplete = mapPlanResearchWorkerResults([researchPlan.tasks[0]], {
      runId: "run-truncated-incomplete",
      createdAt: 1,
      verificationOutcome: "PASS",
      workers: [worker("task-1", false)],
    } as any);
    expect(incomplete.get("task-1")?.status).toBe("blocked");
  });

  it("does not accept completed claims without verified evidence or after run verification blocks", () => {
    const worker = {
      workerId: "task-1",
      status: "completed",
      modelTitle: "Model",
      modelLocation: "Local",
      elapsedMs: 1,
      tokensUsed: 1,
      contextTokens: 1,
      toolsAllowed: [],
      toolsCalled: [],
      validationFailures: 0,
      result: {
        schemaVersion: 1,
        status: "completed",
        summary: "Model claimed completion.",
        findings: [
          {
            claim: "Unverified claim",
            evidence: [
              {
                path: "src/settings.ts",
                line: 42,
                observation: "Model-reported only.",
                verified: false,
              },
            ],
          },
        ],
        filesRead: [],
        blockers: [],
      },
    };
    const noVerifiedEvidence = mapPlanResearchWorkerResults(
      [researchPlan.tasks[0]],
      { runId: "run-3", createdAt: 1, workers: [worker] } as any,
    );
    expect(noVerifiedEvidence.get("task-1")?.status).toBe("blocked");
    expect(noVerifiedEvidence.get("task-1")?.result).toContain(
      "independently verified",
    );

    const failedVerification = mapPlanResearchWorkerResults(
      [researchPlan.tasks[0]],
      {
        runId: "run-4",
        createdAt: 1,
        verificationOutcome: "NOT RUN",
        workers: [
          {
            ...worker,
            result: {
              ...worker.result,
              findings: [
                {
                  claim: "Verified claim",
                  evidence: [
                    {
                      path: "src/settings.ts",
                      line: 42,
                      observation: "Verified.",
                      verified: true,
                    },
                  ],
                },
              ],
            },
          },
        ],
      } as any,
    );
    expect(failedVerification.get("task-1")?.status).toBe("blocked");
    expect(failedVerification.get("task-1")?.result).toContain(
      "verification is NOT RUN",
    );
  });

  it("gives the single-agent fallback an explicit PLAN update completion contract", () => {
    const packet = formatResearchTaskForAgent(
      researchPlan,
      researchPlan.tasks[0],
      0,
    );
    expect(packet).toContain("read-only worker fleet is unavailable");
    expect(packet).toContain("call update_plan");
    expect(packet).toContain("mark only task_id task-1 completed");
    expect(
      formatResearchTaskForWorker(researchPlan, researchPlan.tasks[0], 0),
    ).not.toContain("call update_plan");
  });
});

describe("startPlanImplementation", () => {
  it("falls back to normal Agent when Delegate Research is disabled by tool policy", async () => {
    const { config, session, start, store } = setup();
    const researchTask: PlanTask = {
      ...plan.tasks[0],
      execution: "research",
    };
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseA: true,
        },
        tools: [delegateResearchTool],
      }),
    );
    store.dispatch(
      setToolPolicy({
        toolName: BuiltInToolNames.DelegateResearch,
        policy: "disabled",
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [researchTask] }));

    await start();

    expect(session().plan?.tasks[0]).toMatchObject({
      status: "completed",
      execution: "agent",
    });
    expect(session().plan?.status).toBe("completed");
  });

  it("blocks a policy-denied research dispatch without continuing the parent model", async () => {
    const { config, files, messenger, request, session, start, store } =
      setup();
    const researchTask: PlanTask = {
      ...plan.tasks[0],
      execution: "research",
    };
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseA: true,
        },
        tools: [delegateResearchTool],
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [researchTask] }));
    messenger.responseHandlers["tools/evaluatePolicy"] = async () =>
      ({ policy: "disabled", displayValue: "research dispatch denied" }) as any;

    await start();

    expect(session().plan?.tasks[0]).toMatchObject({
      status: "blocked",
      result: expect.stringContaining("research dispatch denied"),
    });
    expect(
      request.mock.calls.filter(([type]) => type === "llm/compileChat"),
    ).toHaveLength(1);
    expect(request.mock.calls.some(([type]) => type === "tools/call")).toBe(
      false,
    );
    expect([...files.values()].at(-1)).toContain('"status":"blocked"');
    expect(session().userNotice?.kind).toBe("plan-failure");
  });

  it("blocks research and settles the pending call when policy evaluation throws", async () => {
    const { config, files, messenger, request, session, start, store } = setup(
      undefined,
      false,
    );
    const researchTask: PlanTask = {
      ...plan.tasks[0],
      execution: "research",
    };
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseA: true,
        },
        tools: [delegateResearchTool],
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [researchTask] }));
    messenger.responseHandlers["tools/evaluatePolicy"] = async () => {
      throw new Error("policy transport unavailable");
    };

    await start();

    const dispatchCall = session()
      .history.flatMap((item) => item.toolCallStates ?? [])
      .find(
        (call) =>
          call.toolCall.function.name === BuiltInToolNames.DelegateResearch,
      );
    expect(dispatchCall?.status).toBe("errored");
    expect(session().plan?.tasks[0]).toMatchObject({
      status: "blocked",
      result: expect.stringContaining("policy transport unavailable"),
    });
    expect(
      request.mock.calls.filter(([type]) => type === "llm/compileChat"),
    ).toHaveLength(1);
    expect([...files.values()].at(-1)).toContain('"status":"blocked"');
  });

  it("settles an explicitly denied research approval as blocked in PLAN.md", async () => {
    const { config, files, messenger, request, session, start, store } =
      setup();
    const researchTask: PlanTask = {
      ...plan.tasks[0],
      execution: "research",
    };
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseA: true,
        },
        tools: [delegateResearchTool],
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [researchTask] }));
    messenger.responseHandlers["tools/evaluatePolicy"] = async () =>
      ({ policy: "allowedWithPermission" }) as any;

    const run = start();
    const deadline = Date.now() + 5000;
    let pendingCall: { toolCallId: string } | undefined;
    while (Date.now() < deadline && !pendingCall) {
      const current = session();
      pendingCall = current.history
        .flatMap((item) => item.toolCallStates ?? [])
        .find(
          (call) =>
            call.toolCall.function.name === BuiltInToolNames.DelegateResearch &&
            call.status === "generated" &&
            call.awaitingApproval,
        );
      if (!pendingCall) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }
    expect(pendingCall).toBeDefined();
    store.dispatch(cancelToolCall({ toolCallId: pendingCall!.toolCallId }));
    await run;

    expect(session().plan?.tasks[0]).toMatchObject({
      status: "blocked",
      result: expect.stringContaining("denied or cancelled"),
    });
    expect(
      request.mock.calls.filter(([type]) => type === "llm/compileChat"),
    ).toHaveLength(1);
    expect(request.mock.calls.some(([type]) => type === "tools/call")).toBe(
      false,
    );
    expect([...files.values()].at(-1)).toContain('"status":"blocked"');
    expect(session().userNotice?.kind).toBe("plan-failure");
  });

  function researchWorker(
    workerId: string,
    status: "completed" | "blocked" = "completed",
  ) {
    return {
      workerId,
      subtaskId: workerId,
      title: workerId,
      status,
      modelTitle: "Model",
      modelLocation: "Local",
      elapsedMs: 12,
      tokensUsed: 120,
      contextTokens: 300,
      toolsAllowed: ["read_file", "grep_search", "submit_result"],
      toolsCalled: ["read_file", "submit_result"],
      validationFailures: 0,
      result: {
        schemaVersion: 1,
        status,
        summary: status === "completed" ? `Verified ${workerId}` : "",
        findings:
          status === "completed"
            ? [
                {
                  claim: `Finding for ${workerId}`,
                  evidence: [
                    {
                      path: "src/settings.ts",
                      line: 42,
                      observation:
                        "The worker read and checked this source line.",
                      verified: true,
                    },
                  ],
                },
              ]
            : [],
        filesRead: status === "completed" ? ["src/settings.ts"] : [],
        blockers:
          status === "blocked" ? ["Required source was unavailable."] : [],
      },
    };
  }

  function enableResearchWorkers(config: any, store: any, parallel = true) {
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseA: true,
          enableDecompositionPlanning: true,
          enableParallelReadOnlyWorkers: parallel,
          enableSubagentsPhaseC: true,
        },
        tools: [delegateResearchTool],
      }),
    );
  }

  it("auto repairs an invalid typed snapshot once, reuses the tab, and stops streaming", async () => {
    const { config, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    enableResearchWorkers(config, store);
    store.dispatch(
      setPlan({
        ...plan,
        tasks: [{ ...plan.tasks[0], execution: "research" }],
      }),
    );
    messenger.llmStreamChat = async function* () {
      const current = session();
      if (
        current.plan &&
        !current.plan.currentTaskId &&
        current.plan.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [{ role: "assistant", content: "Plan dispatch turn" }] as any;
      return undefined;
    };
    let dispatches = 0;
    messenger.responseHandlers["tools/call"] = async () => {
      dispatches++;
      const content =
        dispatches === 1
          ? JSON.stringify({ notice: "Model prose without a typed snapshot." })
          : JSON.stringify({
              snapshot: {
                runId: "run-repair",
                createdAt: 1,
                verificationOutcome: "PASS",
                workers: [researchWorker("task-1")],
              },
              synthesis: "Verified.",
              verification: "PASS",
              notice: "Fleet settled.",
              workersStarted: 1,
            });
      return {
        contextItems: [
          { name: "Delegate Research", description: "Final", content },
        ],
      } as any;
    };

    await start();

    expect(dispatches).toBe(2);
    expect(session().plan?.tasks[0].status).toBe("completed");
    expect(session().plan?.status).toBe("completed");
    expect(session().isStreaming).toBe(false);
    const tabs = (store.getState() as any).tabs.tabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].sessionId).toBe(session().id);
  });

  it("fails closed once with a precise reason when a settled snapshot is invalid", async () => {
    const { config, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    enableResearchWorkers(config, store);
    store.dispatch(
      setPlan({
        ...plan,
        tasks: [{ ...plan.tasks[0], execution: "research" }],
      }),
    );
    let dispatches = 0;
    messenger.responseHandlers["tools/call"] = async () => {
      dispatches++;
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Final",
            content: JSON.stringify({ workersStarted: 1, notice: "settled" }),
          },
        ],
      } as any;
    };

    await start();

    expect(dispatches).toBe(1);
    expect(session().plan?.tasks[0].status).toBe("blocked");
    expect(session().plan?.tasks[0].result).toContain(
      "valid typed worker snapshot",
    );
    expect(session().plan?.tasks[0].result).toContain("runId");
    expect(session().plan?.tasks[0].result).toContain("workers");
    expect(session().isStreaming).toBe(false);
    expect(session().userNotice?.kind).toBe("plan-failure");
  });

  it("settles grouped Phase C research through the internal wait option and does not continue the parent model", async () => {
    const { config, files, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    const tasks: PlanTask[] = [
      { ...plan.tasks[0], execution: "research" },
      {
        id: "task-2",
        title: "Trace related tests",
        description: "Find the regression coverage.",
        files: ["src/settings.test.ts"],
        status: "pending",
        execution: "research",
      },
    ];
    enableResearchWorkers(config, store);
    store.dispatch(setPlan({ ...plan, tasks }));

    let modelTurns = 0;
    messenger.llmStreamChat = async function* () {
      modelTurns++;
      const current = session();
      if (
        current.plan &&
        !current.plan.currentTaskId &&
        current.plan.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [{ role: "assistant", content: "Plan dispatch turn" }] as any;
      return undefined;
    };

    const dispatches: any[] = [];
    messenger.responseHandlers["tools/call"] = async (data) => {
      dispatches.push(data);
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Settled Phase C worker snapshot",
            content: JSON.stringify({
              runId: "run-plan-research-1",
              createdAt: 1,
              verificationOutcome: "PASS",
              workers: [researchWorker("task-1"), researchWorker("task-2")],
            }),
          },
        ],
      } as any;
    };

    await start();

    expect(dispatches).toHaveLength(1);
    expect(dispatches[0].internalOptions).toEqual({ waitForCompletion: true });
    const args = JSON.parse(dispatches[0].toolCall.function.arguments);
    expect(args).not.toHaveProperty("waitForCompletion");
    expect(args.plan.subtasks.map((task: any) => task.id)).toEqual([
      "task-1",
      "task-2",
    ]);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(session().plan?.status).toBe("completed");
    expect([...files.values()].at(-1)).toContain("- [x] Update the reader");
    expect([...files.values()].at(-1)).toContain("- [x] Trace related tests");
    // Direct dispatch uses no model turn; only Plan validation runs.
    // There is no parent-model continuation after the worker result.
    expect(modelTurns).toBe(1);
  });

  it("dispatches the ready frontier around an unready research task, then revisits it without duplicates", async () => {
    const { config, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    const research = (id: string, dependencies?: string[]): PlanTask => ({
      id,
      title: `Research ${id}`,
      description: `Research ${id}`,
      files: ["src/settings.ts"],
      status: "pending",
      execution: "research",
      dependencies,
    });
    const tasks = [
      research("task-1"),
      research("task-2", ["task-1"]),
      research("task-3"),
      research("task-4"),
    ];
    enableResearchWorkers(config, store);
    store.dispatch(setPlan({ ...plan, tasks }));
    messenger.llmStreamChat = async function* () {
      const current = session();
      if (
        current.plan &&
        !current.plan.currentTaskId &&
        current.plan.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [{ role: "assistant", content: "Plan dispatch turn" }] as any;
      return undefined;
    };
    const dispatched: string[][] = [];
    messenger.responseHandlers["tools/call"] = async (data) => {
      const args = JSON.parse(data.toolCall.function.arguments);
      const ids: string[] = args.plan
        ? args.plan.subtasks.map((task: any) => task.id)
        : args.tasks.map((task: any) => task.workerId);
      dispatched.push(ids);
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Settled worker snapshot",
            content: JSON.stringify({
              runId: `run-${dispatched.length}`,
              createdAt: 1,
              verificationOutcome: "PASS",
              workers: ids.map((id) => researchWorker(id)),
            }),
          },
        ],
      } as any;
    };

    await start();

    expect(dispatched).toEqual([["task-1", "task-3", "task-4"], ["task-2"]]);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect(session().plan?.status).toBe("completed");
  });

  it("auto repairs partial research failure twice, persists blocked, and never starts dependent or later tasks", async () => {
    const { config, files, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    const tasks: PlanTask[] = [
      { ...plan.tasks[0], execution: "research" },
      {
        id: "task-2",
        title: "Trace unavailable tests",
        description: "Inspect test infrastructure.",
        files: ["test/"],
        status: "pending",
        execution: "research",
      },
      {
        id: "task-3",
        title: "Apply findings",
        description: "Use completed research to change the reader.",
        files: [],
        status: "pending",
        execution: "agent",
        dependencies: ["task-1", "task-2"],
      },
    ];
    enableResearchWorkers(config, store);
    store.dispatch(setPlan({ ...plan, tasks }));

    const dispatches: any[] = [];
    messenger.responseHandlers["tools/call"] = async (data) => {
      dispatches.push(data);
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Partial worker snapshot",
            content: JSON.stringify({
              runId: "run-plan-research-partial",
              createdAt: 1,
              workers: [
                researchWorker("task-1"),
                researchWorker("task-2", "blocked"),
              ],
            }),
          },
        ],
      } as any;
    };

    await start();

    expect(dispatches).toHaveLength(3);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "blocked",
      "pending",
    ]);
    expect(session().plan?.tasks[1].result).toContain(
      "Required source was unavailable",
    );
    expect(session().userNotice?.kind).toBe("plan-failure");
    const markdown = [...files.values()].at(-1) ?? "";
    expect(markdown).toContain("- [x] Update the reader");
    expect(markdown).toContain("- [ ] Trace unavailable tests (blocked)");
    expect(markdown).toContain("- [ ] Apply findings");
  });

  it("accepts exact partial snapshot and continues synthesis from verified evidence plus blocker without Resume or redispatch", async () => {
    const { config, files, messenger, request, session, start, store } = setup(
      undefined,
      false,
    );
    const tasks: PlanTask[] = [
      {
        id: "task-1",
        title: "Review frontend with file evidence",
        description: "Review frontend with file evidence. Do not edit files.",
        files: [],
        status: "pending",
        execution: "research",
      },
      {
        id: "task-2",
        title: "Review backend with file evidence",
        description: "Review backend with file evidence. Do not edit files.",
        files: [],
        status: "pending",
        execution: "research",
      },
      {
        id: "task-3",
        title: "Review docs with file evidence",
        description: "Review docs with file evidence. Do not edit files.",
        files: [],
        status: "pending",
        execution: "research",
      },
      {
        id: "task-4",
        title: "Cross-review, challenge, and synthesize findings",
        description:
          "Synthesize verified findings and disclose blockers. Do not edit files.",
        files: [],
        status: "pending",
        execution: "research",
        dependencies: ["task-1", "task-2", "task-3"],
      },
    ];
    enableResearchWorkers(config, store);
    store.dispatch(
      setPlan({
        ...plan,
        originalRequest:
          "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
        tasks,
      }),
    );
    const packets: string[] = [];
    let synthesisTurns = 0;
    messenger.llmStreamChat = async function* (data: any) {
      packets.push(JSON.stringify(data));
      const current = session();
      if (current.plan?.currentTaskId === "task-4") {
        synthesisTurns += 1;
        store.dispatch(
          setPlan({
            ...current.plan,
            tasks: current.plan.tasks.map((task) =>
              task.id === "task-4"
                ? {
                    ...task,
                    status: "completed" as const,
                    result:
                      "Synthesized verified frontend and backend evidence; docs blocked by VRAM 503.",
                  }
                : task,
            ),
          }),
        );
      }
      yield [{ role: "assistant", content: "Synthesis done." }] as any;
      return undefined;
    };
    let dispatches = 0;
    const dispatchedBatches: string[][] = [];
    const dispatchedArgs: any[] = [];
    messenger.responseHandlers["tools/call"] = async (data: any) => {
      dispatches++;
      const args = JSON.parse(data.toolCall.function.arguments);
      dispatchedArgs.push(args);
      dispatchedBatches.push(
        args.plan
          ? args.plan.subtasks.map((task: any) => task.id)
          : args.tasks.map((task: any) => task.workerId),
      );
      const completed = (id: string, replica: string) => ({
        ...researchWorker(id),
        modelTitle: "LFM2.5 1.2B Instruct Q4_K_M",
        modelLocation: "SSH ai-pc",
        fleet: {
          agentId: id,
          machine: "ai-pc",
          origin: "ssh",
          modelId: `lfm2-5-1-2b-instruct-q4-k-m-ctx32768-p1-cuda0-${replica}`,
          modelTitle: "LFM2.5 1.2B Instruct Q4_K_M",
          task: id,
          status: "completed",
          context: { allocatedTokens: 32768 },
        },
      });
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Typed worker snapshot.",
            content: JSON.stringify({
              runId: "plan-auto-delegation-exact-partial",
              sessionId: "task-session",
              toolCallId: "tool-exact-partial",
              createdAt: 1,
              workers:
                dispatches === 1
                  ? [
                      completed("task-1", "r1"),
                      completed("task-2", "r2"),
                      {
                        workerId: "task-3",
                        subtaskId: "task-3",
                        attempt: 1,
                        runId: "plan-auto-delegation-exact-partial",
                        title: "Review docs with file evidence",
                        status: "failed",
                        modelTitle: "Qwen3-Coder 30B",
                        modelLocation: "SSH ai-pc",
                        elapsedMs: 12,
                        tokensUsed: 0,
                        contextTokens: 0,
                        toolsAllowed: [],
                        toolsCalled: [],
                        validationFailures: 0,
                        error:
                          "Qwen VRAM allocation failed with 503: insufficient usable VRAM",
                        fleet: {
                          agentId: "task-3",
                          machine: "ai-pc",
                          origin: "ssh",
                          modelId: "qwen3-coder-30b-ctx32768",
                          modelTitle: "Qwen3-Coder 30B",
                          task: "Review docs with file evidence",
                          status: "failed",
                          blocker:
                            "Qwen VRAM allocation failed with 503: insufficient usable VRAM",
                          context: { allocatedTokens: 32768 },
                        },
                        result: {
                          schemaVersion: 1,
                          status: "blocked",
                          summary: "Docs worker did not settle.",
                          findings: [],
                          filesRead: [],
                          blockers: [
                            "Qwen VRAM allocation failed with 503: insufficient usable VRAM",
                          ],
                        },
                        mode: "read",
                      },
                    ]
                  : [completed("task-3", "r3")],
              persistence: { durable: true, degraded: false },
              verificationOutcome: dispatches === 1 ? "FAIL" : "PASS",
              repairReplan: {
                schemaVersion: 1,
                repairAttempts: 0,
                replanCount: 0,
                planVersion: 1,
                history: [],
              },
              blockers: [],
              status: dispatches === 1 ? "partial" : "completed",
              synthesis:
                dispatches === 1
                  ? "Partial synthesis: frontend and backend verified, docs blocked by VRAM 503."
                  : "Completed synthesis after Resume retried only docs.",
              synthesisState: {
                status: dispatches === 1 ? "partial" : "completed",
                objective:
                  "Review frontend, backend, docs separately and consolidate",
                totals: {
                  contextTokens: 98304,
                  toolCalls: 6,
                  tokens: 360,
                  wallMs: 36,
                  repairTurns: 0,
                },
                subtasks: [
                  {
                    id: "task-1",
                    status: "completed",
                    attempt: 1,
                    repairTurns: 0,
                  },
                  {
                    id: "task-2",
                    status: "completed",
                    attempt: 1,
                    repairTurns: 0,
                  },
                  {
                    id: "task-3",
                    status: dispatches === 1 ? "blocked" : "completed",
                    attempt: 1,
                    repairTurns: 0,
                    blockers:
                      dispatches === 1
                        ? ["Qwen VRAM allocation failed with 503"]
                        : [],
                  },
                ],
              },
              verification: {
                outcome: dispatches === 1 ? "FAIL" : "PASS",
                checks: [],
              },
              notice:
                dispatches === 1
                  ? "dependency-aware read-only decomposition: partial, 2 of 3 workers completed"
                  : "dependency-aware read-only decomposition: completed, 1 of 1 workers completed",
              workersStarted: dispatches === 1 ? 3 : 1,
            }),
          },
        ],
      } as any;
    };

    await start();

    expect(dispatches).toBe(1);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "blocked",
      "completed",
    ]);
    expect(
      session().plan?.tasks[0].researchResult?.findings[0].evidence[0].verified,
    ).toBe(true);
    expect(session().plan?.tasks[2].result).toContain("VRAM");
    expect(session().plan?.tasks[2].result).toContain("503");
    expect(session().plan?.status).toBe("partial");
    expect(session().isStreaming).toBe(false);
    expect(session().userNotice?.title).toContain("partially completed");
    expect(session().userNotice?.title).not.toContain(
      "stopped at research task 1",
    );
    const joined =
      packets.join("\n") +
      JSON.stringify(session().history) +
      JSON.stringify(request.mock.calls);
    expect(joined).toContain("Verified task-1");
    expect(joined).toContain("Verified task-2");
    expect(joined).toContain("Qwen VRAM allocation failed with 503");
    expect(joined).toContain(
      "Do not edit files and do not delegate this synthesis",
    );
    const packet = formatTaskForImplementation(
      session().plan!,
      session().plan!.tasks[3],
      3,
    );
    expect(packet).toContain("Finding for task-1");
    expect(packet).toContain("Blocked dependency results");
    expect(packet).toContain("Qwen VRAM allocation failed with 503");
    expect(session().plan?.tasks[0].dispatchId).toBe(
      "plan-auto-delegation-exact-partial",
    );
    expect(session().plan?.tasks[2].dispatchId).toBe(
      "plan-auto-delegation-exact-partial",
    );
    const markdown = [...files.values()].at(-1) ?? "";
    expect(markdown).toContain('"status":"partial"');
    expect(markdown).toContain("\nStatus: partial\n");
    expect(markdown).toContain("- [x] Review frontend");
    expect(markdown).toContain("- [ ] Review docs");
    expect(markdown).toContain("- [x] Cross-review");
    // Resume retries only the blocked docs task as research. The
    // completed synthesis was based on blocked docs, so it reruns once
    // as coordinator after docs completes, never as research.
    const synthesisTurnsBeforeResume = synthesisTurns;
    await start();
    expect(dispatches).toBe(2);
    expect(dispatchedBatches).toEqual([
      ["task-1", "task-2", "task-3"],
      ["task-3"],
    ]);
    expect(dispatchedArgs[0]).not.toHaveProperty("resume");
    expect(dispatchedArgs[1].resume).toBe(true);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect(synthesisTurns).toBe(synthesisTurnsBeforeResume + 1);
    expect(
      JSON.stringify(session().history) + JSON.stringify(request.mock.calls),
    ).toContain("Verified task-3");
  });

  it("restored partial notice Resume retries blocked docs and reruns stale synthesis once", async () => {
    const { config, files, messenger, session, store } = setup(
      undefined,
      false,
    );
    const tasks: PlanTask[] = [
      {
        id: "task-1",
        title: "Review frontend with file evidence",
        description: "Review frontend. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified frontend evidence.",
      },
      {
        id: "task-2",
        title: "Review backend with file evidence",
        description: "Review backend. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified backend evidence.",
      },
      {
        id: "task-3",
        title: "Review docs with file evidence",
        description: "Review docs. Do not edit files.",
        files: [],
        status: "blocked",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "No evidence located",
      },
      {
        id: "task-4",
        title: "Cross-review, challenge, and synthesize findings",
        description:
          "Synthesize verified findings and disclose blockers. Do not edit files.",
        files: [],
        status: "completed",
        execution: "agent",
        dependencies: ["task-1", "task-2", "task-3"],
        result:
          "Synthesized verified frontend and backend evidence; docs blocked.",
      },
    ];
    const restoredPlan = {
      ...plan,
      id: "30913c1c",
      title: "Coordinator fleet plan",
      objective:
        "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
      summary: "Collective decomposition.",
      originalRequest:
        "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
      status: "in_progress" as const,
      markdownPath: "/workspace/.continue/plans/30913c1c/PLAN.md",
      tasks,
    };
    files.set(
      restoredPlan.markdownPath,
      renderPlanMarkdown(restoredPlan)
        .replace('"status":"partial"', '"status":"in_progress"')
        .replace("Status: partial", "Status: in_progress"),
    );
    enableResearchWorkers(config, store);
    store.dispatch(
      newSession({
        sessionId: "reloaded-session",
        title: "Coordinator fleet plan",
        workspaceDirectory: "/workspace",
        history: [],
        plan: restoredPlan,
      } as any),
    );
    expect(session().plan?.status).toBe("partial");
    expect(session().userNotice?.title).toContain("3 of 4");
    let synthesisTurns = 0;
    messenger.llmStreamChat = async function* () {
      const current = session();
      if (current.plan?.currentTaskId === "task-4") {
        synthesisTurns += 1;
        store.dispatch(
          setPlan({
            ...current.plan,
            tasks: current.plan.tasks.map((task) =>
              task.id === "task-4"
                ? {
                    ...task,
                    status: "completed" as const,
                    result:
                      "Final synthesis incorporating verified docs evidence.",
                  }
                : task,
            ),
          }),
        );
      } else if (
        current.plan?.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [{ role: "assistant", content: "Synthesis done." }] as any;
      return undefined;
    };
    const batches: string[][] = [];
    const dispatchedArgs: any[] = [];
    messenger.responseHandlers["tools/call"] = async (data: any) => {
      const args = JSON.parse(data.toolCall.function.arguments);
      dispatchedArgs.push(args);
      batches.push(
        args.plan
          ? args.plan.subtasks.map((task: any) => task.id)
          : args.tasks.map((task: any) => task.workerId),
      );
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Typed worker snapshot.",
            content: JSON.stringify({
              runId: "run-resume-docs",
              createdAt: 1,
              status: "completed",
              synthesis: "Docs verified.",
              synthesisState: {
                status: "completed",
                objective: "Review docs",
                totals: {
                  contextTokens: 32768,
                  toolCalls: 1,
                  tokens: 10,
                  wallMs: 1,
                  repairTurns: 0,
                },
                subtasks: [
                  {
                    id: "task-3",
                    status: "completed",
                    attempt: 2,
                    repairTurns: 0,
                  },
                ],
              },
              workers: [researchWorker("task-3")],
              verificationOutcome: "PASS",
              notice: "completed, 1 of 1 workers completed",
              workersStarted: 1,
            }),
          },
        ],
      } as any;
    };
    await store
      .dispatch(startPlanImplementation({ explicitRetry: true }))
      .unwrap();
    expect(batches).toEqual([["task-3"]]);
    expect(dispatchedArgs[0].resume).toBe(true);
    expect(synthesisTurns).toBe(1);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "completed",
      "completed",
    ]);
    expect(session().plan?.tasks[3].result).toContain(
      "incorporating verified docs",
    );
  });

  it("explicit Resume research rejection with completed synthesis terminalizes partial truthfully once", async () => {
    const { config, files, messenger, session, store } = setup(
      undefined,
      false,
    );
    const tasks: PlanTask[] = [
      {
        id: "task-1",
        title: "Review frontend with file evidence",
        description: "Review frontend. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified frontend evidence.",
      },
      {
        id: "task-2",
        title: "Review backend with file evidence",
        description: "Review backend. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified backend evidence.",
      },
      {
        id: "task-3",
        title: "Review docs with file evidence",
        description: "Review docs. Do not edit files.",
        files: [],
        status: "blocked",
        execution: "research",
        attempts: 6,
        dispatchId: "run-old",
        result: "Docs blocked earlier.",
      },
      {
        id: "task-4",
        title: "Cross-review, challenge, and synthesize findings",
        description:
          "Synthesize verified findings and disclose blockers. Do not edit files.",
        files: [],
        status: "completed",
        execution: "agent",
        dependencies: ["task-1", "task-2", "task-3"],
        result: "Synthesized frontend and backend; docs blocked.",
      },
    ];
    enableResearchWorkers(config, store);
    store.dispatch(
      setPlan({
        ...plan,
        id: "30913c1c",
        status: "partial",
        originalRequest:
          "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
        tasks,
      }),
    );
    let dispatches = 0;
    messenger.responseHandlers["tools/call"] = async () => {
      dispatches += 1;
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Rejected",
            content: JSON.stringify({
              workersStarted: 0,
              notice:
                "invalid decomposition: a single subtask cannot be decomposed; no worker result",
              status: "failed",
            }),
          },
        ],
      } as any;
    };
    await store
      .dispatch(startPlanImplementation({ explicitRetry: true }))
      .unwrap();
    expect(dispatches).toBe(1);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
      "blocked",
      "completed",
    ]);
    expect(session().plan?.tasks[2].attempts).toBe(7);
    expect(session().plan?.status).toBe("partial");
    expect(session().userNotice?.title).toContain("partially completed");
    expect(session().userNotice?.title).not.toContain(
      "stopped at research task",
    );
    expect(session().userNotice?.message).not.toContain(
      "Later tasks were not started",
    );
    const markdown = [...files.values()].at(-1) ?? "";
    expect(markdown).toContain('"status":"partial"');
    expect(markdown).toContain("\nStatus: partial\n");
    // A repeated host or auto start for the same settled partial plan
    // must not burn another attempt. A human Resume still can.
    await store
      .dispatch(
        startPlanImplementation({
          explicitRetry: true,
          silentDuplicate: true,
          source: "host",
        }),
      )
      .unwrap();
    await store
      .dispatch(
        startPlanImplementation({
          explicitRetry: true,
          silentDuplicate: true,
          source: "auto",
        }),
      )
      .unwrap();
    expect(dispatches).toBe(1);
    expect(session().plan?.tasks[2].attempts).toBe(7);
    await store
      .dispatch(
        startPlanImplementation({ explicitRetry: true, source: "human" }),
      )
      .unwrap();
    expect(dispatches).toBe(2);
    expect(session().plan?.tasks[2].attempts).toBe(8);
    expect(session().plan?.status).toBe("partial");
  });

  it("Resume retries blocked dependency once, partial snapshot synthesis settles partial and stops streaming", async () => {
    const { config, files, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    const tasks: PlanTask[] = [
      {
        id: "task-1",
        title: "Review frontend with file evidence",
        description: "Review frontend. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified frontend evidence.",
      },
      {
        id: "task-2",
        title: "Review backend with file evidence",
        description: "Review backend. Do not edit files.",
        files: [],
        status: "blocked",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Backend unverified evidence.",
      },
      {
        id: "task-3",
        title: "Review docs with file evidence",
        description: "Review docs. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified docs evidence.",
      },
      {
        id: "task-4",
        title: "Cross-review, challenge, and synthesize findings",
        description:
          "Synthesize verified findings and disclose blockers. Do not edit files.",
        files: [],
        status: "pending",
        execution: "agent",
        dependencies: ["task-1", "task-2", "task-3"],
      },
    ];
    enableResearchWorkers(config, store);
    store.dispatch(
      setPlan({
        ...plan,
        id: "existing-plan",
        status: "in_progress",
        originalRequest:
          "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
        tasks,
      }),
    );
    messenger.llmStreamChat = async function* () {
      yield [
        {
          role: "assistant",
          content:
            "Synthesis from verified frontend and docs; backend blocked.",
        },
      ] as any;
      return undefined;
    };
    let dispatches = 0;
    const batches: string[][] = [];
    messenger.responseHandlers["tools/call"] = async (data: any) => {
      dispatches++;
      const args = JSON.parse(data.toolCall.function.arguments);
      batches.push(
        args.plan
          ? args.plan.subtasks.map((task: any) => task.id)
          : args.tasks.map((task: any) => task.workerId),
      );
      const blocked = {
        ...researchWorker("task-2", "blocked"),
        result: {
          schemaVersion: 1,
          status: "blocked",
          summary: "Backend evidence unverified.",
          findings: [],
          filesRead: [],
          blockers: ["Backend unverified evidence: no verified file evidence"],
        },
      };
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Partial snapshot",
            content: JSON.stringify({
              runId: "run-resume-partial",
              createdAt: 1,
              status: "partial",
              synthesis: "Partial synthesis.",
              synthesisState: {
                status: "partial",
                objective: "Review",
                totals: {
                  contextTokens: 32768,
                  toolCalls: 1,
                  tokens: 10,
                  wallMs: 1,
                  repairTurns: 0,
                },
                subtasks: [
                  {
                    id: "task-2",
                    status: "blocked",
                    attempt: 2,
                    repairTurns: 0,
                    blockers: ["Backend unverified evidence"],
                  },
                ],
              },
              workers: [blocked],
              verificationOutcome: "FAIL",
              notice: "partial, 0 of 1 workers completed",
              workersStarted: 1,
            }),
          },
        ],
      } as any;
    };
    await start();
    expect(dispatches).toBe(1);
    expect(batches).toEqual([["task-2"]]);
    expect(session().plan?.id).toBe("existing-plan");
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "blocked",
      "completed",
      "completed",
    ]);
    expect(session().plan?.tasks[3].result).toContain(
      "Review backend with file evidence",
    );
    expect(session().plan?.tasks[3].result).toContain(
      "Backend unverified evidence",
    );
    expect(session().plan?.status).toBe("partial");
    expect(session().plan?.currentTaskId).toBeUndefined();
    expect(session().isStreaming).toBe(false);
    expect(session().userNotice?.title).toContain("partially completed");
    expect(session().userNotice?.details).toContain(
      "Backend unverified evidence",
    );
    const markdown = [...files.values()].at(-1) ?? "";
    expect(markdown).toContain('"status":"partial"');
    expect(markdown).toContain("- [x] Cross-review");
    expect(markdown).toContain("- [ ] Review backend");
  });

  it("settled blocked backend inspection repairs once with a real delegate dispatch", async () => {
    const { config, messenger, session, store } = setup(undefined, false);
    enableResearchWorkers(config, store, false);
    store.dispatch(
      setPlan({
        ...plan,
        status: "in_progress",
        tasks: [
          {
            ...plan.tasks[0],
            execution: "research",
            status: "blocked",
            attempts: 1,
            dispatchId: "run-old",
            result: "Missing evidence.",
          },
        ],
      }),
    );
    let inspections = 0;
    messenger.responseHandlers["subagents/planExecution"] = async () => {
      inspections += 1;
      return {
        found: true,
        runId: "run-old",
        settled: true,
        records: [
          {
            id: "task-1",
            status: "blocked",
            attempt: 1,
            result: {
              status: "blocked",
              summary: "No verified evidence.",
              findings: [],
              filesRead: [],
              blockers: ["missing evidence"],
            },
          },
        ],
      } as any;
    };
    messenger.llmStreamChat = async function* () {
      const current = session();
      if (
        current.plan &&
        !current.plan.currentTaskId &&
        current.plan.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [{ role: "assistant", content: "validated" }] as any;
      return undefined;
    };
    let dispatches = 0;
    messenger.responseHandlers["tools/call"] = async () => {
      dispatches += 1;
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Repair settled",
            content: JSON.stringify({
              snapshot: {
                runId: "run-repair-2",
                createdAt: 1,
                verificationOutcome: "PASS",
                workers: [researchWorker("task-1")],
              },
              synthesis: "Verified.",
              verification: "PASS",
              notice: "Fleet settled.",
              workersStarted: 1,
            }),
          },
        ],
      } as any;
    };
    await store.dispatch(startPlanImplementation()).unwrap();
    expect(inspections).toBe(1);
    expect(dispatches).toBe(1);
    expect(session().plan?.tasks[0]).toMatchObject({
      status: "completed",
      attempts: 2,
    });
    expect(session().plan?.status).toBe("completed");
    expect(session().isStreaming).toBe(false);
  });

  it("workersStarted zero capability notice falls back to Agent in the same run, denied does not", async () => {
    for (const notice of [
      "Research capability is not enabled.",
      "Research capability missing: unsupported on this backend.",
    ]) {
      const { config, messenger, session, start, store } = setup();
      enableResearchWorkers(config, store, false);
      store.dispatch(
        setPlan({
          ...plan,
          tasks: [{ ...plan.tasks[0], execution: "research" }],
        }),
      );
      let dispatches = 0;
      messenger.responseHandlers["tools/call"] = async () => {
        dispatches += 1;
        return {
          contextItems: [
            {
              name: "Delegate Research",
              description: "No workers",
              content: JSON.stringify({ workersStarted: 0, notice }),
            },
          ],
        } as any;
      };
      await start();
      expect(dispatches).toBe(1);
      expect(session().plan?.tasks[0]).toMatchObject({
        status: "completed",
        execution: "agent",
      });
      expect(session().plan?.status).toBe("completed");
    }
    const denied = setup(undefined, false);
    enableResearchWorkers(denied.config, denied.store, false);
    denied.store.dispatch(
      setPlan({
        ...plan,
        tasks: [{ ...plan.tasks[0], execution: "research" }],
      }),
    );
    const stream = vi.spyOn(denied.messenger, "llmStreamChat");
    denied.messenger.responseHandlers["tools/call"] = async () =>
      ({
        contextItems: [
          {
            name: "Delegate Research",
            description: "Denied",
            content: JSON.stringify({
              mode: "single-agent",
              workersStarted: 0,
              notice: "Capability unavailable and dispatch denied by policy.",
            }),
          },
        ],
      }) as any;
    await denied.start();
    expect(stream).not.toHaveBeenCalled();
    expect(denied.session().plan?.tasks[0].status).toBe("blocked");
  });

  it("backend single-agent fallback runs the Agent path in the same run instead of blocking", async () => {
    const { config, files, messenger, session, start, store } = setup();
    const tasks: PlanTask[] = [
      { ...plan.tasks[0], execution: "research" },
      {
        id: "task-2",
        title: "Trace related tests",
        description: "Find the regression coverage.",
        files: ["src/settings.test.ts"],
        status: "pending",
        execution: "research",
      },
    ];
    enableResearchWorkers(config, store);
    store.dispatch(setPlan({ ...plan, tasks }));

    const dispatches: any[] = [];
    messenger.responseHandlers["tools/call"] = async (data) => {
      dispatches.push(data);
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Backend single-agent fallback",
            content: JSON.stringify({
              mode: "single-agent",
              notice: "Backend decomposition capability is unavailable.",
              workersStarted: 0,
            }),
          },
        ],
      } as any;
    };

    await start();

    expect(dispatches).toHaveLength(1);
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
    ]);
    expect(session().plan?.tasks.map((task) => task.execution)).toEqual([
      "agent",
      "agent",
    ]);
    expect(session().plan?.status).toBe("completed");
    expect([...files.values()].at(-1)).toContain("- [x] Update the reader");
  });

  it("keeps research tasks incomplete when the settled result cannot be persisted to PLAN.md", async () => {
    const { config, files, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    enableResearchWorkers(config, store, false);
    store.dispatch(
      setPlan({
        ...plan,
        tasks: [{ ...plan.tasks[0], execution: "research" }],
      }),
    );

    let workerSettled = false;
    messenger.responseHandlers["tools/call"] = async () => {
      workerSettled = true;
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Settled worker result",
            content: JSON.stringify({
              runId: "run-plan-research-write-failure",
              createdAt: 1,
              workers: [researchWorker("task-1")],
            }),
          },
        ],
      } as any;
    };
    messenger.responseHandlers["writeManagedPlanFile"] = async ({
      path,
      contents,
    }) => {
      if (workerSettled) {
        throw new Error("PLAN.md disk full");
      }
      files.set(path, contents);
    };

    await start();

    expect(session().plan?.tasks[0].status).toBe("in_progress");
    expect(session().plan?.tasks[0].status).not.toBe("completed");
    expect(session().userNotice?.message).toContain("could not be saved");
    expect(session().userNotice?.details).toContain("PLAN.md disk full");
    expect([...files.values()].at(-1)).not.toContain("- [x] Update the reader");
  });

  it("resumes a research Plan without redispatching completed tasks", async () => {
    const { config, messenger, session, start, store } = setup(
      undefined,
      false,
    );
    const tasks: PlanTask[] = [
      {
        ...plan.tasks[0],
        execution: "research",
        status: "completed",
        result: "Already completed and persisted.",
      },
      {
        id: "task-2",
        title: "Trace tests",
        description: "Find regression coverage.",
        files: ["src/settings.test.ts"],
        status: "pending",
        execution: "research",
      },
    ];
    enableResearchWorkers(config, store, false);
    store.dispatch(
      setPlan({
        ...plan,
        status: "in_progress",
        planningSessionId: "planning",
        tasks,
      }),
    );
    messenger.llmStreamChat = async function* () {
      const current = session();
      if (
        current.plan &&
        !current.plan.currentTaskId &&
        current.plan.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [{ role: "assistant", content: "Plan validation" }] as any;
      return undefined;
    };

    const dispatches: any[] = [];
    messenger.responseHandlers["tools/call"] = async (data) => {
      dispatches.push(data);
      return {
        contextItems: [
          {
            name: "Delegate Research",
            description: "Settled single worker snapshot",
            content: JSON.stringify({
              runId: "run-plan-research-resume",
              createdAt: 1,
              workers: [researchWorker("task-2")],
            }),
          },
        ],
      } as any;
    };

    await start();

    expect(dispatches).toHaveLength(1);
    expect(dispatches[0].internalOptions).toEqual({
      waitForCompletion: true,
      retryFailedWorkers: true,
    });
    const args = JSON.parse(dispatches[0].toolCall.function.arguments);
    expect(args.resume).toBe(true);
    expect(args.tasks).toBeUndefined();
    expect(args.plan.subtasks).toHaveLength(1);
    expect(args.plan.subtasks[0].id).toBe("task-2");
    expect(args.plan.subtasks.some((task: any) => task.id === "task-1")).toBe(
      false,
    );
    expect(session().plan?.tasks.map((task) => task.status)).toEqual([
      "completed",
      "completed",
    ]);
  });

  it("dispatches a Plan write task once and completes only after its child Apply event", async () => {
    const { config, files, messenger, request, session, start, store } = setup(
      undefined,
      true,
    );
    const writeTask: PlanTask = {
      ...plan.tasks[0],
      execution: "write",
      writeCapabilities: ["edit_file"],
      risk: "normal",
      writeBudget: {
        contextTokens: 10000,
        toolCalls: 10,
        timeSeconds: 180,
      },
    };
    const dispatchId = "plan-write-plan-1-task-1-1";
    const childRunId = phaseBWriteWorkerRunId(dispatchId, "task-1");
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseB: true,
          enableDecompositionPlanning: true,
        },
        tools: [delegateWriteTool],
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [writeTask] }));
    store.dispatch(
      addPermissionRule({
        id: "allow-delegate-write",
        toolName: BuiltInToolNames.DelegateWrite,
        decision: "allow",
        createdAt: 1,
      }),
    );

    let applied = false;
    const toolCalls: any[] = [];
    messenger.responseHandlers["subagents/workerEvents"] = async () => {
      const events = applied
        ? [
            {
              eventId: "apply-event-1",
              seq: 1,
              runId: childRunId,
              workerId: "task-1",
              attempt: 1,
              type: "apply_outcome",
              ts: Date.now(),
              payload: { outcome: "applied" },
            },
          ]
        : [];
      return {
        events,
        headSeq: events.length,
        snapshotNeeded: false,
        snapshot: { headSeq: events.length, runs: [] },
        journalHealth: { healthy: true },
      } as any;
    };
    messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
      ({ runs: [] }) as any;
    messenger.responseHandlers["tools/call"] = async ({ toolCall }) => {
      toolCalls.push(toolCall);
      expect(toolCall.function.name).toBe(BuiltInToolNames.DelegateWrite);
      expect(JSON.parse(toolCall.function.arguments)).toMatchObject({
        runId: dispatchId,
        attempt: 1,
        plan: {
          subtasks: [
            {
              id: "task-1",
              kind: "write",
              mode: "write",
              writeCapabilities: ["edit_file"],
            },
          ],
        },
      });
      applied = true;
      return {
        contextItems: [
          {
            name: "Delegate Write",
            description: "Write plan result",
            content: JSON.stringify({
              mode: "write-plan",
              status: "pending-diff",
              runId: dispatchId,
              records: [
                {
                  id: "task-1",
                  status: "pending-diff",
                  diffRunId: childRunId,
                  applyState: "pending",
                },
              ],
            }),
          },
        ],
      } as any;
    };

    await start();

    expect(toolCalls).toHaveLength(1);
    expect(session().plan?.tasks[0]).toMatchObject({
      status: "completed",
      execution: "write",
      writeDispatchId: dispatchId,
      writeWorkerRunId: childRunId,
      writeApplyState: "applied",
    });
    expect(session().plan?.status).toBe("completed");
    const finalPlanMarkdown = [...files.values()].at(-1) ?? "";
    expect(finalPlanMarkdown).toContain('"writeApplyState":"applied"');
    expect(finalPlanMarkdown).toContain("- [x] Update the reader");
    expect(
      request.mock.calls.filter(([type]) => type === "tools/call"),
    ).toHaveLength(1);
    // Dispatch precompile plus the separate final integration check.
    expect(
      request.mock.calls.filter(([type]) => type === "llm/compileChat"),
    ).toHaveLength(2);
  });

  it("falls back to normal Agent for write tasks when Phase B is disabled", async () => {
    const { session, start, store, messenger } = setup();
    const writeTask: PlanTask = {
      ...plan.tasks[0],
      execution: "write",
      writeCapabilities: ["edit_file"],
      risk: "normal",
      writeBudget: {
        contextTokens: 10000,
        toolCalls: 10,
        timeSeconds: 180,
      },
    };
    messenger.responseHandlers["subagents/workerEvents"] = async () =>
      ({
        events: [],
        headSeq: 0,
        snapshotNeeded: false,
        snapshot: { headSeq: 0, runs: [] },
        journalHealth: { healthy: true },
      }) as any;
    messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
      ({ runs: [] }) as any;
    store.dispatch(setPlan({ ...plan, tasks: [writeTask] }));

    await start();

    expect(session().plan?.tasks[0]).toMatchObject({
      status: "completed",
      execution: "agent",
    });
    expect(session().plan?.tasks[0].writeDispatchId).toBeUndefined();
    expect(session().plan?.status).toBe("completed");
  });

  it("falls back to normal Agent when isolated write dispatch starts no child", async () => {
    const { config, messenger, session, start, store } = setup(undefined, true);
    const writeTask: PlanTask = {
      ...plan.tasks[0],
      execution: "write",
      writeCapabilities: ["edit_file"],
      risk: "normal",
      writeBudget: { contextTokens: 10000, toolCalls: 10, timeSeconds: 180 },
    };
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseB: true,
          enableDecompositionPlanning: true,
        },
        tools: [delegateWriteTool],
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [writeTask] }));
    store.dispatch(
      addPermissionRule({
        id: "allow-delegate-write-fallback",
        toolName: BuiltInToolNames.DelegateWrite,
        decision: "allow",
        createdAt: 1,
      }),
    );
    messenger.responseHandlers["subagents/workerEvents"] = async () =>
      ({
        events: [],
        headSeq: 0,
        snapshotNeeded: false,
        snapshot: { headSeq: 0, runs: [] },
        journalHealth: { healthy: true },
      }) as any;
    messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
      ({ runs: [] }) as any;
    messenger.responseHandlers["tools/call"] = async () =>
      ({
        contextItems: [
          {
            name: "Delegate Write",
            description: "Write plan result",
            content: JSON.stringify({
              mode: "write-plan",
              status: "blocked",
              notice:
                "Isolated write workers are unavailable, no child started.",
            }),
          },
        ],
      }) as any;
    await start();
    expect(session().plan?.tasks[0]).toMatchObject({
      status: "completed",
      execution: "agent",
    });
    expect(session().plan?.tasks[0].writeDispatchId).toBeUndefined();
    expect(session().plan?.status).toBe("completed");
  });

  it.each([
    "Isolated write workers are not enabled on this backend.",
    "Write capability missing for this backend.",
    "Isolated write dispatch is unsupported by this backend.",
  ])(
    "falls back to Agent when write dispatch reports capability unavailable: %s",
    async (notice) => {
      const { config, messenger, session, start, store } = setup(
        undefined,
        true,
      );
      const writeTask: PlanTask = {
        ...plan.tasks[0],
        execution: "write",
        writeCapabilities: ["edit_file"],
        risk: "normal",
        writeBudget: { contextTokens: 10000, toolCalls: 10, timeSeconds: 180 },
      };
      store.dispatch(
        updateConfig({
          ...config,
          experimental: {
            ...config.experimental,
            enableSubagentsPhaseB: true,
            enableDecompositionPlanning: true,
          },
          tools: [delegateWriteTool],
        }),
      );
      store.dispatch(setPlan({ ...plan, tasks: [writeTask] }));
      store.dispatch(
        addPermissionRule({
          id: "allow-delegate-write-capability",
          toolName: BuiltInToolNames.DelegateWrite,
          decision: "allow",
          createdAt: 1,
        }),
      );
      messenger.responseHandlers["subagents/workerEvents"] = async () =>
        ({
          events: [],
          headSeq: 0,
          snapshotNeeded: false,
          snapshot: { headSeq: 0, runs: [] },
          journalHealth: { healthy: true },
        }) as any;
      messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
        ({ runs: [] }) as any;
      messenger.responseHandlers["tools/call"] = async () =>
        ({
          contextItems: [
            {
              name: "Delegate Write",
              description: "Write plan result",
              content: JSON.stringify({
                mode: "write-plan",
                status: "blocked",
                notice,
              }),
            },
          ],
        }) as any;
      await start();
      expect(session().plan?.tasks[0]).toMatchObject({
        status: "completed",
        execution: "agent",
      });
      expect(session().plan?.status).toBe("completed");
    },
  );

  it("does not fall back to Agent when write dispatch is denied by policy", async () => {
    const { config, messenger, session, start, store } = setup(undefined, true);
    const writeTask: PlanTask = {
      ...plan.tasks[0],
      execution: "write",
      writeCapabilities: ["edit_file"],
      risk: "normal",
      writeBudget: { contextTokens: 10000, toolCalls: 10, timeSeconds: 180 },
    };
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseB: true,
          enableDecompositionPlanning: true,
        },
        tools: [delegateWriteTool],
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [writeTask] }));
    store.dispatch(
      addPermissionRule({
        id: "allow-delegate-write-denied",
        toolName: BuiltInToolNames.DelegateWrite,
        decision: "allow",
        createdAt: 1,
      }),
    );
    messenger.responseHandlers["subagents/workerEvents"] = async () =>
      ({
        events: [],
        headSeq: 0,
        snapshotNeeded: false,
        snapshot: { headSeq: 0, runs: [] },
        journalHealth: { healthy: true },
      }) as any;
    messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
      ({ runs: [] }) as any;
    messenger.responseHandlers["tools/call"] = async () =>
      ({
        contextItems: [
          {
            name: "Delegate Write",
            description: "Write plan result",
            content: JSON.stringify({
              mode: "write-plan",
              status: "blocked",
              notice:
                "Capability unavailable because dispatch was denied by policy.",
            }),
          },
        ],
      }) as any;
    await start();
    expect(session().plan?.tasks[0]).toMatchObject({
      status: "blocked",
      execution: "write",
    });
    expect(session().plan?.status).not.toBe("completed");
  });

  it("falls back to Agent when Delegate Write is configured but not active", async () => {
    const { config, messenger, session, start, store } = setup(undefined, true);
    const writeTask: PlanTask = {
      ...plan.tasks[0],
      execution: "write",
      writeCapabilities: ["edit_file"],
      risk: "normal",
      writeBudget: { contextTokens: 10000, toolCalls: 10, timeSeconds: 180 },
    };
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseB: true,
          enableDecompositionPlanning: true,
        },
        tools: [delegateWriteTool],
      }),
    );
    store.dispatch(
      setToolPolicy({
        toolName: BuiltInToolNames.DelegateWrite,
        policy: "disabled",
      }),
    );
    store.dispatch(setPlan({ ...plan, tasks: [writeTask] }));
    messenger.responseHandlers["subagents/workerEvents"] = async () =>
      ({
        events: [],
        headSeq: 0,
        snapshotNeeded: false,
        snapshot: { headSeq: 0, runs: [] },
        journalHealth: { healthy: true },
      }) as any;
    messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
      ({ runs: [] }) as any;
    let dispatches = 0;
    messenger.responseHandlers["tools/call"] = async () => {
      dispatches += 1;
      return {
        contextItems: [
          {
            name: "Delegate Write",
            description: "Write plan result",
            content: JSON.stringify({
              mode: "write-plan",
              status: "blocked",
              notice: "Unexpected backend state.",
            }),
          },
        ],
      } as any;
    };
    await start();
    expect(dispatches).toBe(0);
    expect(session().plan?.tasks[0]).toMatchObject({
      status: "completed",
      execution: "agent",
    });
    expect(session().plan?.status).toBe("completed");
  });

  it("Resume retries a blocked review write task through normal Agent without manual dispatch edit", async () => {
    const { session, start, store, messenger } = setup();
    const dispatchId = "plan-write-plan-1-task-1-1";
    const writeTask: PlanTask = {
      ...plan.tasks[0],
      title: "Discover the repo and locate the changes to review",
      description: "Gather repo context and identify the target change.",
      status: "blocked",
      execution: "write",
      writeCapabilities: ["edit_file"],
      risk: "low",
      attempts: 1,
      writeDispatchId: dispatchId,
      writeWorkerRunId: phaseBWriteWorkerRunId(dispatchId, "task-1"),
      writeApplyState: "pending",
      result: "Isolated Phase B write workers are disabled or unavailable.",
    };
    messenger.responseHandlers["subagents/workerEvents"] = async () =>
      ({
        events: [],
        headSeq: 0,
        snapshotNeeded: false,
        snapshot: { headSeq: 0, runs: [] },
        journalHealth: { healthy: true },
      }) as any;
    messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
      ({ runs: [] }) as any;
    store.dispatch(
      setPlan({ ...plan, status: "in_progress", tasks: [writeTask] }),
    );

    await start();

    expect(session().plan?.tasks[0]).toMatchObject({
      status: "completed",
      execution: "agent",
    });
    expect(session().plan?.tasks[0].writeDispatchId).toBeUndefined();
    expect(session().plan?.status).toBe("completed");
  });

  it("does not trust a checked write checkbox without a durable Apply event", async () => {
    const { request, session, start, messenger, store } = setup(
      undefined,
      false,
    );
    const writeTask: PlanTask = {
      ...plan.tasks[0],
      status: "completed",
      execution: "write",
      writeCapabilities: ["edit_file"],
      risk: "normal",
      writeBudget: {
        contextTokens: 10000,
        toolCalls: 10,
        timeSeconds: 180,
      },
      writeDispatchId: "plan-write-plan-1-task-1-1",
      writeWorkerRunId: phaseBWriteWorkerRunId(
        "plan-write-plan-1-task-1-1",
        "task-1",
      ),
      writeApplyState: "pending",
    };
    messenger.responseHandlers["subagents/workerEvents"] = async () =>
      ({
        events: [],
        headSeq: 0,
        snapshotNeeded: false,
        snapshot: { headSeq: 0, runs: [] },
        journalHealth: { healthy: true },
      }) as any;
    messenger.responseHandlers["subagents/recoveredWriteRuns"] = async () =>
      ({ runs: [] }) as any;
    store.dispatch(setPlan({ ...plan, tasks: [writeTask] }));

    await start();

    expect(session().plan?.status).toBe("partial");
    expect(session().plan?.tasks[0].status).toBe("blocked");
    expect(session().userNotice?.message).toContain(
      "No durable Apply outcome exists",
    );
    expect(
      request.mock.calls.some(([type]) => type === "llm/compileChat"),
    ).toBe(false);
  });

  it("sends a task packet with the original request but without planning messages", async () => {
    const { request, session, start } = setup();
    await start();

    const compile = request.mock.calls.find(
      ([type]) => type === "llm/compileChat",
    )![1] as { messages: { role: string; content: unknown }[] };
    const sent = JSON.stringify(
      compile.messages.filter((message) => message.role !== "system"),
    );
    expect(sent).toContain(JSON.stringify(REQUEST).slice(1, -1));
    expect(sent).toContain("Original user request");
    expect(sent).toContain("historical context");
    expect(sent).toContain("planning-only instructions");
    expect(sent).toContain("Do not call create_plan");
    expect(sent).toContain("Task: Update the reader");
    expect(sent).toContain("Fresh context for plan task 1 of 1 only");
    expect(sent).toContain("src/settings.ts");
    expect(sent).not.toContain("PLANNING NOTES");
    expect(sent).not.toContain("LATER ANSWER");
    expect(sent).not.toContain("PLAN SAVED");
    expect(
      request.mock.calls.some(
        ([type]) => (type as string) === "context/getContextItems",
      ),
    ).toBe(false);
    expect(session().mode).toBe("agent");
    expect(session().title).toBe("Planning");
    expect(session().history[0]).toMatchObject({ displayOnly: true });
    expect(session().history.some((item) => item.hiddenFromDisplay)).toBe(true);
  });

  it("implements with the chosen model and returns to the planning model", async () => {
    const { chatModel, cloud, saved, session, start, store } = setup("Cloud");
    await start();

    expect(session().runModelKey).toBe(modelSelectionKey(cloud));
    expect(chatModel()?.title).toBe("Cloud");
    expect(saved.get("planning")!.chatModelTitle).toBe("Model");

    await store.dispatch(
      loadSession({ sessionId: "planning", saveCurrentSession: true }) as any,
    );
    expect(chatModel()?.title).toBe("Model");
  });

  it("selects plan tools without repeating tools and skills in the task packet", async () => {
    const { config, request, start, store } = setup();
    store.dispatch(
      updateConfig({
        ...config,
        selectedModelByRole: {
          ...config.selectedModelByRole,
          chat: {
            ...config.selectedModelByRole.chat!,
            capabilities: { tools: true },
          },
        },
        tools: [
          fetchUrlContentTool,
          readSkillTool(),
          searchSkillsTool,
          loadToolsTool,
        ],
      }),
    );
    store.dispatch(
      setPlan({ ...plan, tools: ["fetch_url_content"], skills: ["review"] }),
    );
    await start();

    const compile = request.mock.calls.find(
      ([type]) => type === "llm/compileChat",
    )![1] as { messages: unknown; options: { tools: Tool[] } };
    const sent = JSON.stringify(compile.messages);
    expect(sent).not.toContain("Skills: review");
    expect(sent).not.toContain("Tools the plan expects to use");
    expect(compile.options.tools.map((tool) => tool.function.name)).toEqual([
      "fetch_url_content",
      "read_skill",
      "load_tools",
    ]);
  });

  it.each([undefined, "Removed model"])(
    "keeps the planning model when the choice is %s",
    async (choice) => {
      const { chatModel, session, start } = setup(choice);
      await start();
      expect(chatModel()?.title).toBe("Model");
      expect(session().runModelKey).toBe(modelSelectionKey(chatModel()!));
    },
  );

  it("links both chats and keeps the link after the planning chat is restored", async () => {
    const { saved, session, start, store } = setup();
    await start();

    const implementationId = session().id;
    expect(implementationId).not.toBe("planning");
    expect(session().plan).toMatchObject({
      status: "completed",
      planningSessionId: "planning",
      checkBaseline: "a".repeat(40),
    });
    expect(saved.get("planning")!.history).toHaveLength(4);

    await store.dispatch(
      loadSession({ sessionId: "planning", saveCurrentSession: true }) as any,
    );
    expect(session().id).toBe("planning");
    expect(session().mode).toBe("plan");
    expect(session().plan?.implementationSessionId).not.toBe(implementationId);
    expect(saved.get(implementationId)!.plan?.planningSessionId).toBe(
      "planning",
    );
  });

  it("runs each task in its own fresh session in sequence and rewrites PLAN.md checkboxes", async () => {
    const { files, saved, session, start, store } = setup();
    store.dispatch(
      setPlan({
        ...plan,
        tasks: [
          plan.tasks[0],
          {
            id: "task-2",
            title: "Update docs",
            description: "Document listenPort",
            files: ["README.md"],
            status: "pending",
          },
        ],
      }),
    );
    await start();
    const taskSessions = [...saved.values()].filter(
      (entry) => entry.plan?.planningSessionId === "planning",
    );
    expect(taskSessions).toHaveLength(3); // 2 tasks plus validation
    expect(new Set(taskSessions.map((entry) => entry.sessionId)).size).toBe(3);
    expect(session().plan?.status).toBe("completed");
    const markdown = [...files.values()].at(-1)!;
    expect(markdown).toContain("- [x] Update the reader");
    expect(markdown).toContain("- [x] Update docs");
  });

  it("stops the sequence when a task is not completed", async () => {
    const { saved, session, start, store } = setup(undefined, false);
    store.dispatch(
      setPlan({
        ...plan,
        tasks: [
          plan.tasks[0],
          {
            id: "task-2",
            title: "Update docs",
            description: "Document listenPort",
            files: [],
            status: "pending",
          },
        ],
      }),
    );
    await start();
    const taskSessions = [...saved.values()].filter(
      (entry) => entry.plan?.planningSessionId === "planning",
    );
    expect(taskSessions).toHaveLength(1);
    expect(session().plan?.tasks[1].status).toBe("pending");
    expect(session().userNotice?.title).toContain("Plan stopped at task 1");
    expect(session().userNotice?.details).toContain("Cause:");
  });

  it("waits through a tool approval pause instead of stopping the task", async () => {
    const { messenger, session, start, store } = setup(undefined, false);
    let calls = 0;
    messenger.llmStreamChat = async function* () {
      calls++;
      const current = session();
      if (!current.plan?.currentTaskId) {
        if (current.plan) {
          store.dispatch(setPlan({ ...current.plan, status: "completed" }));
        }
        yield [{ role: "assistant", content: "validated" }] as any;
        return undefined;
      }
      yield [{ role: "assistant", content: "working" }] as any;
      // Stream dispatch returns with the tool call still generated,
      // waiting for approval, exactly like the real approval pause.
      // Attach to the hidden packet item so stream processing does not
      // rewrite the pending state before the runner observes it.
      const index = session().history.length - 2;
      const toolCallState = {
        toolCallId: "call-ls",
        toolCall: {
          id: "call-ls",
          type: "function" as const,
          function: { name: "ls", arguments: "{}" },
        },
        status: "generated" as const,
        parsedArgs: {},
      };
      store.dispatch(
        updateHistoryItemAtIndex({
          index,
          updates: { toolCallStates: [toolCallState] },
        }),
      );
      setTimeout(() => {
        const latest = session();
        store.dispatch(
          updateHistoryItemAtIndex({
            index,
            updates: {
              toolCallStates: [{ ...toolCallState, status: "done" as const }],
            },
          }),
        );
        if (latest.plan) {
          store.dispatch(
            setPlan({
              ...latest.plan,
              tasks: latest.plan.tasks.map((task) => ({
                ...task,
                status: "completed" as const,
              })),
            }),
          );
        }
      }, 600);
      return undefined;
    };
    await start();
    expect(session().plan?.status).toBe("completed");
    expect(session().userNotice?.title).toContain("Plan completed");
    // Task turn plus validation only: no bounded continuation was needed.
    expect(calls).toBe(2);
  });

  it("parses user edits from PLAN.md before starting Act", async () => {
    const { files, session, start } = setup();
    files.set(
      "/workspace/.continue/plans/plan-1/PLAN.md",
      [
        "# Edited title",
        "",
        "## Objective",
        "",
        "Edited objective",
        "",
        "## Summary",
        "",
        "Edited summary",
        "",
        "## Tasks",
        "",
        '- [ ] Edited task <!-- continue-task: {"id":"task-1","status":"pending"} -->',
        "  Edited description",
        "",
      ].join("\n"),
    );
    await start();
    expect(session().plan?.title).toBe("Edited title");
    expect(session().plan?.tasks[0].title).toBe("Edited task");
    expect(session().plan?.status).toBe("completed");
  });

  it("refuses to start Act from a malformed PLAN.md", async () => {
    const { files, session, start } = setup();
    files.set("/workspace/.continue/plans/plan-1/PLAN.md", "not a plan");
    await expect(start()).rejects.toThrow(/PLAN\.md/);
    expect(session().id).toBe("planning");
    expect(session().mode).toBe("plan");
  });

  it("does not overwrite another tab switched to during a task", async () => {
    const { messenger, saved, session, start, store } = setup(undefined, false);
    messenger.llmStreamChat = async function* () {
      const { newSession } = await import("../slices/sessionSlice");
      store.dispatch(
        newSession({
          sessionId: "other-tab",
          title: "Other",
          workspaceDirectory: "/workspace",
          history: [],
          mode: "agent",
        } as any),
      );
      yield [{ role: "assistant", content: "done" }] as any;
      return undefined;
    };
    await start();
    expect(session().id).toBe("other-tab");
    expect(session().plan).toBeUndefined();
    expect(saved.has("other-tab")).toBe(false);
  });

  it("stops when PLAN.md persistence fails after a task", async () => {
    const { files, messenger, session, start, store } = setup();
    store.dispatch(
      setPlan({
        ...plan,
        tasks: [
          plan.tasks[0],
          {
            id: "task-2",
            title: "Docs",
            description: "Docs",
            files: [],
            status: "pending",
          },
        ],
      }),
    );
    let writes = 0;
    messenger.responseHandlers["writeManagedPlanFile"] = async ({
      path,
      contents,
    }) => {
      writes++;
      if (writes >= 3) throw new Error("disk full");
      files.set(path, contents);
    };
    await start();
    expect(session().plan?.tasks[0].status).toBe("in_progress");
    expect(session().plan?.tasks[1].status).toBe("pending");
    expect(session().userNotice?.message).toContain("could not be saved");
  });

  it("aborts on PLAN.md read errors instead of stale fallback", async () => {
    const { messenger, session, start } = setup();
    messenger.responseHandlers["fileExists"] = async () => {
      throw new Error("permission denied");
    };
    await expect(start()).rejects.toThrow(/permission denied|PLAN/);
    expect(session().id).toBe("planning");
  });

  it("resumes skipping completed tasks", async () => {
    const { session, start, store } = setup();
    store.dispatch(
      setPlan({
        ...plan,
        status: "in_progress",
        planningSessionId: "planning",
        tasks: [
          { ...plan.tasks[0], status: "completed", result: "reader done" },
          {
            id: "task-2",
            title: "Docs",
            description: "Docs",
            files: [],
            status: "pending",
          },
        ],
      }),
    );
    await start();
    expect(session().plan?.status).toBe("completed");
    expect(session().title).toBe("Planning");
  });

  it("rejects concurrent execution of the same plan", async () => {
    const { start } = setup();
    const first = start();
    await expect(start()).rejects.toThrow();
    await first;
  });

  it("stays in the planning chat with a draft plan when saving fails", async () => {
    const { messenger, request, session, start } = setup();
    messenger.responseHandlers["history/save"] = async () => {
      throw new Error("disk full");
    };
    await expect(start()).rejects.toThrow("disk full");
    expect(session().id).toBe("planning");
    expect(session().plan).toEqual(plan);
    expect(
      request.mock.calls.some(([type]) => type === "llm/compileChat"),
    ).toBe(false);
  });
});

describe("PR 467 review bug regressions", () => {
  it("does not start a validation session when every task is already completed", async () => {
    const { request, saved, session, start, store } = setup();
    store.dispatch(
      setPlan({
        ...plan,
        status: "in_progress",
        tasks: [{ ...plan.tasks[0], status: "completed", result: "done" }],
      }),
    );
    await start();
    expect(
      request.mock.calls.some(([type]) => type === "llm/compileChat"),
    ).toBe(false);
    expect(session().id).toBe("planning");
    expect(session().title).toBe("Planning");
    expect(session().plan?.status).toBe("completed");
    expect(session().userNotice?.message).toContain("already completed");
    expect(session().userNotice?.message).toContain(
      "no task or validation session",
    );
    expect(saved.has("planning")).toBe(true);
  });

  it("allows the same plan id in independent workspaces to run concurrently", async () => {
    const first = setup(undefined, true, "/workspace-a");
    const second = setup(undefined, true, "/workspace-b");
    const firstRun = first.start();
    const secondRun = second.start();
    await Promise.all([firstRun, secondRun]);
    expect(first.session().plan?.status).toBe("completed");
    expect(second.session().plan?.status).toBe("completed");
  });

  it("blocks a duplicate run of the same plan in the same workspace from another session", async () => {
    const first = setup(undefined, true, "/workspace", "planning");
    const second = setup(undefined, true, "/workspace", "planning-2");
    const firstRun = first.start();
    await expect(second.start()).rejects.toThrow();
    await firstRun;
    expect(first.session().plan?.status).toBe("completed");
  });

  it("releases the concurrency guard after an error so a retry can run", async () => {
    const { files, session, start } = setup();
    files.set("/workspace/.continue/plans/plan-1/PLAN.md", "not a plan");
    await expect(start()).rejects.toThrow(/PLAN\.md/);
    files.delete("/workspace/.continue/plans/plan-1/PLAN.md");
    await start();
    expect(session().plan?.status).toBe("completed");
  });

  it("warns visibly and keeps task identity when PLAN.md metadata was stripped", async () => {
    const { files, session, start } = setup();
    files.set(
      "/workspace/.continue/plans/plan-1/PLAN.md",
      [
        "# Rename port",
        "",
        "## Objective",
        "",
        "Rename port to listenPort",
        "",
        "## Summary",
        "",
        "Read both names.",
        "",
        "## Tasks",
        "",
        "- [ ] Update the reader",
        "  Accept both names",
        "  Continue files: src/settings.ts",
        "",
      ].join("\n"),
    );
    await start();
    expect(session().plan?.tasks[0].id).toBe("task-1");
    expect(session().plan?.status).toBe("completed");
    const notice = `${session().userNotice?.message ?? ""} ${session().userNotice?.details ?? ""}`;
    expect(notice).toMatch(/metadata/i);
  });
});

describe("findPlanRequest", () => {
  it("starts at the latest Plan mode stretch and falls back to the first message", () => {
    const request = user("plan this", "plan");
    expect(
      findPlanRequest([
        user("other topic"),
        assistant("a"),
        request,
        assistant("question"),
        user("answer", "plan"),
      ]),
    ).toBe(request);
    const first = user("old chat");
    expect(findPlanRequest([first, user("more")])).toBe(first);
    expect(findPlanRequest([])).toBeUndefined();
  });
});

describe("Plan to Act review regressions", () => {
  const richPlan: PlanDocument = {
    ...plan,
    summary: "Keep old name working. Constraint: no config migration.",
    originalRequest:
      "Original constraint only in the prompt: never migrate config files.",
    risks: ["Old configs break"],
    decisions: ["Reader accepts both names, writer emits listenPort"],
    testStrategy: ["Run settings integration tests"],
    tools: ["fetch_url_content"],
    skills: ["review"],
    tasks: [
      {
        id: "task-1",
        title: "Update the reader",
        description: "Accept both names",
        files: ["src/settings.ts"],
        status: "completed",
        result: "reader accepts both names",
        acceptanceCriteria: ["old port still loads"],
        check: { command: "npm test -- settings", exitCode: 0 },
      },
      {
        id: "task-2",
        title: "Unrelated docs",
        description: "Docs",
        files: ["README.md"],
        status: "completed",
        result: "docs-only secret result",
      },
      {
        id: "task-3",
        title: "Update writer",
        description: "Emit listenPort",
        files: ["src/writer.ts"],
        status: "pending",
        dependencies: ["task-1"],
        acceptanceCriteria: ["writer emits listenPort only"],
      },
    ],
  };

  it("packet contains only dependency results and decisions, no transcript or irrelevant plan fields", () => {
    const packet = formatTaskForImplementation(richPlan, richPlan.tasks[2], 2);
    expect(packet).toContain("reader accepts both names");
    expect(packet).toContain(
      "Original constraint only in the prompt: never migrate config files.",
    );
    expect(packet).not.toContain("docs-only secret result");
    expect(packet).toContain("Architectural decisions:");
    expect(packet).toContain("writer emits listenPort");
    expect(packet).toContain("Acceptance criteria:");
    expect(packet).not.toContain("Old configs break");
    expect(packet).not.toContain("Run settings integration tests");
    expect(packet).not.toContain("fetch_url_content");
    expect(packet).not.toContain("Skills: review");
    expect(packet).not.toContain("PLANNING NOTES");
  });

  it("synthesis context allowlists dependency verified evidence only", () => {
    const synthesisPlan: PlanDocument = {
      ...richPlan,
      tasks: [
        {
          id: "dep",
          title: "Dependency",
          description: "Inspect",
          files: [],
          status: "completed",
          result: "dependency transcript secret",
          researchResult: {
            schemaVersion: 1,
            status: "completed",
            summary: "dependency summary secret",
            findings: [
              {
                claim: "verified claim",
                evidence: [
                  {
                    path: "src/settings.ts",
                    line: 3,
                    observation: "verified observation",
                    verified: true,
                  },
                  {
                    path: "src/secret.ts",
                    observation: "unverified secret observation",
                  },
                ],
              },
              {
                claim: "unverified claim secret",
                evidence: [
                  {
                    path: "src/other.ts",
                    observation: "unverified only",
                  },
                ],
              },
            ],
            filesRead: ["src/settings.ts", "src/secret.ts"],
            blockers: [],
            toolsCalled: [],
          } as any,
        },
        {
          id: "unrelated",
          title: "Unrelated",
          description: "Docs",
          files: [],
          status: "completed",
          result: "unrelated transcript secret",
        },
        {
          id: "rejected",
          title: "Rejected",
          description: "No",
          files: [],
          status: "blocked",
          result: "rejected secret result",
        },
        {
          id: "synth",
          title: "Synthesize findings",
          description: "Synthesize dependency evidence",
          files: [],
          status: "pending",
          dependencies: ["dep", "rejected"],
        },
      ],
    };
    const packet = formatTaskForImplementation(
      synthesisPlan,
      synthesisPlan.tasks[3],
      3,
    );
    expect(packet).toContain("verified claim");
    expect(packet).toContain("verified observation");
    expect(packet).not.toContain("secret");
    expect(packet).not.toContain("unverified only");
  });

  it("measures packet budget with session, dependency count and source breakdown", () => {
    const packet = formatTaskForImplementation(richPlan, richPlan.tasks[2], 2);
    const budget = measurePlanTaskContext(
      richPlan,
      richPlan.tasks[2],
      2,
      "fresh-session-3",
      packet,
    );
    expect(budget.sessionId).toBe("fresh-session-3");
    expect(budget.packetChars).toBe(packet.length);
    expect(budget.estimatedTokens).toBe(Math.ceil(packet.length / 4) + 600);
    expect(budget.dependencyResults).toBe(1);
    expect(budget.sources.originalRequest).toBeGreaterThan(0);
    expect(budget.sources.dependencies).toBeGreaterThan(0);
    expect(budget.sources.task).toBeGreaterThan(0);
    expect(
      Object.values(budget.sources).reduce((a, b) => a + b, 0),
    ).toBeLessThanOrEqual(packet.length);
  });

  it("builds a bounded one-task Phase B dispatch from the reviewed Plan packet", () => {
    const task: PlanTask = {
      ...richPlan.tasks[2],
      execution: "write",
      writeCapabilities: ["edit_file", "write_file"],
      risk: "high",
      writeBudget: {
        contextTokens: 32768,
        toolCalls: 18,
        timeSeconds: 240,
        costUsd: 0.75,
      },
    };
    const writePlan = {
      ...richPlan,
      tasks: [...richPlan.tasks.slice(0, 2), task],
    };
    const packet = formatWriteTaskForWorker(writePlan, task, 2);
    expect(packet).toContain("Original user request");
    expect(packet).toContain("reader accepts both names");
    expect(packet).not.toContain("docs-only secret result");
    expect(packet).toContain(
      "Allowed write capabilities: edit_file, write_file",
    );
    expect(packet).toContain("Do not apply, commit, push or merge changes.");

    const dispatchId = planWriteDispatchId(writePlan, task, 1);
    expect(dispatchId).toBe("plan-write-plan-1-task-3-1");
    expect(planWriteDispatchId(writePlan, task, 1)).toBe(dispatchId);
    expect(planWriteDispatchId(writePlan, task, 2)).not.toBe(dispatchId);

    const args = buildPlanWriteDispatchArguments(
      writePlan,
      task,
      2,
      dispatchId,
      1,
    ) as any;
    expect(args.runId).toBe(dispatchId);
    expect(args.attempt).toBe(1);
    expect(args.plan.subtasks).toHaveLength(1);
    expect(args.plan.subtasks[0]).toMatchObject({
      id: "task-3",
      kind: "write",
      mode: "write",
      writeCapabilities: ["edit_file", "write_file"],
      risk: "high",
      budget: {
        contextTokens: 32768,
        toolCalls: 18,
        timeSeconds: 240,
        costUsd: 0.75,
      },
    });
    expect(args.plan.subtasks[0].context).toBe(packet);
  });

  it("rejects a write task without an explicit allowlist or bounded budget", () => {
    const task: PlanTask = {
      ...richPlan.tasks[2],
      execution: "write",
    };
    expect(() =>
      formatWriteTaskForWorker({ ...richPlan, tasks: [task] }, task, 0),
    ).toThrow(/explicit write capabilities and a bounded write budget/);
  });

  it("validation packet carries original plan, acceptance, decisions, files, checks and diff instruction", () => {
    const packet = formatValidationForImplementation({
      ...richPlan,
      tasks: richPlan.tasks.map((task) => ({ ...task, status: "completed" })),
    });
    for (const text of [
      "Rename port to listenPort",
      "never migrate config files",
      "no config migration",
      "Old configs break",
      "Reader accepts both names",
      "old port still loads",
      "writer emits listenPort only",
      "reader accepts both names",
      "src/settings.ts",
      "npm test -- settings",
      "git status",
      "git diff",
      "aggregate",
    ]) {
      expect(packet).toContain(text);
    }
    expect(packet).not.toContain("PLANNING NOTES");
  });

  it.each(["read", "write", "snapshot"] as const)(
    "tab switch during PLAN.md %s never mutates or saves the other tab",
    async (phase) => {
      const { files, messenger, request, saved, session, start, store } =
        setup();
      files.set(
        "/workspace/.continue/plans/plan-1/PLAN.md",
        '# T\n\n## Objective\n\nx\n\n## Summary\n\ny\n\n## Tasks\n\n- [ ] Edited task <!-- continue-task: {"id":"task-1","status":"pending"} -->\n  Edited description\n',
      );
      const switchTab = () =>
        store.dispatch(
          newSession({
            sessionId: "other-tab",
            title: "Other",
            workspaceDirectory: "/workspace",
            history: [],
            mode: "agent",
          } as any),
        );
      if (phase === "read") {
        const read = messenger.responseHandlers["readFile"];
        messenger.responseHandlers["readFile"] = async (args: any) => {
          const result = await read!(args);
          switchTab();
          return result;
        };
      } else if (phase === "write") {
        const write = messenger.responseHandlers["writeManagedPlanFile"];
        let switched = false;
        messenger.responseHandlers["writeManagedPlanFile"] = async (
          args: any,
        ) => {
          await write!(args);
          if (!switched) {
            switched = true;
            switchTab();
          }
        };
      } else {
        messenger.responseHandlers["plan/snapshot"] = async () => {
          switchTab();
          return { snapshot: "a".repeat(40), diff: "", state: "state" };
        };
      }
      await start();
      expect(session().id).toBe("other-tab");
      expect(session().plan).toBeUndefined();
      expect(saved.has("other-tab")).toBe(false);
      expect(
        request.mock.calls.some(([type]) => type === "llm/compileChat"),
      ).toBe(false);
    },
  );

  it("approving an edited plan persists it and runs unfinished tasks in fresh sessions only", async () => {
    const { files, request, saved, session, store } = setup();
    store.dispatch(
      setPlan({
        ...richPlan,
        status: "draft",
        planningSessionId: "planning",
        tasks: richPlan.tasks.map((task) => ({
          ...task,
          status: task.id === "task-1" ? "completed" : "pending",
        })),
      }),
    );
    await store.dispatch(approveChangedPlan() as any);
    const markdown = [...files.values()].at(-1)!;
    expect(markdown).toContain("- [x] Update the reader");
    expect(markdown).toContain("- [x] Update writer");
    const fresh = [...saved.values()].filter(
      (entry) =>
        entry.sessionId !== "planning" &&
        entry.plan?.planningSessionId === "planning",
    );
    expect(fresh).toHaveLength(3);
    expect(new Set(fresh.map((entry) => entry.sessionId)).size).toBe(3);
    expect(saved.get("planning")!.history).toHaveLength(4);
    const compiles = request.mock.calls.filter(
      ([type]) => type === "llm/compileChat",
    );
    expect(compiles).toHaveLength(3);
    const sent = JSON.stringify(compiles.map(([, args]) => args));
    expect(sent).not.toContain("PLANNING NOTES");
    expect(sent).not.toContain("The user changed the plan and approved it");
    expect(session().title).toBe("Planning");
    expect(session().plan?.tasks[2].contextBudget?.sessionId).toBeTruthy();
    expect(session().plan?.tasks[2].contextBudget?.dependencyResults).toBe(1);
  });

  it("tab switch during plan approval write never applies plan to other tab", async () => {
    const { messenger, request, saved, session, store } = setup();
    store.dispatch(
      setPlan({ ...plan, status: "draft", planningSessionId: "planning" }),
    );
    const write = messenger.responseHandlers["writeManagedPlanFile"];
    messenger.responseHandlers["writeManagedPlanFile"] = async (args: any) => {
      await write!(args);
      store.dispatch(
        newSession({
          sessionId: "other-tab",
          title: "Other",
          workspaceDirectory: "/workspace",
          history: [],
          mode: "agent",
        } as any),
      );
    };
    await store.dispatch(approveChangedPlan() as any);
    expect(session().id).toBe("other-tab");
    expect(session().plan).toBeUndefined();
    expect(saved.has("other-tab")).toBe(false);
    expect(
      request.mock.calls.some(([type]) => type === "llm/compileChat"),
    ).toBe(false);
  });
});

describe("plan judge and resume semantics", () => {
  it("parses strict judge verdicts only", () => {
    expect(
      parsePlanJudgeVerdict(
        JSON.stringify({
          verdict: "FAIL",
          rationale: "missing test",
          steering: "add regression test",
        }),
      ),
    ).toMatchObject({ verdict: "FAIL", steering: "add regression test" });
    expect(parsePlanJudgeVerdict("looks good")).toBeUndefined();
    expect(
      parsePlanJudgeVerdict(
        JSON.stringify({ verdict: "PASS", rationale: "ok", extra: 1 }),
      )?.verdict,
    ).toBe("PASS");
    expect(
      parsePlanJudgeVerdict(
        JSON.stringify({ verdict: "PASS", rationale: "x".repeat(1500) }),
      )?.rationale.length,
    ).toBeLessThanOrEqual(1000);
    expect(planJudgePrompt(plan, plan.tasks[0], "evidence")).toContain(
      "typed worker result",
    );
  });
  it("blocked write and dispatched agent tasks need explicit retry, research recovers, completed skip", () => {
    const base: any = { id: "t", title: "t", description: "d", files: [] };
    expect(planTaskResumeAction({ ...base, status: "completed" }, false)).toBe(
      "skip-completed",
    );
    expect(planTaskResumeAction({ ...base, status: "pending" }, false)).toBe(
      "dispatch",
    );
    expect(
      planTaskResumeAction(
        { ...base, execution: "write", status: "blocked" },
        false,
      ),
    ).toBe("needs-explicit-retry");
    expect(
      planTaskResumeAction(
        { ...base, execution: "research", status: "blocked" },
        false,
      ),
    ).toBe("retry-explicit");
    expect(
      planTaskResumeAction(
        {
          ...base,
          execution: "write",
          status: "in_progress",
          dispatchId: "d1",
        },
        false,
      ),
    ).toBe("needs-explicit-retry");
    expect(
      planTaskResumeAction(
        { ...base, execution: "agent", status: "blocked" },
        false,
      ),
    ).toBe("needs-explicit-retry");
    expect(
      planTaskResumeAction(
        { ...base, execution: "agent", status: "in_progress" },
        false,
      ),
    ).toBe("needs-explicit-retry");
    expect(
      planTaskResumeAction(
        { ...base, execution: "agent", status: "pending", dispatchId: "d1" },
        false,
      ),
    ).toBe("needs-explicit-retry");
    expect(
      planTaskResumeAction(
        { ...base, execution: "agent", status: "pending", attempts: 1 },
        false,
      ),
    ).toBe("needs-explicit-retry");
    expect(planTaskResumeAction({ ...base, status: "blocked" }, true)).toBe(
      "retry-explicit",
    );
    expect(
      planTaskResumeAction(
        {
          ...base,
          execution: "agent",
          status: "pending",
          dispatchId: "d1",
          attempts: 1,
        },
        true,
      ),
    ).toBe("retry-explicit");
  });
  it("resume packets carry judge FAIL steering to research, write and single executors", () => {
    const judged: PlanTask = {
      ...plan.tasks[0],
      status: "blocked",
      execution: "research",
      acceptanceCriteria: ["exact line present with line number"],
      result:
        "Planner judge FAIL: line absent. Steering: re-run the exact grep.",
      judge: {
        verdict: "FAIL",
        rationale: "Evidence contradicts presence.",
        judgedAt: 1,
        steering:
          "Re-run grep -n '^fleet-unicorn-xyz$' and report PRESENT at line N.",
        attempts: 1,
      },
    };
    const judgedPlan = { ...plan, tasks: [judged] };
    for (const packet of [
      formatResearchTaskForWorker(judgedPlan, judged, 0),
      formatTaskForImplementation(judgedPlan, judged, 0),
      formatWriteTaskForWorker(
        judgedPlan,
        {
          ...judged,
          execution: "write",
          writeCapabilities: ["edit_file"],
          writeBudget: {
            contextTokens: 32768,
            toolCalls: 18,
            timeSeconds: 240,
          },
        },
        0,
      ),
    ]) {
      expect(packet).toContain("Planner judge FAIL");
      expect(packet).toContain("Evidence contradicts presence.");
      expect(packet).toContain("Re-run grep -n '^fleet-unicorn-xyz$'");
    }
  });
  it("research fallback wording does not claim Plan is read only", () => {
    const packet = formatResearchTaskForAgent(
      plan,
      { ...plan.tasks[0], execution: "research" },
      0,
    );
    expect(packet).not.toContain("only the read-only tools");
    expect(packet).toContain("not dispatched");
  });
});

describe("plan handover integration", () => {
  it("approval automatically starts executor without re-prompting", async () => {
    const { session, store } = setup();
    await store.dispatch(approveChangedPlan() as any);
    expect(session().plan?.status).toBe("completed");
    expect(session().plan?.tasks[0].judge?.verdict).toBe("PASS");
  });
  it("judge FAIL steers executor once then re-judges before advancing", async () => {
    const { messenger, session, start } = setup();
    const verdicts = [
      JSON.stringify({
        verdict: "FAIL",
        rationale: "No regression evidence.",
        steering: "Add and run the regression check.",
      }),
      JSON.stringify({
        verdict: "PASS",
        rationale: "Regression evidence present.",
      }),
    ];
    const judgeOptions: any[] = [];
    messenger.responseHandlers["llm/complete"] = async (data: any) => {
      judgeOptions.push(data.completionOptions);
      return verdicts.shift()!;
    };
    messenger.responseHandlers["llm/compileChat"] = async (data: any) =>
      ({
        compiledChatMessages: data.messages,
        didPrune: false,
        contextPercentage: 0.01,
      }) as any;
    const packets: string[] = [];
    const inner = messenger.llmStreamChat.bind(messenger);
    messenger.llmStreamChat = async function* (msg: any, signal: any) {
      packets.push(JSON.stringify(msg.messages));
      yield* inner(msg, signal);
      return undefined;
    } as any;
    await start();
    expect(session().plan?.status).toBe("completed");
    expect(session().plan?.tasks[0].judge).toMatchObject({
      verdict: "PASS",
      attempts: 2,
    });
    expect(packets.join("\n")).toContain("Planner judge FAIL");
    expect(packets.join("\n")).toContain("Add and run the regression check");
    // Thinking models must not burn the whole judge budget before the
    // verdict JSON: budget covers thinking plus the capped verdict.
    expect(judgeOptions[0].maxTokens).toBeGreaterThanOrEqual(4096);
  });
  it("already dispatched agent task in PLAN.md stops resumable on auto start, explicit Resume retries", async () => {
    const { files, messenger, session, start, store } = setup();
    const markdownPath = "/workspace/.continue/plans/plan-1/PLAN.md";
    const dispatchedPlan: PlanDocument = {
      ...plan,
      status: "in_progress",
      markdownPath,
      tasks: [
        {
          ...plan.tasks[0],
          execution: "agent",
          status: "blocked",
          attempts: 1,
          dispatchId: "plan-plan-1-task-1-1",
          result: "blocked earlier",
        },
      ],
    };
    files.set(markdownPath, renderPlanMarkdown(dispatchedPlan));
    store.dispatch(
      setPlan({
        ...plan,
        status: "approved",
        markdownPath,
        tasks: [{ ...plan.tasks[0], execution: "agent", status: "pending" }],
      }),
    );
    const stream = vi.spyOn(messenger, "llmStreamChat");
    await store.dispatch(startPlanImplementation()).unwrap();
    expect(stream).not.toHaveBeenCalled();
    expect(session().plan?.tasks[0]).toMatchObject({
      status: "blocked",
      attempts: 1,
      dispatchId: "plan-plan-1-task-1-1",
    });
    expect(session().userNotice?.message).toContain(
      "not silently redispatched",
    );
    expect(session().userNotice?.message).toContain("Resume");
    await start();
    expect(stream).toHaveBeenCalled();
    expect(session().plan?.tasks[0].status).toBe("completed");
    expect(session().plan?.status).toBe("completed");
  });

  it("agent blocked outcome auto repairs once and then completes", async () => {
    const { messenger, request, session, start, store } = setup(
      undefined,
      false,
    );
    let taskTurns = 0;
    const packets: string[] = [];
    messenger.llmStreamChat = async function* (data: any) {
      packets.push(JSON.stringify(data));
      const current = session();
      if (current.plan?.currentTaskId) {
        taskTurns += 1;
        store.dispatch(
          setPlan({
            ...current.plan,
            tasks: current.plan.tasks.map((task) =>
              task.id === current.plan!.currentTaskId
                ? taskTurns === 1
                  ? {
                      ...task,
                      status: "blocked" as const,
                      result: "Missing evidence, need another pass.",
                    }
                  : {
                      ...task,
                      status: "completed" as const,
                      result: "Completed after repair.",
                    }
                : task,
            ),
          }),
        );
      } else if (
        current.plan?.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [
        { role: "assistant", content: taskTurns === 1 ? "blocked" : "done" },
      ] as any;
      return undefined;
    };
    await start();
    expect(taskTurns).toBe(2);
    const joined =
      packets.join(" ") +
      JSON.stringify(request.mock.calls) +
      JSON.stringify(session().history);
    expect(joined).toContain("Automatic repair 1 of 2");
    expect(joined).toContain("Missing evidence");
    expect(session().plan?.tasks[0].status).toBe("completed");
    expect(session().plan?.status).toBe("completed");
  });

  it.each([
    "Tool approval denied by the user.",
    "Waiting for user approval before continuing.",
    "Task cancelled by the user.",
  ])(
    "agent blocked outcome does not auto repair after denial or approval wait: %s",
    async (result) => {
      const { messenger, session, start, store } = setup(undefined, false);
      let taskTurns = 0;
      messenger.llmStreamChat = async function* () {
        const current = session();
        if (current.plan?.currentTaskId) {
          taskTurns += 1;
          store.dispatch(
            setPlan({
              ...current.plan,
              tasks: current.plan.tasks.map((task) =>
                task.id === current.plan!.currentTaskId
                  ? { ...task, status: "blocked" as const, result }
                  : task,
              ),
            }),
          );
        }
        yield [{ role: "assistant", content: "blocked" }] as any;
        return undefined;
      };
      await start();
      expect(taskTurns).toBe(1);
      expect(session().plan?.tasks[0]).toMatchObject({
        status: "blocked",
        result,
      });
      expect(session().plan?.status).toBe("partial");
    },
  );
  it("duplicate dispatch of same plan is ignored while running", async () => {
    const { session, start, store } = setup();
    const first = start();
    await expect(
      store
        .dispatch(
          startPlanImplementation({
            explicitRetry: true,
            silentDuplicate: true,
          }),
        )
        .unwrap(),
    ).resolves.toBeUndefined();
    expect(session().userNotice?.message ?? "").not.toContain(
      "already running",
    );
    await first;
  });
  it("each sub-task gets a fresh window and provider token table, task 2 starts near seed", async () => {
    const { messenger, session, start, store } = setup();
    const twoTasks: PlanDocument = {
      ...plan,
      tasks: [
        plan.tasks[0],
        {
          id: "task-2",
          title: "Update tests",
          description: "Cover both names",
          files: ["src/settings.test.ts"],
          status: "pending",
          dependencies: ["task-1"],
        },
      ],
    };
    store.dispatch(setPlan(twoTasks));
    messenger.responseHandlers["llm/compileChat"] = async (data: any) =>
      ({
        compiledChatMessages: data.messages,
        didPrune: false,
        contextPercentage: 0.01,
        breakdown: {
          totalTokens: 700,
          availableTokens: 262144,
          contextPercentage: 0.01,
          prunedTokens: 0,
          summarizedToolOutputs: 0,
          categories: {},
        },
      }) as any;
    const calls: any[] = [];
    let promptTokens = 700;
    messenger.llmStreamChat = async function* (msg: any) {
      calls.push(msg);
      const current = session();
      if (current.plan?.currentTaskId) {
        store.dispatch(
          setPlan({
            ...current.plan,
            tasks: current.plan.tasks.map((t) =>
              t.id === current.plan!.currentTaskId
                ? { ...t, status: "completed" as const, result: "done" }
                : t,
            ),
          }),
        );
      } else if (current.plan?.tasks.every((t) => t.status === "completed")) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [{ role: "assistant", content: "done" }] as any;
      const usage = { promptTokens, completionTokens: 25 };
      promptTokens += 50;
      return { usage } as any;
    } as any;
    await start();
    const tasks = session().plan!.tasks;
    expect(session().plan?.status).toBe("completed");
    expect(tasks[0].contextBudget?.contextWindowId).toBeTruthy();
    expect(tasks[1].contextBudget?.contextWindowId).toBeTruthy();
    expect(tasks[0].contextBudget?.contextWindowId).not.toBe(
      tasks[1].contextBudget?.contextWindowId,
    );
    expect(tasks[0].contextBudget).toMatchObject({
      startPromptTokens: 700,
      usageSource: "provider",
    });
    expect(tasks[1].contextBudget?.startPromptTokens).toBe(750);
    expect(tasks[1].contextBudget!.startPromptTokens!).toBeLessThan(
      tasks[1].contextBudget!.estimatedTokens + 1000,
    );
    const taskCalls = calls.filter((c) => c.toolAuthorization);
    expect(taskCalls[0].mode).toBe("agent");
    expect(taskCalls[0].sessionId).not.toBe(taskCalls[1].sessionId);
    expect(taskCalls[0].contextWindowId).toBe(
      tasks[0].contextBudget?.contextWindowId,
    );
    expect(taskCalls[1].contextWindowId).toBe(
      tasks[1].contextBudget?.contextWindowId,
    );
    expect(JSON.stringify(taskCalls[1].messages)).not.toContain(
      "PLANNING NOTES",
    );
    expect(JSON.stringify(taskCalls[1].messages)).toContain(
      "Fresh context for plan task 2",
    );
  });
});

describe("plan synthesis coordinator", () => {
  const synthesisPlan = (): PlanDocument => ({
    ...plan,
    status: "in_progress",
    originalRequest:
      "Review frontend, backend, and tests separately, cross-check, and consolidate. Do not edit.",
    tasks: [
      {
        id: "task-1",
        title: "Review frontend",
        description: "Review frontend with file evidence. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        result: "Frontend finding.",
        researchResult: {
          schemaVersion: 1,
          status: "completed",
          summary: "Frontend verified outcome.",
          findings: [
            {
              claim: "Frontend claim.",
              evidence: [
                {
                  path: "src/frontend.ts",
                  line: 7,
                  observation: "Frontend evidence was read.",
                  verified: true,
                },
              ],
            },
          ],
          filesRead: ["src/frontend.ts"],
          blockers: [],
        },
      },
      {
        id: "task-2",
        title: "Review backend",
        description: "Review backend with file evidence. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        result: "Backend finding.",
      },
      {
        id: "task-3",
        title: "Review tests",
        description: "Review tests with file evidence. Do not edit files.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        result: "Tests finding.",
      },
      {
        id: "task-4",
        title: "Cross-review, challenge, and synthesize findings",
        description:
          "Cross-review all worker findings and synthesize a prioritized final report. Do not invent evidence.",
        files: [],
        status: "in_progress",
        execution: "research",
        attempts: 2,
        dispatchId: "plan-plan-1-task-4-2",
        dependencies: ["task-1", "task-2", "task-3"],
        result: "Engine stopped",
      },
    ],
  });

  it("reconciles stale research synthesis to blocked agent without explicit retry", () => {
    const stale = synthesisPlan();
    expect(isStaleSynthesisTask(stale, stale.tasks[3])).toBe(true);
    const { plan: reconciled, staleSynthesisIds } = reconcilePlanSynthesisTasks(
      stale,
      false,
    );
    expect(staleSynthesisIds).toEqual(["task-4"]);
    expect(reconciled.tasks[3]).toMatchObject({
      execution: "agent",
      status: "blocked",
      attempts: 2,
    });
    expect(reconciled.tasks[3].context).toContain("Do not edit files");
    expect(reconciled.tasks.slice(0, 3).map((task) => task.attempts)).toEqual([
      1, 1, 1,
    ]);
    const explicit = reconcilePlanSynthesisTasks(stale, true).plan;
    expect(explicit.tasks[3]).toMatchObject({
      execution: "agent",
      status: "pending",
    });
  });

  it("non-explicit start does not dispatch stale synthesis", async () => {
    const { messenger, session, store } = setup();
    store.dispatch(setPlan(synthesisPlan()));
    const stream = vi.spyOn(messenger, "llmStreamChat");
    await store.dispatch(startPlanImplementation()).unwrap();
    expect(stream).not.toHaveBeenCalled();
    expect(session().plan?.tasks[3]).toMatchObject({
      execution: "agent",
      status: "blocked",
      attempts: 2,
    });
    expect(session().userNotice?.message).toContain(
      "not silently redispatched",
    );
  });

  it("auto repairs a no-tool-call synthesis twice, uses worker evidence, and stops the timer", async () => {
    const { messenger, request, session, start, store } = setup();
    const pending = synthesisPlan();
    pending.tasks[3] = {
      ...pending.tasks[3],
      status: "pending",
      execution: "agent",
    };
    store.dispatch(setPlan(pending));
    let taskTurns = 0;
    const packets: string[] = [];
    messenger.llmStreamChat = async function* (data: any) {
      packets.push(JSON.stringify(data));
      const current = session();
      if (current.plan?.currentTaskId) {
        taskTurns += 1;
        if (taskTurns >= 3) {
          store.dispatch(
            setPlan({
              ...current.plan,
              tasks: current.plan.tasks.map((task) =>
                task.id === current.plan!.currentTaskId
                  ? {
                      ...task,
                      status: "completed" as const,
                      result:
                        "Synthesized frontend, backend, and tests evidence.",
                    }
                  : task,
              ),
            }),
          );
        }
      } else if (
        current.plan?.tasks.every((task) => task.status === "completed")
      ) {
        store.dispatch(setPlan({ ...current.plan, status: "completed" }));
      }
      yield [
        {
          role: "assistant",
          content:
            taskTurns < 3
              ? "Planning next moves without a tool call."
              : "Synthesis done.",
        },
      ] as any;
      return undefined;
    };
    await start();
    expect(taskTurns).toBe(3);
    expect(session().plan?.status).toBe("completed");
    expect(session().plan?.tasks[3].status).toBe("completed");
    expect(session().isStreaming).toBe(false);
    const joined =
      packets.join(" ") +
      JSON.stringify(session().history) +
      JSON.stringify(request.mock.calls);
    expect(joined).toContain("Frontend claim.");
    expect(joined).toContain("src/frontend.ts:7");
    expect(joined).toContain("Automatic repair 2 of 2");
    expect(joined).toContain("Do not call create_plan");
    expect(joined).not.toContain("Proceed deployment");
  });

  it("replaces persisted read-only salvage tasks instead of executing edit or deployment", async () => {
    const { session, start, store } = setup();
    store.dispatch(
      setPlan({
        ...plan,
        status: "in_progress",
        originalRequest:
          "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
        tasks: [
          {
            id: "salvage-1",
            title: "Address flagged issues",
            description: "Fix every flagged issue.",
            files: [],
            status: "blocked",
            execution: "agent",
            attempts: 1,
            result: "model made no tool call",
          },
          {
            id: "salvage-2",
            title: "Review consolidated findings",
            description: "Review consolidated findings.",
            files: [],
            status: "pending",
            execution: "agent",
            dependencies: ["salvage-1"],
          },
          {
            id: "salvage-3",
            title: "Proceed deployment",
            description: "Deploy the changes.",
            files: [],
            status: "pending",
            execution: "agent",
            dependencies: ["salvage-2"],
          },
        ],
      }),
    );
    const reconciled = reconcileReadOnlySalvagePlan(session().plan!);
    expect(
      reconciled.tasks
        .slice(0, -1)
        .every((task) => task.execution === "research"),
    ).toBe(true);
    expect(reconciled.tasks.at(-1)?.dependencies).toEqual(
      reconciled.tasks.slice(0, -1).map((task) => task.id),
    );
    await start();
    expect(session().plan?.tasks.map((task) => task.title)).toEqual([
      "Review frontend with file evidence",
      "Review backend with file evidence",
      "Review docs with file evidence",
      "Cross-review, challenge, and synthesize findings",
    ]);
    expect(JSON.stringify(session().plan?.tasks)).not.toMatch(
      /Address flagged|Proceed deployment/,
    );
    expect(session().isStreaming).toBe(false);
  });

  it("explicit Resume reruns completed synthesis that disclosed a now completed dependency, ordinary start does not", async () => {
    const stale = synthesisPlan();
    stale.tasks[3] = {
      ...stale.tasks[3],
      status: "completed",
      execution: "agent",
      result:
        "Synthesized frontend and backend; tests blocked. Blocked dependency disclosed.",
    };
    const ordinary = setup();
    ordinary.store.dispatch(setPlan(stale));
    const ordinaryStream = vi.spyOn(ordinary.messenger, "llmStreamChat");
    await ordinary.store.dispatch(startPlanImplementation()).unwrap();
    expect(ordinaryStream).not.toHaveBeenCalled();
    expect(ordinary.session().plan?.tasks[3].result).toContain("tests blocked");
    const resumed = setup();
    resumed.store.dispatch(setPlan(stale));
    await resumed.start();
    expect(resumed.session().plan?.tasks[3].status).toBe("completed");
    expect(resumed.session().plan?.tasks[3].result ?? "").not.toContain(
      "tests blocked",
    );
    expect(resumed.session().plan?.tasks[3].attempts).toBe(3);
    expect(
      resumed
        .session()
        .plan?.tasks.slice(0, 3)
        .map((task) => task.attempts),
    ).toEqual([1, 1, 1]);
  });

  it("Resume reruns only synthesis as read-only agent reusing dependency results", async () => {
    const { request, session, start, store } = setup();
    store.dispatch(setPlan(synthesisPlan()));
    await start();
    const packets = [JSON.stringify(request.mock.calls)];
    const tasks = session().plan!.tasks;
    expect(session().plan?.status).toBe("completed");
    expect(tasks.slice(0, 3).map((task) => task.attempts)).toEqual([1, 1, 1]);
    expect(tasks[3]).toMatchObject({
      execution: "agent",
      status: "completed",
      attempts: 3,
    });
    const joined = packets.join("\n");
    expect(joined).toContain("Frontend claim.");
    expect(joined).toContain("src/frontend.ts:7");
    expect(joined).toContain("Backend finding.");
    expect(joined).toContain(
      "Do not edit files and do not delegate this synthesis",
    );
    expect(joined).not.toContain(
      "Dispatching 1 approved read-only research task",
    );
  });
});
