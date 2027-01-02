import { Tool } from "@akho/contracts";
import { fetchUrlContentTool } from "@akho/contracts/tools/definitions/fetchUrlContent";
import { readSkillTool } from "@akho/contracts/tools/definitions/readSkill";
import { runTerminalCommandTool } from "@akho/contracts/tools/definitions/runTerminalCommand";
import { createPlanTool } from "@akho/contracts/tools/definitions/createPlan";
import { WRITE_CAPABILITIES } from "@akho/contracts/subagents/decompositionPlan";
import { describe, expect, it, vi } from "vitest";
import { MockIdeMessenger } from "../../context/MockIdeMessenger";
import { createMockStore, getEmptyRootState } from "../test/mockStore";
import { buildPlanDocument, createPlanImpl, updatePlanImpl } from "./planImpl";

describe("buildPlanDocument", () => {
  it("creates a draft plan with task IDs and normalized file lists", () => {
    const plan = buildPlanDocument(
      {
        title: "Add plan workflow",
        objective: "Create a structured Plan → Review → Implement flow.",
        summary: "Persist a reviewable task list.",
        tasks: [
          {
            title: "Add types",
            description: "Define session plan data.",
            files: ["shared/index.ts", "backend/util/history.ts"],
          },
        ],
        risks: ["Preserve old session compatibility"],
        test_strategy: ["Run unit tests"],
      },
      123,
    );

    expect(plan).toMatchObject({
      title: "Add plan workflow",
      status: "draft",
      createdAt: 123,
      updatedAt: 123,
      tasks: [
        {
          title: "Add types",
          status: "pending",
          files: ["shared/index.ts", "backend/util/history.ts"],
        },
      ],
      risks: ["Preserve old session compatibility"],
      testStrategy: ["Run unit tests"],
    });
    expect(plan.id).toBeTruthy();
    expect(plan.tasks[0].id).toBeTruthy();
  });

  it("defaults plan tasks to Agent execution and preserves explicit research execution", () => {
    const plan = buildPlanDocument({
      title: "Investigate then implement",
      objective: "Investigate a defect and then fix it.",
      summary: "Separate read-only investigation from implementation.",
      tasks: [
        {
          title: "Trace the defect",
          description: "Find the cause.",
          execution: "research",
        },
        { title: "Fix the defect", description: "Implement the repair." },
      ],
    });
    expect(plan.tasks.map((task) => task.execution)).toEqual([
      "research",
      "agent",
    ]);
  });

  it("validates isolated write capabilities, budget and risk", () => {
    const plan = buildPlanDocument({
      title: "Add worker dispatch",
      objective: "Implement an approved isolated write task.",
      summary:
        "Plan intent remains separate from execution and Apply approvals.",
      tasks: [
        {
          title: "Implement feature",
          description: "Make the scoped change.",
          execution: "write",
          write_capabilities: ["edit_file", "write_file"],
          risk: "high",
          write_budget: {
            context_tokens: 12000,
            tool_calls: 20,
            time_seconds: 300,
            cost_usd: 0.5,
          },
        },
      ],
    });

    expect(plan.tasks[0]).toMatchObject({
      execution: "write",
      writeCapabilities: ["edit_file", "write_file"],
      risk: "high",
      writeBudget: {
        contextTokens: 32768,
        toolCalls: 20,
        timeSeconds: 300,
        costUsd: 0.5,
      },
    });
  });

  it("repairs omitted, duplicate, string, and aliased write metadata", () => {
    const build = (task: object) =>
      buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [{ title: "Write", description: "Implement.", ...task }],
      }).tasks[0];
    expect(build({ execution: "write" })).toMatchObject({
      writeCapabilities: ["edit_file"],
      risk: "normal",
      writeBudget: { contextTokens: 32768, toolCalls: 20, timeSeconds: 300 },
    });
    expect(
      build({
        execution: "write",
        write_capabilities: ["edit_file", "edit_file", "create_new_file"],
        write_budget: { tool_calls: 5 },
      }),
    ).toMatchObject({
      writeCapabilities: ["edit_file", "write_file"],
      writeBudget: { contextTokens: 32768, toolCalls: 5, timeSeconds: 300 },
    });
    expect(build({ write_capabilities: "edit_existing_file" })).toMatchObject({
      execution: "write",
      writeCapabilities: ["edit_file"],
    });
  });

  it("advertises write capabilities from the central registry with defaults", () => {
    const tasks = (createPlanTool.function.parameters as any).properties.tasks
      .items.properties;
    expect(tasks.write_capabilities.items.enum).toEqual([
      ...WRITE_CAPABILITIES,
    ]);
    expect(tasks.write_capabilities).toMatchObject({
      minItems: 1,
      uniqueItems: true,
      default: ["edit_file"],
    });
    expect(tasks.execution.default).toBe("agent");
    expect(createPlanTool.function.description).toContain("not callable tools");
    expect(
      createPlanTool.systemMessageDescription?.exampleArgs?.flat().join(" "),
    ).toContain("write_capabilities");
  });

  it.each([
    [{ write_capabilities: ["run_terminal_command"] }, /write_capabilities/],
    [
      {
        write_capabilities: ["edit_file"],
        write_budget: {
          context_tokens: 0,
          tool_calls: 1,
          time_seconds: 10,
        },
      },
      /context_tokens/,
    ],
    [
      {
        write_capabilities: ["edit_file"],
        write_budget: {
          context_tokens: 1000,
          tool_calls: 1,
          time_seconds: 10,
        },
        risk: "critical",
      },
      /risk/,
    ],
  ])("rejects malformed write metadata %#", (extra, message) => {
    expect(() =>
      buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [
          {
            title: "Write task",
            description: "Implement safely.",
            execution: "write",
            ...extra,
          },
        ],
      }),
    ).toThrow(message);
  });

  it("repairs write metadata on Agent and research tasks to write execution", () => {
    for (const execution of ["agent", "research"]) {
      const plan = buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [
          {
            title: "Task",
            description: "Do the task.",
            execution,
            write_capabilities: ["edit_file"],
          },
        ],
      });
      expect(plan.tasks[0]).toMatchObject({
        execution: "write",
        writeCapabilities: ["edit_file"],
      });
    }
  });

  it("rejects unknown task execution policies", () => {
    expect(() =>
      buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [
          { title: "Task", description: "Description", execution: "custom" },
        ],
      }),
    ).toThrow(/tasks\[0\]\.execution/);
  });

  it("trims and removes blank values from optional string arrays", () => {
    const plan = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks: [
        {
          title: "Task",
          description: "Description",
          files: ["  src/a.ts  ", "", " src/b.ts "],
        },
      ],
      risks: [" risk one ", " "],
      test_strategy: [" run tests ", ""],
    });

    expect(plan.tasks[0].files).toEqual(["src/a.ts", "src/b.ts"]);
    expect(plan.risks).toEqual(["risk one"]);
    expect(plan.testStrategy).toEqual(["run tests"]);
  });

  it("accepts tasks sent as JSON text and explains text it cannot read", () => {
    const build = (tasks: string) =>
      buildPlanDocument({ title: "P", objective: "O", summary: "S", tasks });
    const task = '{"title": "Read", "description": "Read the file"}';
    expect(build(`[${task}]`).tasks[0].title).toBe("Read");
    expect(() => build(`[${task}], ${task}`)).toThrow(
      /"tasks" is not valid JSON/,
    );
  });

  it("reads an optional check and rejects an unusable one", () => {
    const build = (check: unknown) =>
      buildPlanDocument({
        title: "P",
        objective: "O",
        summary: "S",
        tasks: [{ title: "T", description: "D", check }],
      }).tasks[0].check;
    expect(build(undefined)).toBeUndefined();
    expect(build(null)).toBeUndefined();
    expect(build({})).toBeUndefined();
    expect(build({ command: "" })).toBeUndefined();
    expect(build({ command: "   " })).toBeUndefined();
    expect(build({ exit_code: 1 })).toBeUndefined();
    expect(build({ command: " npm test " })).toEqual({
      command: "npm test",
      exitCode: 0,
    });
    expect(build({ command: "grep old src", exit_code: 1 })?.exitCode).toBe(1);
    expect(build("npm test")).toEqual({ command: "npm test", exitCode: 0 });
    expect(() => build({ command: 42 })).toThrow("tasks[0].check.command");
    expect(() => build({ command: "npm test", exit_code: "0" })).toThrow(
      "tasks[0].check.exit_code",
    );
  });

  it.each([undefined, "", "   ", null])(
    "derives the plan title when title is %s",
    (title) => {
      const plan = buildPlanDocument({
        title,
        objective: "Fix the login redirect loop for expired sessions.",
        summary: "Trace the redirect and guard it.",
        tasks: [{ title: "Trace redirect", description: "Find the loop" }],
      });
      expect(plan.title).toBe(
        "Fix the login redirect loop for expired sessions",
      );
    },
  );

  it("derives a bounded title from a markdown heading in the summary", () => {
    const plan = buildPlanDocument({
      objective: "Make Plan mode produce a checklist.",
      summary: "# Add structured plan support\nMore detail follows.",
      tasks: [{ title: "Add types", description: "Define data" }],
    });
    expect(plan.title).toBe("Add structured plan support");
  });

  it("cleans JSON array objective, summary, and task text to plain text", () => {
    const plan = buildPlanDocument({
      title: "Review areas",
      objective: '["Review frontend", "Review backend"]',
      summary: ["Inspect independently", "Consolidate findings"],
      tasks: [
        {
          title: "Frontend",
          description: '["Check cards", "Check plan text"]',
        },
      ],
    } as never);
    expect(plan.objective).toBe("Review frontend Review backend");
    expect(plan.summary).toBe("Inspect independently Consolidate findings");
    expect(plan.tasks[0].description).toBe("Check cards Check plan text");
    expect(plan.objective).not.toContain("[");
  });

  it("preserves an explicit title unchanged", () => {
    const plan = buildPlanDocument({
      title: "My Exact Title",
      objective: "Something else entirely.",
      summary: "Summary.",
      tasks: [{ title: "Task", description: "Do it" }],
    });
    expect(plan.title).toBe("My Exact Title");
  });

  it.each([42, { text: "Title" }, ["Title"], true])(
    "rejects a wrong-type title %s without coercing it",
    (title) => {
      expect(() =>
        buildPlanDocument({
          title,
          objective: "Objective.",
          summary: "Summary.",
          tasks: [{ title: "Task", description: "Do it" }],
        } as any),
      ).toThrow(/"title" must be a non-empty string/);
    },
  );

  it("shows the corrected argument shape when no title can be derived", () => {
    expect(() =>
      buildPlanDocument({
        tasks: [{ description: "No titles anywhere" }],
      } as any),
    ).toThrow(/"title": "Fix login redirect"/);
  });

  it("rejects plans without actionable tasks", () => {
    expect(() =>
      buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [],
      }),
    ).toThrow("at least one task");
  });

  it("repairs small-model task shapes from the exact failed call", () => {
    const plan = buildPlanDocument({
      title: "Parallel Code Review Plan",
      objective: "Review frontend and backend independently.",
      summary: "Two independent tracks.",
      tasks: [
        {
          acceptance_criteria: "Frontend findings are listed.",
          check: "Run oxlint and manually scan for common issues.",
          dependencies: [],
          description: "Frontend agent will read the frontend directory.",
          execution: "agent_frontend",
          files: ["frontend/src/"],
          risk: "Low",
        },
        {
          acceptance_criteria: ["Backend findings are listed."],
          check: "npm test",
          dependencies: ["frontend agent"],
          description: "Backend agent will read the backend directory.",
          execution: "agent_backend",
          risk: "medium",
        },
      ],
    });
    expect(plan.tasks).toMatchObject([
      {
        title: "Frontend agent will read the frontend directory",
        execution: "agent",
        acceptanceCriteria: ["Frontend findings are listed."],
      },
      {
        title: "Backend agent will read the backend directory",
        execution: "agent",
        check: { command: "npm test", exitCode: 0 },
      },
    ]);
    expect(plan.tasks[0].check).toBeUndefined();
  });

  it("normalizes write-labelled review tasks to research workers", () => {
    const plan = buildPlanDocument({
      title: "Review",
      objective: "Review areas",
      summary: "Review",
      tasks: [
        {
          title: "Frontend Code Review",
          description: "Review frontend standards",
          execution: "write",
          write_capabilities: ["edit_file"],
          risk: "normal",
        },
        {
          title: "Create Final Report",
          description: "Create report file",
          execution: "write",
          write_capabilities: ["write_file"],
          risk: "high",
        },
      ],
    });
    expect(plan.tasks[0].execution).toBe("research");
    expect(plan.tasks[0].writeCapabilities).toBeUndefined();
    expect(plan.tasks[1].execution).toBe("write");
  });

  it("repairs truncated nested tasks JSON text", () => {
    const tasks =
      '[{"title":"Frontend","description":"Review frontend","tasks":[{"title":"Backend","description":"Review backend"}]}';
    const plan = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks,
    });
    expect(plan.tasks.map((task) => task.title)).toEqual([
      "Frontend",
      "Backend",
    ]);
  });

  it("repairs truncated tasks cut inside a string or after a colon", () => {
    const cut = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks: '[{"title":"Frontend review","description":"Review the front',
    });
    expect(cut.tasks[0]).toMatchObject({ title: "Frontend review" });
    expect(cut.tasks[0].description).toContain("Review the front");
    const colon = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks:
        '[{"title":"Backend review","description":"Review backend","check":',
    });
    expect(colon.tasks[0].title).toBe("Backend review");
  });

  it("repairs string tasks, nested steps, aliases, risk, acceptance and dependencies", () => {
    const plan = buildPlanDocument({
      tasks: [
        "Review the frontend cards",
        {
          description: "Review backend plan handling",
          execution: "backend_agent",
          risk: "Low",
          acceptance: "Backend findings listed",
          dependencies: ["1"],
          steps: [
            {
              title: "Consolidate findings",
              description: "Merge both reviews",
              execution: "reviewer",
              dependencies: ["Review the frontend cards"],
            },
          ],
        },
        {
          title: "Fix the defect",
          description: "Implement the repair",
          risk: "LOW",
        },
        {
          title: "Inspect logs",
          description: "Read the logs",
          execution: "read-only",
        },
      ],
    } as any);
    expect(plan.title).toBeTruthy();
    expect(plan.objective).toBeTruthy();
    expect(plan.summary).toBeTruthy();
    expect(plan.tasks.map((task) => task.execution)).toEqual([
      "research",
      "research",
      "research",
      "agent",
      "research",
    ]);
    expect(plan.tasks[1].acceptanceCriteria).toEqual([
      "Backend findings listed",
    ]);
    expect(plan.tasks[1].dependencies).toEqual([plan.tasks[0].id]);
    expect(plan.tasks[2].dependencies).toEqual([plan.tasks[0].id]);
    expect(plan.tasks[3].writeCapabilities).toBeUndefined();
  });

  it.each([
    { trailing: [{ title: "Trailing only" }] },
    { trailing: [{}] },
    { trailing: [null] },
    { trailing: [{ title: "Trailing only" }, {}] },
  ])(
    "drops trailing incomplete tasks when a complete task remains %#",
    ({ trailing }) => {
      const plan = buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [
          { title: "Complete", description: "Do the complete task." },
          ...trailing,
        ],
      });
      expect(plan.tasks.map((task) => task.title)).toEqual(["Complete"]);
    },
  );

  it.each([
    '[{"title":"Complete","description":"Do it"},{"title":"Second","desc',
    '[{"title":"Complete","description":"Do it"},{"title":"Second","description"',
    '[{"title":"Complete","description":"Do it"},{"title":"Second",',
  ])(
    "repairs truncation at a dangling final key and drops the incomplete trailing task: %s",
    (tasks) => {
      const plan = buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks,
      });
      expect(plan.tasks.map((task) => task.title)).toEqual(["Complete"]);
    },
  );

  it.each([
    '[{"title":"Only","description":"Do it","check"',
    '[{"title":"Only","description":"Do it","che',
    '[{"title":"Only","description":"Do it","check":',
  ])("repairs a dangling final key after a complete task: %s", (tasks) => {
    const plan = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks,
    });
    expect(plan.tasks).toHaveLength(1);
    expect(plan.tasks[0]).toMatchObject({
      title: "Only",
      description: "Do it",
    });
    expect(plan.tasks[0].check).toBeUndefined();
  });

  it.each([
    [
      { write_capabilities: "edit_file, write_file" },
      ["edit_file", "write_file"],
    ],
    [{ write_capabilities: ["EDIT_FILE"] }, ["edit_file"]],
    [
      { write_capabilities: ["edit-file", "Write File"] },
      ["edit_file", "write_file"],
    ],
    [
      { write_capabilities: "edit-file; delete-file" },
      ["edit_file", "delete_file"],
    ],
    [
      { writeCapabilities: ["edit_file", "write_file"] },
      ["edit_file", "write_file"],
    ],
    [
      { writeCapabilities: "EDIT_FILE, WRITE_FILE" },
      ["edit_file", "write_file"],
    ],
  ])("normalizes write capability variants %#", (extra, expected) => {
    const task = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks: [
        {
          title: "Write",
          description: "Implement.",
          execution: "write",
          ...extra,
        },
      ],
    }).tasks[0];
    expect(task.writeCapabilities).toEqual(expected);
  });

  it.each([
    {
      writeBudget: {
        contextTokens: 40000,
        toolCalls: 5,
        timeSeconds: 60,
        costUsd: 1,
      },
    },
    {
      write_budget: {
        contextTokens: 40000,
        toolCalls: 5,
        timeSeconds: 60,
        costUsd: 1,
      },
    },
    {
      writeBudget: {
        context_tokens: 40000,
        tool_calls: 5,
        time_seconds: 60,
        cost_usd: 1,
      },
    },
  ])("accepts camelCase write budget variants %#", (extra) => {
    const task = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks: [{ title: "Write", description: "Implement.", ...extra }],
    }).tasks[0];
    expect(task.execution).toBe("write");
    expect(task.writeBudget).toMatchObject({
      toolCalls: 5,
      timeSeconds: 60,
      costUsd: 1,
    });
    expect(task.writeBudget?.contextTokens).toBeGreaterThanOrEqual(40000);
  });

  it.each([
    ["low-risk", "low"],
    ["low risk", "low"],
    ["high-risk", "high"],
    ["medium-risk", "normal"],
    ["normal-risk", "normal"],
  ])("normalizes risk prefix %s to %s", (risk, expected) => {
    const task = buildPlanDocument({
      title: "Plan",
      objective: "Objective",
      summary: "Summary",
      tasks: [
        { title: "Write", description: "Implement.", execution: "write", risk },
      ],
    }).tasks[0];
    expect(task.risk).toBe(expected);
  });

  it("rejects incomplete task entries", () => {
    expect(() =>
      buildPlanDocument({
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [{ title: "Missing description" }],
      }),
    ).toThrow("tasks[0].description");
  });
});

const existingPlan = {
  id: "plan-1",
  title: "Test plan",
  objective: "Test objective",
  summary: "Test summary",
  tasks: [
    {
      id: "task-1",
      title: "First task",
      description: "Do the first task",
      files: ["src/one.ts"],
      status: "pending" as const,
    },
    {
      id: "task-2",
      title: "Second task",
      description: "Do the second task",
      files: ["src/two.ts"],
      status: "pending" as const,
    },
  ],
  risks: [],
  testStrategy: [],
  status: "approved" as const,
  createdAt: 1,
  updatedAt: 1,
};

describe("updatePlanImpl", () => {
  it("moves an approved plan into progress when a task starts or completes", async () => {
    const dispatch = vi.fn();
    const result = await updatePlanImpl(
      { task_updates: [{ task_id: "task-1", status: "completed" }] },
      "tool-call",
      {
        getState: () => ({
          config: { config: {} },
          session: { plan: existingPlan },
        }),
        dispatch,
      } as any,
    );

    const updatedPlan = dispatch.mock.calls[0][0].payload;
    expect(updatedPlan.status).toBe("in_progress");
    expect(updatedPlan.tasks[0].status).toBe("completed");
    expect(updatedPlan.tasks[1].status).toBe("pending");
    expect(result.output?.[0]?.content).toContain("Updated 1 task");
  });

  it("rejects unknown task IDs instead of silently reporting success", async () => {
    await expect(
      updatePlanImpl(
        { task_updates: [{ task_id: "missing", status: "completed" }] },
        "tool-call",
        {
          getState: () => ({
            config: { config: {} },
            session: { plan: existingPlan },
          }),
          dispatch: vi.fn(),
        } as any,
      ),
    ).rejects.toThrow("Unknown plan task ID");
  });

  it("rejects duplicate task updates in one request", async () => {
    await expect(
      updatePlanImpl(
        {
          task_updates: [
            { task_id: "task-1", status: "completed" },
            { task_id: "task-1", status: "blocked" },
          ],
        },
        "tool-call",
        {
          getState: () => ({
            config: { config: {} },
            session: { plan: existingPlan },
          }),
          dispatch: vi.fn(),
        } as any,
      ),
    ).rejects.toThrow("only be updated once");
  });
});

describe("createPlanImpl with tools and skills", () => {
  const mcpTool: Tool = {
    ...fetchUrlContentTool,
    uri: "mcp://github/create_issue",
    group: "github",
    function: {
      ...fetchUrlContentTool.function,
      name: "github_create_issue",
      description: "x".repeat(20000),
    },
  };
  const create = async (
    names: { tools?: string[]; skills?: string[] },
    disabled?: string,
  ) => {
    const state = getEmptyRootState();
    state.session.mode = "plan";
    state.config.config.tools = [
      fetchUrlContentTool,
      readSkillTool(),
      mcpTool,
      runTerminalCommandTool,
    ];
    if (disabled) state.ui.toolSettings[disabled] = "disabled";
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responseHandlers["tools/call"] = async ({ toolCall }) =>
      JSON.parse(toolCall.function.arguments).skillName === "review"
        ? { contextItems: [] }
        : { contextItems: [], errorMessage: "Skill was not found" };
    const store = createMockStore(state, ideMessenger);
    const request = vi.spyOn(ideMessenger, "request");
    const run = createPlanImpl(
      {
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [{ title: "Task", description: "Description" }],
        ...names,
      },
      "call-1",
      {
        getState: () => store.getState() as typeof state,
        dispatch: store.dispatch,
        ideMessenger,
      },
    );
    const plan = () => (store.getState() as typeof state).session.plan;
    return { run, plan, request };
  };

  it("keeps known names once and reads nothing else", async () => {
    const { run, plan, request } = await create({
      tools: ["fetch_url_content", "fetch_url_content", "github_create_issue"],
      skills: ["review"],
    });
    await run;
    expect(plan()).toMatchObject({
      tools: ["fetch_url_content", "github_create_issue"],
      skills: ["review"],
    });
    expect(
      request.mock.calls.filter(([type]) => type === "tools/call"),
    ).toHaveLength(1);
  });

  it("accepts Act write tools declared in a Plan without exposing them in Plan", async () => {
    const { run, plan } = await create({ tools: ["run_terminal_command"] });
    await run;
    expect(plan()?.tools).toEqual(["run_terminal_command"]);
  });

  it("adds no fields to a plan that names nothing", async () => {
    const { run, plan, request } = await create({ tools: [], skills: [] });
    await run;
    expect(plan()?.tools).toBeUndefined();
    expect(plan()?.skills).toBeUndefined();
    expect(request.mock.calls.some(([type]) => type === "tools/call")).toBe(
      false,
    );
  });

  it.each([
    [{ tools: ["delete_everything"] }, undefined, /delete_everything/],
    [{ tools: ["fetch_url_content"] }, "fetch_url_content", /disabled/],
    [{ tools: ["github_create_issue"] }, "github_create_issue", /disabled/],
    [{ skills: ["review", "made-up"] }, undefined, /not found/],
    [{ skills: ["review"] }, "read_skill", /Skills are disabled/],
  ])("rejects %j when %s is disabled", async (names, disabled, message) => {
    const { run, plan } = await create(names, disabled);
    await expect(run).rejects.toThrow(message);
    expect(plan()).toBeUndefined();
  });
});

describe("createPlanImpl opens PLAN.md in the center editor", () => {
  it("posts showFile for the written PLAN.md", async () => {
    const state = getEmptyRootState();
    state.session.mode = "plan";
    state.session.workspaceDirectory = "file:///ws";
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responseHandlers["writeManagedPlanFile"] = async () =>
      undefined;
    const store = createMockStore(state, ideMessenger);
    const post = vi.spyOn(ideMessenger, "post");
    await createPlanImpl(
      {
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [{ title: "Task", description: "Description" }],
      },
      "call-open",
      {
        getState: () => store.getState() as typeof state,
        dispatch: store.dispatch,
        ideMessenger,
      },
    );
    const openCalls = post.mock.calls.filter(([type]) => type === "showFile");
    expect(openCalls).toHaveLength(1);
    expect(JSON.stringify(openCalls[0][1])).toContain("PLAN.md");
  });
});

describe("createPlanImpl center tool settings gate", () => {
  const runCreate = async (mode: string, toolModeAccess?: any) => {
    const state = getEmptyRootState();
    state.session.mode = mode as any;
    if (toolModeAccess) state.ui.toolModeAccess = toolModeAccess;
    const ideMessenger = new MockIdeMessenger();
    const store = createMockStore(state, ideMessenger);
    const run = createPlanImpl(
      {
        title: "Plan",
        objective: "Objective",
        summary: "Summary",
        tasks: [{ title: "Task", description: "Description" }],
      },
      "call-gate",
      {
        getState: () => store.getState() as typeof state,
        dispatch: store.dispatch,
        ideMessenger,
      },
    );
    return { run, store, state };
  };

  it("rejects create_plan in Chat by default", async () => {
    const { run } = await runCreate("chat");
    await expect(run).rejects.toThrow(
      /unavailable in chat mode by center tool settings/,
    );
  });

  it("creates a plan in Agent and background by default", async () => {
    for (const mode of ["agent", "background", "plan"]) {
      const { run, store, state } = await runCreate(mode);
      await run;
      expect((store.getState() as typeof state).session.plan?.title).toBe(
        "Plan",
      );
    }
  });

  it("center override changes the execution gate", async () => {
    const denied = await runCreate("agent", { agent: ["read"] });
    await expect(denied.run).rejects.toThrow(
      /unavailable in agent mode by center tool settings/,
    );
    const allowed = await runCreate("chat", { chat: ["read", "write"] });
    await allowed.run;
    expect(
      (allowed.store.getState() as typeof allowed.state).session.plan?.title,
    ).toBe("Plan");
  });
});

describe("createPlanImpl read-only salvage guard", () => {
  const prompt =
    "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.";
  const salvage = {
    title: "Salvage",
    objective: prompt,
    summary: "Small model salvage.",
    tasks: [
      {
        title: "Address flagged issues",
        description: "Fix every flagged issue.",
      },
      {
        title: "Review consolidated findings",
        description: "Review the consolidated findings.",
        dependencies: [1],
      },
      {
        title: "Proceed deployment",
        description: "Deploy the changes.",
        dependencies: [2],
      },
    ],
  };
  const extrasFor = (state: any, store: any, ideMessenger: any) => ({
    getState: () => store.getState() as typeof state,
    dispatch: store.dispatch,
    ideMessenger,
  });

  it("deterministically replaces edit and deployment salvage for the exact read-only prompt", async () => {
    const state = getEmptyRootState();
    state.session.mode = "plan";
    state.session.workspaceDirectory = "/workspace";
    state.session.history = [
      {
        message: { role: "user", content: prompt },
        contextItems: [],
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: prompt }] },
          ],
        },
        mode: "plan",
      },
    ] as any;
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responseHandlers["writeManagedPlanFile"] = async () =>
      undefined;
    const store = createMockStore(state, ideMessenger);
    await createPlanImpl(
      salvage,
      "call-salvage",
      extrasFor(state, store, ideMessenger),
    );
    const plan = (store.getState() as typeof state).session.plan;
    expect(plan?.originalRequest).toBe(prompt);
    expect(plan?.tasks.map((task) => task.title)).toEqual([
      "Review frontend with file evidence",
      "Review backend with file evidence",
      "Review docs with file evidence",
      "Cross-review, challenge, and synthesize findings",
    ]);
    expect(
      plan?.tasks.slice(0, -1).every((task) => task.execution === "research"),
    ).toBe(true);
    expect(plan?.tasks.at(-1)?.execution).toBe("agent");
    expect(plan?.tasks.at(-1)?.dependencies).toEqual(
      plan?.tasks.slice(0, -1).map((task) => task.id),
    );
    expect(JSON.stringify(plan?.tasks)).not.toMatch(
      /Address flagged|Proceed deployment|Deploy the changes/,
    );
  });

  it("fresh Plan prompt does not inherit a persisted blocked plan objective", async () => {
    const state = getEmptyRootState();
    state.session.mode = "plan";
    state.session.workspaceDirectory = "/workspace";
    const oldPrompt =
      "Review tests, docs, config separately, cross-check, consolidate verified findings exact file evidence, do not edit.";
    state.session.plan = {
      id: "c82a3fb4-stale",
      title: "Coordinator fleet plan",
      objective: oldPrompt,
      summary: "Old summary",
      originalRequest: oldPrompt,
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
      risks: [],
      testStrategy: [],
      tasks: [
        {
          id: "old-1",
          title: "Review tests with file evidence",
          description: "Old",
          files: [],
          status: "blocked",
          execution: "research",
          attempts: 4,
          dispatchId: "old-run",
        },
        {
          id: "old-4",
          title: "Cross-review, challenge, and synthesize findings",
          description: "Old",
          files: [],
          status: "pending",
          execution: "agent",
          dependencies: ["old-1"],
        },
      ],
    } as any;
    state.session.history = [
      {
        message: { role: "user", content: oldPrompt },
        contextItems: [],
        mode: "plan",
      },
      {
        message: { role: "user", content: "Act handoff" },
        contextItems: [],
        mode: "agent",
      },
      {
        message: { role: "user", content: prompt },
        contextItems: [],
        mode: "plan",
      },
    ] as any;
    const ideMessenger = new MockIdeMessenger();
    ideMessenger.responseHandlers["writeManagedPlanFile"] = async () =>
      undefined;
    const store = createMockStore(state, ideMessenger);
    await createPlanImpl(
      salvage,
      "call-fresh",
      extrasFor(state, store, ideMessenger),
    );
    const plan = (store.getState() as typeof state).session.plan;
    expect(plan?.id).not.toBe("c82a3fb4-stale");
    expect(plan?.originalRequest).toBe(prompt);
    expect(plan?.objective).toBe(prompt);
    expect(plan?.tasks.map((task) => task.title)).toEqual([
      "Review frontend with file evidence",
      "Review backend with file evidence",
      "Review docs with file evidence",
      "Cross-review, challenge, and synthesize findings",
    ]);
    expect(
      plan?.tasks.every((task) => task.status === "pending" && !task.attempts),
    ).toBe(true);
  });

  it("never replaces the executing plan from a synthesis task session", async () => {
    const state = getEmptyRootState();
    state.session.mode = "agent";
    state.session.workspaceDirectory = "/workspace";
    state.session.plan = {
      id: "executing-plan",
      title: "Coordinator fleet plan",
      objective: prompt,
      summary: "Research then synthesis.",
      originalRequest: prompt,
      status: "in_progress",
      currentTaskId: "task-4",
      createdAt: 1,
      updatedAt: 1,
      risks: [],
      testStrategy: [],
      tasks: [
        {
          id: "task-1",
          title: "Review frontend with file evidence",
          description: "Review frontend.",
          files: [],
          status: "completed",
          execution: "research",
          result: "Frontend evidence.",
        },
        {
          id: "task-4",
          title: "Cross-review, challenge, and synthesize findings",
          description: "Synthesize dependency results. Do not edit files.",
          files: [],
          status: "in_progress",
          execution: "agent",
          dependencies: ["task-1"],
        },
      ],
    } as any;
    const ideMessenger = new MockIdeMessenger();
    const store = createMockStore(state, ideMessenger);
    await expect(
      createPlanImpl(
        salvage,
        "call-synthesis",
        extrasFor(state, store, ideMessenger),
      ),
    ).rejects.toThrow(/current plan task/);
    const plan = (store.getState() as typeof state).session.plan;
    expect(plan?.id).toBe("executing-plan");
    expect(plan?.tasks.map((task) => task.id)).toEqual(["task-1", "task-4"]);
    expect(plan?.tasks[0].result).toBe("Frontend evidence.");
  });

  it("never replaces a dispatched plan from coordinator continuation with same objective", async () => {
    const state = getEmptyRootState();
    state.session.mode = "agent";
    state.session.workspaceDirectory = "/workspace";
    state.session.plan = {
      id: "existing-plan",
      title: "Coordinator fleet plan",
      objective: prompt,
      summary: "Research then synthesis.",
      originalRequest: prompt,
      status: "in_progress",
      createdAt: 1,
      updatedAt: 1,
      risks: [],
      testStrategy: [],
      tasks: [
        {
          id: "task-1",
          title: "Review frontend with file evidence",
          description: "Review frontend.",
          files: [],
          status: "completed",
          execution: "research",
          attempts: 1,
          dispatchId: "run-1",
          result: "Frontend evidence.",
        },
        {
          id: "task-2",
          title: "Review backend with file evidence",
          description: "Review backend.",
          files: [],
          status: "blocked",
          execution: "research",
          attempts: 1,
          dispatchId: "run-1",
          result: "Backend unverified evidence.",
        },
        {
          id: "task-4",
          title: "Cross-review, challenge, and synthesize findings",
          description: "Synthesize dependency results. Do not edit files.",
          files: [],
          status: "pending",
          execution: "agent",
          dependencies: ["task-1", "task-2"],
        },
      ],
    } as any;
    state.session.history = [
      {
        message: { role: "user", content: prompt },
        contextItems: [],
        mode: "agent",
      },
    ] as any;
    const ideMessenger = new MockIdeMessenger();
    const store = createMockStore(state, ideMessenger);
    await expect(
      createPlanImpl(
        salvage,
        "call-coordinator",
        extrasFor(state, store, ideMessenger),
      ),
    ).rejects.toThrow(/existing plan|synthesis/i);
    expect((store.getState() as typeof state).session.plan?.id).toBe(
      "existing-plan",
    );
  });
});
