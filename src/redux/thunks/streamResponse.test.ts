import { JSONContent } from "@tiptap/core";
import {
  AssistantChatMessage,
  ChatMessage,
  InputModifiers,
  PromptLog,
} from "@akho/contracts";
import { describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import {
  resolveWebSearchQuery,
  streamNormalInput,
  WEB_SEARCH_GROUNDING_INSTRUCTION,
} from "./streamNormalInput";
import { resolveToolAuthorization } from "@akho/contracts/tools/permissions/permissionModes";
import { streamResponseThunk } from "./streamResponse";

// Mock external dependencies only - let selectors run naturally
// Removed: modelSupportsNativeTools - let it run naturally

// Removed: addSystemMessageToolsToSystemMessage - let it run naturally

// Mock system message construction to keep test readable
vi.mock("../util/getBaseSystemMessage", () => ({
  getBaseSystemMessage: vi.fn(),
}));

import { getBaseSystemMessage } from "../util/getBaseSystemMessage";

// Removed: shouldAutoEnableSystemMessageTools - let it run naturally

vi.mock("uuid", () => ({
  v4: vi.fn(() => "mock-uuid-123"),
}));

vi.mock(
  "../../components/mainInput/TipTapEditor/utils/resolveEditorContent",
  () => ({
    resolveEditorContent: vi.fn(),
  }),
);

import { ModelDescription } from "@akho/contracts";
import { serializeTool } from "@akho/contracts/tools";
import {
  callMcpToolTool,
  grepSearchTool,
  lsTool,
  searchWebTool,
} from "@akho/contracts/tools/definitions";
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";
import { RootState } from "../store";

const mockGetBaseSystemMessage = vi.mocked(getBaseSystemMessage);

const mockResolveEditorContent = vi.mocked(resolveEditorContent);

const mockClaudeModel: ModelDescription = {
  title: "Claude 3.5 Sonnet",
  model: "claude-3-5-sonnet-20241022",
  provider: "anthropic",
  underlyingProviderName: "anthropic",
  completionOptions: { reasoningBudgetTokens: 2048 },
  capabilities: { tools: true, uploadImage: true },
};

// Mock editor state (what user types in the input)
const mockEditorState: JSONContent = {
  type: "doc",
  content: [
    {
      type: "paragraph",
      content: [{ type: "text", text: "Hello, please help me with this code" }],
    },
  ],
};

// Mock input modifiers (codebase context, etc.)
const mockModifiers: InputModifiers = {};

export function getRootStateWithClaude(): RootState {
  const state = getEmptyRootState();
  return {
    ...state,
    config: {
      ...state.config,
      config: {
        ...state.config.config,
        ui: {
          ...state.config.config.ui,
          planSwitchPreference: "never" as const,
        },
        selectedModelByRole: {
          ...state.config.config.selectedModelByRole,
          chat: mockClaudeModel,
        },
      },
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // Default mock for resolveEditorContent (can be overridden in individual tests)
  mockResolveEditorContent.mockResolvedValue({
    selectedContextItems: [],
    selectedCode: [],
    content: "Hello, please help me with this code",
  });

  // Mock getBaseSystemMessage to return simple system message for readable tests
  mockGetBaseSystemMessage.mockReturnValue("You are a helpful assistant.");
});

describe("sender tool authorization contract", () => {
  it("resolves mode access and effective tools from central settings", () => {
    const auth = resolveToolAuthorization({
      sessionId: "s1",
      permissionMode: "autonomous",
      autonomousOptInSessionId: "s1",
      toolSettings: { delegate_research: "disabled" },
      permissionRules: [
        {
          id: "1",
          toolName: "delegate_research",
          decision: "deny",
          createdAt: 1,
        },
        { id: "2", toolName: "read_file", decision: "allow", createdAt: 1 },
      ],
      toolModeAccess: { chat: ["read", "write"] },
      requestTools: [{ function: { name: "read_file" } }] as any,
    });
    expect(auth.permissionMode).toBe("autonomous");
    expect(auth.autonomousOptedIn).toBe(true);
    expect(auth.delegateResearchPolicy).toBe("disabled");
    expect(auth.permissionRules.map((r: any) => r.id)).toEqual(["1", "2"]);
    expect(auth.toolPolicies).toEqual({ delegate_research: "disabled" });
    expect(auth.toolModeAccess.chat).toEqual(["read", "write"]);
    expect(auth.toolModeAccess.plan).toEqual(["read", "artifact"]);
    expect(auth.effectiveTools).toEqual(["read_file"]);
  });
  it("selected Autonomous mode opts in every session", () => {
    const auth = resolveToolAuthorization({
      sessionId: "s1",
      permissionMode: "autonomous",
      autonomousOptInSessionId: "other",
      toolSettings: {},
      permissionRules: [],
      toolModeAccess: {},
      requestTools: [],
    });
    expect(auth.autonomousOptedIn).toBe(true);
    expect(auth.delegateResearchPolicy).toBe("allowedWithPermission");
    expect(auth.toolModeAccess.chat).toEqual(["read"]);
  });
});

describe("streamResponseThunk", () => {
  it("marks only plain composer submissions for memory capture", async () => {
    for (const [enabled, fromComposer, attachment, capture] of [
      [false, true, undefined, false],
      [true, true, undefined, true],
      [true, false, undefined, false],
      [true, true, "image", false],
      [true, true, "promptBlock", false],
      [true, true, "codeBlock", false],
    ] as const) {
      const state = getRootStateWithClaude();
      state.ui.memoryEnabled = enabled;
      const store = createMockStore(state);
      const request = vi.spyOn(store.mockIdeMessenger, "request");
      const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
      const editorState = structuredClone(mockEditorState);
      if (attachment) editorState.content!.push({ type: attachment });
      await store.dispatch(
        streamResponseThunk({
          editorState,
          modifiers: { ...mockModifiers, fromComposer },
        }) as any,
      );
      const compiled = request.mock.calls.find(
        ([name]) => name === "llm/compileChat",
      );
      expect(compiled).toBeDefined();
      const expected = capture
        ? mockEditorState.content![0].content![0].text
        : undefined;
      expect((compiled![1] as { composerText?: string }).composerText).toBe(
        expected,
      );
      expect(stream.mock.calls[0][0].composerText).toBe(expected);
    }
  });

  it("simple single-step request stays single with no notice", async () => {
    const state = getRootStateWithClaude();
    state.session.mode = "agent";
    state.config.config.ui = {
      ...state.config.config.ui,
      planSwitchPreference: "ask",
      suggestPlan: true,
    };
    const store = createMockStore(state);
    store.mockIdeMessenger.responses["llm/complete"] = JSON.stringify({
      schemaVersion: 1,
      band: "single_step",
      estimatedSteps: 1,
      independentSubtasks: 0,
      dependencyDepth: 1,
      ambiguity: "low",
      risk: "low",
      contextPressure: "low",
      needsInvestigation: false,
      splitRecommended: false,
      planRecommended: false,
      explicitPlanRequest: false,
      confidence: 0.95,
      rationale: "One contained operation.",
      subtaskOutline: [],
    });

    await store.dispatch(
      streamResponseThunk({
        editorState: mockEditorState,
        modifiers: mockModifiers,
      }) as any,
    );

    expect(
      store
        .getActions()
        .some(
          (action: any) =>
            action.type === "session/setUserNotice" && action.payload,
        ),
    ).toBe(false);
    expect((store.getState() as RootState).session.mode).toBe("agent");
    expect((store.getState() as RootState).session.userNotice).toBeUndefined();
    expect((store.getState() as RootState).session.userNotices).toEqual([]);
  });

  it("simple prompt with invalid assessment stays single with no notice", async () => {
    const state = getRootStateWithClaude();
    state.session.mode = "agent";
    state.config.config.ui = {
      ...state.config.config.ui,
      planSwitchPreference: "ask",
      suggestPlan: true,
    };
    const store = createMockStore(state);
    store.mockIdeMessenger.responses["llm/complete"] = "4";
    mockResolveEditorContent.mockResolvedValue({
      selectedContextItems: [],
      selectedCode: [],
      content: "What is 2+2? Answer with just the number.",
    });
    const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    await store.dispatch(
      streamResponseThunk({
        editorState: {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                {
                  type: "text",
                  text: "What is 2+2? Answer with just the number.",
                },
              ],
            },
          ],
        },
        modifiers: mockModifiers,
      }) as any,
    );
    expect((store.getState() as RootState).session.mode).toBe("agent");
    expect(stream.mock.calls[0][0].mode).toBe("agent");
    expect(stream.mock.calls[0][0].sessionId).toBe(state.session.id);
    expect(
      stream.mock.calls[0][0].toolAuthorization?.effectiveTools,
    ).toBeDefined();
    expect(
      (store.getState() as RootState).session.planAssessment,
    ).toBeUndefined();
    expect((store.getState() as RootState).session.userNotice).toBeUndefined();
    expect((store.getState() as RootState).session.userNotices).toEqual([]);
  });

  it("complex prompt with invalid assessment creates collective plan first and auto executes", async () => {
    const state = getRootStateWithClaude();
    state.session.mode = "agent";
    state.session.workspaceDirectory = "/workspace";
    state.config.config.ui = {
      ...state.config.config.ui,
      planSwitchPreference: "always",
      suggestPlan: true,
    };
    const store = createMockStore(state);
    store.mockIdeMessenger.responses["llm/complete"] = "not json";
    store.mockIdeMessenger.responses.writeFile = undefined;
    const content =
      "Review the frontend, backend, tests, and docs separately. Consolidate a prioritized report.";
    mockResolveEditorContent.mockResolvedValue({
      selectedContextItems: [],
      selectedCode: [],
      content,
    });
    const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    const request = vi.spyOn(store.mockIdeMessenger, "request");
    await store.dispatch(
      streamResponseThunk({
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: content }] },
          ],
        },
        modifiers: mockModifiers,
      }) as any,
    );
    const session = (store.getState() as RootState).session;
    expect(session.mode).toBe("agent");
    expect(session.isStreaming).toBe(false);
    expect(stream).not.toHaveBeenCalled();
    expect(session.plan?.status).toBe("draft");
    expect(session.plan?.planningSessionId).toBe(state.session.id);
    expect(session.plan?.currentTaskId).toBeUndefined();
    expect(session.plan?.objective.length).toBeLessThanOrEqual(600);
    expect(session.plan?.summary).toBeTruthy();
    expect(session.plan?.markdownPath).toContain("PLAN.md");
    const tasks = session.plan!.tasks;
    expect(tasks.length).toBeGreaterThanOrEqual(3);
    expect(
      tasks.slice(0, -1).every((task) => task.execution === "research"),
    ).toBe(true);
    expect(tasks.at(-1)?.dependencies).toEqual([
      ...new Set(tasks.slice(0, -1).map((task) => task.id)),
    ]);
    const write = request.mock.calls.find(
      ([name]) => name === "writeManagedPlanFile",
    );
    expect(write?.[1]).toMatchObject({
      path: expect.stringContaining("PLAN.md"),
    });
    expect((write?.[1] as any).contents).toContain(tasks[0].title);
    const notices = store
      .getActions()
      .filter(
        (action: any) =>
          action.type === "session/setUserNotice" && action.payload,
      )
      .map((action: any) => action.payload.message);
    expect(notices.some((message: string) => message.includes("PLAN.md"))).toBe(
      true,
    );
    expect(
      notices.some((message: string) =>
        message.includes("Complexity assessment"),
      ),
    ).toBe(false);
  });

  it("Plan mode multi-area review creates PLAN.md first without a model stream", async () => {
    const state = getRootStateWithClaude();
    state.session.mode = "plan";
    state.session.workspaceDirectory = "/workspace";
    const store = createMockStore(state);
    store.mockIdeMessenger.responses.writeFile = undefined;
    const content =
      "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.";
    mockResolveEditorContent.mockResolvedValue({
      selectedContextItems: [],
      selectedCode: [],
      content,
    });
    const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    const request = vi.spyOn(store.mockIdeMessenger, "request");
    await store.dispatch(
      streamResponseThunk({
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: content }] },
          ],
        },
        modifiers: mockModifiers,
      }) as any,
    );
    const session = (store.getState() as RootState).session;
    expect(stream).not.toHaveBeenCalled();
    expect(request.mock.calls.some(([name]) => name === "llm/complete")).toBe(
      false,
    );
    expect(session.plan?.status).toBe("draft");
    expect(session.plan?.markdownPath).toContain("PLAN.md");
    expect(session.plan?.tasks.map((task) => task.title)).toEqual([
      "Review frontend with file evidence",
      "Review backend with file evidence",
      "Review docs with file evidence",
      "Cross-review, challenge, and synthesize findings",
    ]);
    expect(
      session.plan?.tasks
        .slice(0, -1)
        .every((task) => task.execution === "research"),
    ).toBe(true);
    expect(session.plan?.tasks.at(-1)?.execution).toBe("agent");
    expect(session.plan?.tasks.at(-1)?.description).toContain(
      "Do not edit files",
    );
    const write = request.mock.calls.find(
      ([name]) => name === "writeManagedPlanFile",
    );
    expect((write?.[1] as any).contents).toContain(
      "Review frontend with file evidence",
    );
    expect((write?.[1] as any).contents).not.toContain("contextBudget");
  });

  it("fresh Plan prompt replaces a persisted blocked plan instead of reusing it", async () => {
    const state = getRootStateWithClaude();
    state.session.mode = "plan";
    state.session.workspaceDirectory = "/workspace";
    state.session.plan = {
      id: "c82a3fb4-stale",
      title: "Coordinator fleet plan",
      objective: "Old objective",
      summary: "Old summary",
      originalRequest: "Review old areas separately, consolidate, do not edit.",
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
      planningSessionId: state.session.id,
      markdownPath: "/workspace/.continue/plans/c82a3fb4-stale/PLAN.md",
      tasks: [
        {
          id: "old-1",
          title: "Review frontend with file evidence",
          description: "Old",
          files: [],
          status: "blocked",
          execution: "research",
          attempts: 4,
          dispatchId: "old-run",
          result: "invalid typed snapshot",
        },
        {
          id: "old-2",
          title: "Review backend with file evidence",
          description: "Old",
          files: [],
          status: "blocked",
          execution: "research",
          attempts: 4,
          dispatchId: "old-run",
          result: "partial notice",
        },
        {
          id: "old-3",
          title: "Review docs with file evidence",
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
          dependencies: ["old-1", "old-2", "old-3"],
        },
      ],
      risks: [],
      testStrategy: [],
    } as never;
    const store = createMockStore(state);
    store.mockIdeMessenger.responses.writeFile = undefined;
    const content =
      "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.";
    mockResolveEditorContent.mockResolvedValue({
      selectedContextItems: [],
      selectedCode: [],
      content,
    });
    const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    await store.dispatch(
      streamResponseThunk({
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: content }] },
          ],
        },
        modifiers: mockModifiers,
      }) as any,
    );
    const session = (store.getState() as RootState).session;
    expect(stream).not.toHaveBeenCalled();
    expect(session.plan?.id).not.toBe("c82a3fb4-stale");
    expect(session.plan?.originalRequest).toBe(content);
    expect(session.plan?.objective).toBe(content);
    expect(session.plan?.tasks).toHaveLength(4);
    expect(
      session.plan?.tasks.every(
        (task) =>
          task.status === "pending" &&
          !task.attempts &&
          !task.dispatchId &&
          !task.result,
      ),
    ).toBe(true);
    expect(session.plan?.tasks.some((task) => task.id.startsWith("old-"))).toBe(
      false,
    );
    expect(session.plan?.markdownPath).not.toContain("c82a3fb4-stale");
  });

  it("hidden internal task packet never replaces a blocked plan", async () => {
    const state = getRootStateWithClaude();
    state.session.mode = "plan";
    state.session.workspaceDirectory = "/workspace";
    state.session.plan = {
      id: "executing-stale",
      title: "Coordinator fleet plan",
      objective: "Old objective",
      summary: "Old summary",
      status: "approved",
      createdAt: 1,
      updatedAt: 1,
      tasks: [
        {
          id: "old-1",
          title: "Review frontend with file evidence",
          description: "Old",
          files: [],
          status: "blocked",
          execution: "research",
          attempts: 4,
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
      risks: [],
      testStrategy: [],
    } as never;
    const store = createMockStore(state);
    const content =
      "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.";
    mockResolveEditorContent.mockResolvedValue({
      selectedContextItems: [],
      selectedCode: [],
      content,
    });
    const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    await store.dispatch(
      streamResponseThunk({
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: content }] },
          ],
        },
        modifiers: mockModifiers,
        hiddenFromDisplay: true,
      }) as any,
    );
    expect(stream).toHaveBeenCalled();
    expect((store.getState() as RootState).session.plan?.id).toBe(
      "executing-stale",
    );
  });

  it.each([
    [
      "valid single_step multi-area separately cross-check consolidate creates collective plan first",
      "Review the frontend, backend, tests, and docs separately. Cross-check the findings and consolidate a prioritized report.",
      "agent",
      "PLAN.md",
    ],
    [
      "explicit plan-only multi-area valid single_step creates plan and starts no workers",
      "Create a plan only: review the frontend, backend, tests, and docs separately, cross-check, and consolidate. Wait for my approval.",
      "plan",
      "plan only",
    ],
  ] as const)("%s", async (_name, content, expectedMode, noticePart) => {
    const state = getRootStateWithClaude();
    state.session.mode = "agent";
    state.session.workspaceDirectory = "/workspace";
    state.config.config.ui = {
      ...state.config.config.ui,
      planSwitchPreference: "always",
      suggestPlan: true,
    };
    const store = createMockStore(state);
    store.mockIdeMessenger.responses.writeFile = undefined;
    store.mockIdeMessenger.responses["llm/complete"] = JSON.stringify({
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
      confidence: 0.95,
      rationale: "One contained operation.",
      subtaskOutline: [],
    });
    mockResolveEditorContent.mockResolvedValue({
      selectedContextItems: [],
      selectedCode: [],
      content,
    });
    const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    await store.dispatch(
      streamResponseThunk({
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: content }] },
          ],
        },
        modifiers: mockModifiers,
      }) as any,
    );
    const session = (store.getState() as RootState).session;
    expect(session.mode).toBe(expectedMode);
    expect(stream).not.toHaveBeenCalled();
    expect(session.plan?.status).toBe("draft");
    expect(session.plan?.markdownPath).toContain("PLAN.md");
    expect(session.plan?.tasks.slice(0, -1).map((task) => task.title)).toEqual([
      "Review frontend with file evidence",
      "Review backend with file evidence",
      "Review tests with file evidence",
      "Review docs with file evidence",
    ]);
    expect(
      session.plan?.tasks
        .slice(0, -1)
        .every((task) => task.execution === "research"),
    ).toBe(true);
    expect(session.plan?.tasks.at(-1)?.title).toContain("Cross-review");
    const notices = store
      .getActions()
      .filter(
        (action: any) =>
          action.type === "session/setUserNotice" && action.payload,
      )
      .map((action: any) => action.payload.message);
    expect(
      notices.some((message: string) => message.includes(noticePart)),
    ).toBe(true);
  });

  it("complex valid assessment decomposes before any coordinator exploration", async () => {
    const state = getRootStateWithClaude();
    state.session.mode = "agent";
    state.session.workspaceDirectory = "/workspace";
    state.config.config.ui = {
      ...state.config.config.ui,
      planSwitchPreference: "always",
      suggestPlan: true,
    };
    const store = createMockStore(state);
    store.mockIdeMessenger.responses.writeFile = undefined;
    store.mockIdeMessenger.responses["llm/complete"] = JSON.stringify({
      schemaVersion: 1,
      band: "complex",
      estimatedSteps: 8,
      independentSubtasks: 2,
      dependencyDepth: 3,
      ambiguity: "medium",
      risk: "medium",
      contextPressure: "medium",
      needsInvestigation: true,
      splitRecommended: true,
      planRecommended: true,
      explicitPlanRequest: false,
      confidence: 0.9,
      rationale: "Two independent areas plus synthesis.",
      subtaskOutline: ["Inspect the scheduler", "Inspect the terminal"],
    });
    const content =
      "Fix the scheduler and terminal interaction across the app, verify with tests, and explain the result. " +
      "Keep every existing behavior intact. ".repeat(30);
    mockResolveEditorContent.mockResolvedValue({
      selectedContextItems: [],
      selectedCode: [],
      content,
    });
    const stream = vi.spyOn(store.mockIdeMessenger, "llmStreamChat");
    await store.dispatch(
      streamResponseThunk({
        editorState: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: content }] },
          ],
        },
        modifiers: mockModifiers,
      }) as any,
    );
    const session = (store.getState() as RootState).session;
    expect(session.mode).toBe("agent");
    expect(stream).not.toHaveBeenCalled();
    expect(session.plan?.objective.length).toBeLessThanOrEqual(600);
    expect(session.plan?.originalRequest).toBe(content);
    expect(session.plan?.tasks.map((task) => task.title)).toEqual([
      "Inspect the scheduler",
      "Inspect the terminal",
      "Cross-review, challenge, and synthesize findings",
    ]);
    expect(session.plan?.tasks.at(-1)?.execution).toBe("agent");
    expect(session.plan?.tasks.at(-1)?.dependencies).toEqual([
      session.plan?.tasks[0].id,
    ]);
  });

  it.each([
    ["Who played yesterday?", true, true],
    ["Football matches in Germany last week", true, true],
    ["Who played yesterday?", false, false],
    ["Show yesterday's commits", true, false],
    ["Answer offline: who played yesterday?", true, false],
  ] as const)(
    "web reminder for %s (enabled: %s)",
    async (content, enabled, expected) => {
      const state = getRootStateWithClaude();
      state.session.mode = "chat";
      state.session.history = [
        { message: { id: "1", role: "user", content }, contextItems: [] },
        {
          message: { id: "2", role: "assistant", content: "" },
          contextItems: [],
        },
      ];
      state.config.config.tools = [serializeTool(searchWebTool)];
      if (!enabled) state.ui.toolSettings.search_web = "disabled";
      const store = createMockStore(state);
      const request = vi.spyOn(store.mockIdeMessenger, "request");
      await store.dispatch(streamNormalInput({}) as any);
      const compiled = request.mock.calls.find(
        ([name]) => name === "llm/compileChat",
      )?.[1] as { messages: ChatMessage[] };
      const last = compiled.messages.at(-1)!;
      expect(last.content[0]).toEqual({ type: "text", text: content });
      expect(JSON.stringify(last.content).includes("search_web")).toBe(
        expected,
      );
      const toolCalls = (store.getState() as RootState).session.history.flatMap(
        (item) => item.toolCallStates ?? [],
      );
      expect(
        toolCalls.some((call) => call.toolCall.function.name === "search_web"),
      ).toBe(expected);
      expect(state.session.history[0].message.content).toBe(content);
    },
  );

  it("loop accounting timeout safe-stops with no next model turn", async () => {
    const state = getRootStateWithClaude();
    state.session.id = "session-loop-timeout";
    state.session.mode = "agent";
    state.session.history = [
      {
        message: { id: "1", role: "user", content: "Use the MCP tool" },
        contextItems: [],
      },
      {
        message: { id: "2", role: "assistant", content: "" },
        contextItems: [],
      },
    ];
    const targetTool = {
      type: "function" as const,
      function: {
        name: "workspace-tools_read_file",
        parameters: { type: "object" },
      },
      displayTitle: "read_file",
      readonly: false,
      uri: "mcp://workspace-tools/read_file",
      group: "workspace-tools",
    };
    state.config.config.tools = [
      serializeTool(callMcpToolTool),
      targetTool as any,
    ];
    const store = createMockStore(state);
    const request = vi.fn((method: string, params: any) => {
      if (method === "mcp/recordLoopFailure") {
        return new Promise(() => {});
      }
      if (method === "llm/compileChat") {
        return Promise.resolve({
          status: "success",
          content: {
            compiledChatMessages: params.messages,
            didPrune: false,
            contextPercentage: 0.5,
          },
        });
      }
      return Promise.resolve({ status: "success", content: params });
    });
    store.mockIdeMessenger.request = request as any;
    async function* toolCallStream(): AsyncGenerator<ChatMessage[], PromptLog> {
      yield [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tool-call-loop",
              type: "function",
              function: {
                name: "call_mcp_tool",
                arguments: JSON.stringify({
                  server_id: "workspace-tools",
                  tool_name: "unknown_tool",
                  arguments: {},
                }),
              },
            },
          ],
        } as any,
      ];
      return {
        prompt: "Use the MCP tool",
        completion: "",
        modelProvider: "anthropic",
        modelTitle: "Claude 3.5 Sonnet",
      };
    }
    const streamChat = vi.fn(() => toolCallStream());
    store.mockIdeMessenger.llmStreamChat = streamChat as any;
    await store.dispatch(streamNormalInput({}) as any);
    expect(streamChat).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "mcp/recordLoopFailure",
      expect.objectContaining({ classification: "TOOL_NOT_FOUND" }),
    );
    const actions = store.getActions();
    expect(
      actions.some(
        (action: any) =>
          action.type === "session/setUserNotice" &&
          JSON.stringify(action.payload).includes("MCP failure loop stopped"),
      ),
    ).toBe(true);
    expect(
      actions.some(
        (action: any) =>
          action.type === "session/updateToolCallOutput" &&
          JSON.stringify(action.payload).includes("accounting unavailable"),
      ),
    ).toBe(true);
    expect((store.getState() as any).session.isStreaming).toBe(false);
  });

  const droppedStore = (turns: Array<Array<Record<string, unknown>>>) => {
    const state = getRootStateWithClaude();
    state.session.id = "session-dropped";
    state.session.mode = "agent";
    state.session.history = [
      {
        message: { id: "1", role: "user", content: "Use a tool" },
        contextItems: [],
      },
      {
        message: { id: "2", role: "assistant", content: "" },
        contextItems: [],
      },
    ];
    const targetTool = {
      type: "function" as const,
      function: {
        name: "workspace-tools_read_file",
        parameters: { type: "object" },
      },
      displayTitle: "read_file",
      readonly: false,
      uri: "mcp://workspace-tools/read_file",
      group: "workspace-tools",
    };
    state.config.config.tools = [
      serializeTool(callMcpToolTool),
      serializeTool(lsTool),
      targetTool as any,
    ];
    const store = createMockStore(state);
    const request = vi.fn((method: string, params: any) => {
      if (method === "llm/compileChat") {
        return Promise.resolve({
          status: "success",
          content: {
            compiledChatMessages: params.messages,
            didPrune: false,
            contextPercentage: 0.5,
          },
        });
      }
      if (method === "mcp/recordLoopFailure") {
        return Promise.resolve({
          status: "success",
          content: {
            status: "counted",
            loop: {
              consecutiveFailures: 1,
              identicalFailures: 1,
              failureSequence: ["PARSE_FAILED"],
            },
          },
        });
      }
      return Promise.resolve({ status: "success", content: params });
    });
    store.mockIdeMessenger.request = request as any;
    let turn = 0;
    const streamChat = vi.fn(() => {
      const messages = turns[Math.min(turn++, turns.length - 1)];
      async function* gen(): AsyncGenerator<ChatMessage[], PromptLog> {
        for (const message of messages) {
          yield [message as any];
        }
        return {
          prompt: "Use a tool",
          completion: "",
          modelProvider: "anthropic",
          modelTitle: "Claude 3.5 Sonnet",
        };
      }
      return gen();
    });
    store.mockIdeMessenger.llmStreamChat = streamChat as any;
    return { store, request, streamChat };
  };
  const missingEndArg =
    "TOOL_NAME: call_mcp_tool\nBEGIN_ARG: server_id\nworkspace-tools\nEND_ARG\nBEGIN_ARG: tool_name\nread_file";

  it("dropped MCP call gets correction feedback, corrected call uses normal approval, ledger recorded", async () => {
    const { store, request, streamChat } = droppedStore([
      [{ role: "assistant", content: missingEndArg }],
      [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "corrected-call",
              type: "function",
              function: {
                name: "call_mcp_tool",
                arguments: JSON.stringify({
                  server_id: "workspace-tools",
                  tool_name: "read_file",
                  arguments: { filepath: "a.txt" },
                }),
              },
            },
          ],
        },
      ],
    ]);
    await store.dispatch(streamNormalInput({}) as any);
    expect(streamChat).toHaveBeenCalledTimes(2);
    const compiled = request.mock.calls.filter(
      ([name]) => name === "llm/compileChat",
    );
    expect(JSON.stringify(compiled[1][1])).toContain(
      "native structured tool call",
    );
    expect(request).toHaveBeenCalledWith(
      "diagnostics/recordMcpToolFailure",
      expect.objectContaining({
        classification: "PARSE_FAILED",
        detailCode: "missing-end-arg",
        serverId: "workspace-tools",
      }),
    );
    expect(request).toHaveBeenCalledWith(
      "mcp/recordLoopFailure",
      expect.objectContaining({ classification: "PARSE_FAILED" }),
    );
    const calls = (store.getState() as any).session.history.flatMap(
      (item: any) => item.toolCallStates ?? [],
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].status).not.toBe("done");
    expect(request.mock.calls.some(([name]) => name === "tools/call")).toBe(
      false,
    );
  });

  it("repeated dropped fingerprint stops cleanly with visible summary and no extra turn", async () => {
    const { store, streamChat } = droppedStore([
      [{ role: "assistant", content: missingEndArg }],
      [{ role: "assistant", content: missingEndArg }],
      [{ role: "assistant", content: "should not run" }],
    ]);
    await store.dispatch(streamNormalInput({}) as any);
    expect(streamChat).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(store.getActions())).toContain(
      "same malformed call was repeated",
    );
    expect((store.getState() as any).session.isStreaming).toBe(false);
  });

  it("parse feedback cap of two stops on a third distinct drop", async () => {
    const { store, streamChat } = droppedStore([
      [{ role: "assistant", content: missingEndArg }],
      [
        {
          role: "assistant",
          content:
            "TOOL_NAME: not_a_tool\nBEGIN_ARG: server_id\nworkspace-tools\nEND_ARG",
        },
      ],
      [
        {
          role: "assistant",
          content:
            "TOOL_NAME: call_mcp_tool\nBEGIN_ARG: arguments\n{bad json\nEND_ARG",
        },
      ],
      [{ role: "assistant", content: "should not run" }],
    ]);
    await store.dispatch(streamNormalInput({}) as any);
    expect(streamChat).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(store.getActions())).toContain(
      "correction feedback limit",
    );
    expect((store.getState() as any).session.isStreaming).toBe(false);
  });

  it("non-MCP dropped calls use correction feedback without MCP accounting", async () => {
    const { store, request, streamChat } = droppedStore([
      [
        {
          role: "assistant",
          content:
            "TOOL_NAME: not_a_tool\nBEGIN_ARG: query\nsecret-value\nEND_ARG",
        },
      ],
      [{ role: "assistant", content: "Done without tools." }],
    ]);
    await store.dispatch(streamNormalInput({}) as any);
    expect(streamChat).toHaveBeenCalledTimes(2);
    expect(
      request.mock.calls.some(([name]) => name === "mcp/recordLoopFailure"),
    ).toBe(false);
    expect(
      request.mock.calls.some(
        ([name]) => name === "diagnostics/recordMcpToolFailure",
      ),
    ).toBe(false);
    const compiled = request.mock.calls.filter(
      ([name]) => name === "llm/compileChat",
    );
    expect(JSON.stringify(compiled[1][1])).not.toContain("secret-value");
  });

  it("complete bare block at message tail is repaired in native mode", async () => {
    const { store, streamChat } = droppedStore([
      [
        {
          role: "assistant",
          content: "Checking.\nTOOL_NAME: ls\nBEGIN_ARG: dirPath\n.\nEND_ARG",
        },
      ],
    ]);
    await store.dispatch(streamNormalInput({}) as any);
    expect(streamChat).toHaveBeenCalledTimes(1);
    const calls = (store.getState() as any).session.history.flatMap(
      (item: any) => item.toolCallStates ?? [],
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].toolCall.function.name).toBe("ls");
  });

  it("should execute complete streaming flow with all dispatches", async () => {
    const initialState = getRootStateWithClaude();
    initialState.session.history = [
      {
        message: { id: "1", role: "user", content: "Hello" },
        contextItems: [],
      },
    ];
    initialState.session.id = "session-123";
    const mockStore = createMockStore(initialState);
    const mockIdeMessenger = mockStore.mockIdeMessenger;

    mockIdeMessenger.responses["llm/compileChat"] = {
      compiledChatMessages: [{ role: "user", content: "Hello" }],
      didPrune: false,
      contextPercentage: 0.8,
    };
    const requestSpy = vi.spyOn(mockIdeMessenger, "request");
    const postSpy = vi.spyOn(mockIdeMessenger, "post");

    // Setup streaming generator
    async function* mockStreamGenerator(): AsyncGenerator<
      AssistantChatMessage[],
      PromptLog
    > {
      yield [{ role: "assistant", content: "First chunk" }];
      yield [{ role: "assistant", content: "Second chunk" }];
      return {
        prompt: "Hello",
        completion: "Hi there!",
        modelProvider: "anthropic",
        modelTitle: "Claude 3.5 Sonnet",
      };
    }

    const mockStreamChat = vi.fn();
    mockStreamChat.mockReturnValue(mockStreamGenerator());
    mockIdeMessenger.llmStreamChat = mockStreamChat;

    // Execute thunk
    const result = await mockStore.dispatch(
      streamResponseThunk({
        editorState: mockEditorState,
        modifiers: mockModifiers,
      }) as any,
    );

    // Verify exact sequence of dispatched actions with payloads
    const dispatchedActions = mockStore.getActions();

    expect(dispatchedActions).toEqual([
      {
        type: "chat/streamResponse/pending",
        meta: expect.objectContaining({
          arg: { editorState: mockEditorState, modifiers: mockModifiers },
          requestStatus: "pending",
        }),
        payload: undefined,
      },
      {
        type: "chat/streamWrapper/pending",
        meta: expect.objectContaining({
          requestStatus: "pending",
        }),
        payload: undefined,
      },
      {
        type: "session/setRunModelKey",
        payload: "Claude 3.5 Sonnet",
      },
      {
        type: "session/submitEditorAndInitAtIndex",
        payload: {
          editorState: mockEditorState,
          index: 1,
        },
      },
      {
        type: "session/resetNextCodeBlockToApplyIndex",
        payload: undefined,
      },
      {
        type: "symbols/updateFromContextItems/pending",
        meta: expect.objectContaining({
          arg: [],
          requestStatus: "pending",
        }),
        payload: undefined,
      },
      {
        type: "session/updateHistoryItemAtIndex",
        payload: {
          index: 1,
          updates: {
            contextItems: [],
            message: {
              content: "Hello, please help me with this code",
              id: "mock-uuid-123",
              role: "user",
            },
          },
        },
      },
      {
        type: "chat/streamNormalInput/pending",
        meta: expect.objectContaining({
          arg: {},
          requestStatus: "pending",
        }),
        payload: undefined,
      },
      {
        type: "session/setAppliedRulesAtIndex",
        payload: {
          index: 1,
          appliedRules: [],
        },
      },
      {
        type: "session/setActive",
        payload: undefined,
      },
      {
        type: "session/setInlineErrorMessage",
        payload: undefined,
      },
      {
        type: "session/setIsPruned",
        payload: false,
      },
      {
        type: "session/setContextPercentage",
        payload: 0.8,
      },
      {
        type: "session/setContextBreakdown",
        payload: undefined,
      },
      {
        type: "symbols/updateFromContextItems/fulfilled",
        meta: expect.objectContaining({
          arg: [],
          requestStatus: "fulfilled",
        }),
        payload: undefined,
      },
      {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant",
            content: "First chunk",
          },
        ],
      },
      {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant",
            content: "Second chunk",
          },
        ],
      },
      {
        type: "session/addPromptCompletionPair",
        payload: [
          {
            prompt: "Hello",
            completion: "Hi there!",
            modelProvider: "anthropic",
            modelTitle: "Claude 3.5 Sonnet",
          },
        ],
      },
      {
        type: "session/setInactive",
        payload: undefined,
      },
      {
        type: "chat/streamNormalInput/fulfilled",
        meta: expect.objectContaining({
          arg: {},
          requestStatus: "fulfilled",
        }),
        payload: undefined,
      },
      {
        type: "session/saveCurrent/pending",
        meta: expect.objectContaining({
          arg: { generateTitle: true, openNewSession: false },
          requestStatus: "pending",
        }),
        payload: undefined,
      },
      {
        type: "session/update/pending",
        meta: expect.objectContaining({
          requestStatus: "pending",
        }),
        payload: undefined,
      },
      {
        type: "session/updateSessionMetadata",
        payload: {
          sessionId: "session-123",
          title: "Session summary",
        },
      },
      {
        type: "session/refreshMetadata/pending",
        meta: expect.objectContaining({
          requestStatus: "pending",
        }),
        payload: undefined,
      },
      {
        type: "session/setIsSessionMetadataLoading",
        payload: false,
      },
      {
        type: "session/setAllSessionMetadata",
        payload: [],
      },
      {
        type: "session/refreshMetadata/fulfilled",
        meta: expect.objectContaining({
          requestStatus: "fulfilled",
        }),
        payload: [],
      },
      {
        type: "session/update/fulfilled",
        meta: expect.objectContaining({
          requestStatus: "fulfilled",
        }),
        payload: undefined,
      },
      {
        type: "session/saveCurrent/fulfilled",
        meta: expect.objectContaining({
          arg: { generateTitle: true, openNewSession: false },
          requestStatus: "fulfilled",
        }),
        payload: undefined,
      },
      {
        type: "chat/streamWrapper/fulfilled",
        meta: expect.objectContaining({
          requestStatus: "fulfilled",
        }),
        payload: undefined,
      },
      {
        type: "chat/streamResponse/fulfilled",
        meta: expect.objectContaining({
          arg: { editorState: mockEditorState, modifiers: mockModifiers },
          requestStatus: "fulfilled",
        }),
        payload: undefined,
      },
    ]);

    // Verify IDE messenger calls
    expect(requestSpy).toHaveBeenCalledWith(
      "llm/compileChat",
      {
        modelKey: "Claude 3.5 Sonnet",
        messages: [
          {
            role: "system",
            content: "You are a helpful assistant.",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Hello",
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Hello, please help me with this code",
              },
            ],
          },
        ],
        options: {},
      },
      expect.any(AbortSignal),
    );

    expect(mockIdeMessenger.llmStreamChat).toHaveBeenCalledWith(
      {
        modelKey: "Claude 3.5 Sonnet",
        completionOptions: {},
        messageOptions: { precompiled: true, contextPlanId: undefined },
        messages: [
          {
            role: "user",
            content: "Hello",
          },
        ],
        title: "Claude 3.5 Sonnet",
        sessionId: "session-123",
        mode: "agent",
        toolAuthorization: {
          permissionMode: "smart",
          autonomousOptedIn: false,
          delegateResearchPolicy: "allowedWithPermission",
          permissionRules: [],
          toolPolicies: {},
          toolModeAccess: {
            chat: ["read"],
            plan: ["read", "artifact"],
            agent: ["read", "write"],
            background: ["read", "write"],
          },
          effectiveTools: [],
          hasPlan: false,
        },
      },
      expect.any(AbortSignal),
    );

    // Verify dev data logging call
    expect(postSpy).toHaveBeenCalledWith("devdata/log", {
      name: "chatInteraction",
      data: {
        prompt: "Hello",
        completion: "Hi there!",
        modelProvider: "anthropic",
        modelName: "Claude 3.5 Sonnet",
        modelTitle: "Claude 3.5 Sonnet",
        sessionId: "session-123",
      },
    });

    // Verify session save was called
    expect(requestSpy).toHaveBeenCalledWith("history/save", expect.anything());

    expect(result.type).toBe("chat/streamResponse/fulfilled");

    // Verify final state after thunk completion
    const finalState = mockStore.getState();
    expect(finalState).toEqual({
      ...initialState,
      session: {
        ...initialState.session,
        runModelKey: "Claude 3.5 Sonnet",
        streamAborter: expect.any(AbortController),
        title: "Session summary",
        isPruned: false,
        inlineErrorMessage: undefined,
        contextPercentage: 0.8,
        history: [
          {
            contextItems: [],
            message: { id: "1", role: "user", content: "Hello" },
          },
          {
            appliedRules: [],
            contextItems: [],
            editorState: mockEditorState,
            recalledMemory: undefined,
            message: {
              content: "Hello, please help me with this code",
              id: "mock-uuid-123",
              role: "user",
            },
          },
          {
            contextItems: [],
            isGatheringContext: false,
            message: {
              content: "First chunkSecond chunk", // Chunks get combined
              id: "mock-uuid-123",
              role: "assistant",
            },
            promptLogs: [
              {
                completion: "Hi there!",
                modelProvider: "anthropic",
                prompt: "Hello",
                modelTitle: "Claude 3.5 Sonnet",
              },
            ],
          },
        ],
      },
    });
  });

  it("should execute streaming flow with tool call execution", async () => {
    // Set up auto-approved tool setting for our test tool
    const stateWithToolSettings = getRootStateWithClaude();
    stateWithToolSettings.session.history = [
      {
        message: {
          id: "1",
          role: "user",
          content: "Please search the codebase",
        },
        contextItems: [],
      },
    ];
    const grepTool = serializeTool(grepSearchTool);
    const grepName = grepTool.function.name;
    stateWithToolSettings.config.config.tools = [grepTool];

    stateWithToolSettings.ui.toolSettings = {
      [grepName]: "allowedWithoutPermission", // Auto-approve this tool
    };
    stateWithToolSettings.session.id = "session-123";
    const mockStoreWithToolSettings = createMockStore(stateWithToolSettings);

    const mockIdeMessengerWithTool = mockStoreWithToolSettings.mockIdeMessenger;

    // Setup successful compilation and tool responses
    mockIdeMessengerWithTool.responses["llm/compileChat"] = {
      compiledChatMessages: [
        { role: "user", content: "Please search the codebase" },
      ],
      didPrune: false,
      contextPercentage: 0.9,
    };
    mockIdeMessengerWithTool.responses["tools/call"] = {
      contextItems: [
        {
          name: "Search Results",
          description: "Found 3 matches",
          content: "Result 1\nResult 2\nResult 3",
          icon: "search",
          hidden: false,
        },
      ],
      errorMessage: undefined,
    };
    const requestSpy = vi.spyOn(mockIdeMessengerWithTool, "request");

    // Setup streaming generator with tool call
    async function* mockStreamGeneratorWithTool(): AsyncGenerator<
      ChatMessage[],
      PromptLog
    > {
      yield [
        {
          role: "assistant",
          content: "I'll search the codebase for you.",
        },
      ];
      yield [
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: "tool-call-1",
              type: "function",
              function: {
                name: grepTool.function.name,
                arguments: JSON.stringify({ query: "test function" }),
              },
            },
          ],
        },
      ];
      return {
        prompt: "Please search the codebase",
        completion: "I'll search the codebase for you.",
        modelProvider: "anthropic",
        modelTitle: "Claude 3.5 Sonnet",
      };
    }

    // Mock different streaming responses for multiple calls
    let streamCallCount = 0;
    const mockStreamChat = vi.fn().mockImplementation(() => {
      streamCallCount++;
      if (streamCallCount === 1) {
        // First call - main streaming with tool call
        return mockStreamGeneratorWithTool();
      } else {
        // Subsequent calls from streamResponseAfterToolCall - return minimal response
        async function* simpleGenerator(): AsyncGenerator<
          AssistantChatMessage[],
          PromptLog
        > {
          yield [{ role: "assistant", content: "Search completed." }];
          return {
            prompt: "continuing after tool",
            completion: "Search completed.",
            modelProvider: "anthropic",
            modelTitle: "Claude 3.5 Sonnet",
          };
        }
        return simpleGenerator();
      }
    });
    mockIdeMessengerWithTool.llmStreamChat = mockStreamChat;

    // Execute thunk
    const result = await mockStoreWithToolSettings.dispatch(
      streamResponseThunk({
        editorState: mockEditorState,
        modifiers: mockModifiers,
      }) as any,
    );

    // Verify key actions are dispatched (tool calls trigger a complex cascade, so we verify key actions exist)
    const dispatchedActions = mockStoreWithToolSettings.getActions();

    // Verify exact action sequence
    const actionTypes = dispatchedActions.map((action: any) => action.type);
    expect(actionTypes).toEqual([
      "chat/streamResponse/pending",
      "chat/streamWrapper/pending",
      "session/setRunModelKey",
      "session/submitEditorAndInitAtIndex",
      "session/resetNextCodeBlockToApplyIndex",
      "symbols/updateFromContextItems/pending",
      "session/updateHistoryItemAtIndex",
      "chat/streamNormalInput/pending",
      "session/setAppliedRulesAtIndex",
      "session/setActive",
      "session/setInlineErrorMessage",
      "session/setIsPruned",
      "session/setContextPercentage",
      "session/setContextBreakdown",
      "symbols/updateFromContextItems/fulfilled",
      "session/streamUpdate",
      "session/streamUpdate",
      "session/addPromptCompletionPair",
      "session/setToolGenerated",
      "ui/addPermissionAudit",
      "session/setToolCallSessionRecoveryApproved",
      "chat/callTool/pending",
      "session/setToolCallCalling",
      "session/updateToolCallOutput",
      "session/acceptToolCall",
      "chat/callTool/fulfilled",
      "chat/streamAfterToolCall/pending",
      "chat/streamWrapper/pending",
      "session/resetNextCodeBlockToApplyIndex",
      "session/streamUpdate",
      "chat/streamNormalInput/pending",
      "session/setAppliedRulesAtIndex",
      "session/setActive",
      "session/setInlineErrorMessage",
      "session/setIsPruned",
      "session/setContextPercentage",
      "session/setContextBreakdown",
      "session/streamUpdate",
      "session/addPromptCompletionPair",
      "session/setInactive",
      "chat/streamNormalInput/fulfilled",
      "session/saveCurrent/pending",
      "session/update/pending",
      "session/updateSessionMetadata",
      "session/refreshMetadata/pending",
      "session/setIsSessionMetadataLoading",
      "session/setAllSessionMetadata",
      "session/refreshMetadata/fulfilled",
      "session/update/fulfilled",
      "session/saveCurrent/fulfilled",
      "chat/streamWrapper/fulfilled",
      "chat/streamAfterToolCall/fulfilled",
      "chat/streamNormalInput/fulfilled",
      "session/saveCurrent/pending",
      "session/update/pending",
      "session/updateSessionMetadata",
      "session/refreshMetadata/pending",
      "session/setIsSessionMetadataLoading",
      "session/setAllSessionMetadata",
      "session/refreshMetadata/fulfilled",
      "session/update/fulfilled",
      "session/saveCurrent/fulfilled",
      "chat/streamWrapper/fulfilled",
      "chat/streamResponse/fulfilled",
    ]);

    // Verify key payload data for important actions
    const setContextPercentageAction = dispatchedActions.find(
      (a: any) => a.type === "session/setContextPercentage",
    );
    expect(setContextPercentageAction?.payload).toBe(0.9);

    const streamUpdates = dispatchedActions.filter(
      (a: any) => a.type === "session/streamUpdate",
    );
    expect(streamUpdates[0].payload).toEqual([
      { role: "assistant", content: "I'll search the codebase for you." },
    ]);
    expect(streamUpdates[1].payload).toEqual([
      {
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "tool-call-1",
            type: "function",
            function: {
              name: grepName,
              arguments: JSON.stringify({ query: "test function" }),
            },
          },
        ],
      },
    ]);

    const completionPairs = dispatchedActions.filter(
      (a: any) => a.type === "session/addPromptCompletionPair",
    );
    expect(completionPairs[0].payload).toEqual([
      {
        completion: "I'll search the codebase for you.",
        modelProvider: "anthropic",
        modelTitle: "Claude 3.5 Sonnet",
        prompt: "Please search the codebase",
      },
    ]);

    const toolCallActions = dispatchedActions.filter(
      (a: any) => a.type === "session/setToolCallCalling",
    );
    expect(toolCallActions[0].payload).toEqual({ toolCallId: "tool-call-1" });

    const toolOutputActions = dispatchedActions.filter(
      (a: any) => a.type === "session/updateToolCallOutput",
    );
    expect(toolOutputActions[0].payload).toEqual({
      toolCallId: "tool-call-1",
      contextItems: [
        {
          name: "Search Results",
          description: "Found 3 matches",
          content: "Result 1\nResult 2\nResult 3",
          icon: "search",
          hidden: false,
        },
      ],
    });

    // Verify IDE messenger calls
    expect(requestSpy).toHaveBeenCalledWith(
      "llm/compileChat",
      {
        modelKey: "Claude 3.5 Sonnet",
        messages: [
          {
            role: "system",
            content: "You are a helpful assistant.",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Please search the codebase",
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Hello, please help me with this code",
              },
            ],
          },
        ],
        options: { tools: [grepTool] },
      },
      expect.any(AbortSignal),
    );

    expect(requestSpy).toHaveBeenCalledWith(
      "tools/call",
      expect.objectContaining({
        modelKey: "Claude 3.5 Sonnet",
        toolCall: {
          id: "tool-call-1",
          type: "function",
          function: {
            name: grepName,
            arguments: JSON.stringify({ query: "test function" }),
          },
        },
        sessionId: "session-123",
        mode: "agent",
        autonomousOptedIn: false,
        mcpSessionRecoveryApproved: false,
        toolAuthorization: expect.objectContaining({
          toolModeAccess: expect.objectContaining({
            plan: ["read", "artifact"],
          }),
          hasPlan: false,
        }),
      }),
    );

    // Verify that multiple compilation calls were made (due to tool call continuation)
    expect(requestSpy).toHaveBeenCalledWith(
      "llm/compileChat",
      expect.any(Object),
      expect.any(AbortSignal),
    );

    expect(result.type).toBe("chat/streamResponse/fulfilled");

    // Verify final state after tool call execution
    const finalState = mockStoreWithToolSettings.getState() as RootState;
    // Smart-mode auto-approval is audit-logged (timestamp is nondeterministic)
    expect(finalState.ui.permissionAuditLog).toEqual([
      expect.objectContaining({
        toolName: grepName,
        risk: "read",
        mode: "smart",
        reason: "smart-read-auto",
      }),
    ]);
    expect({
      ...finalState,
      ui: { ...finalState.ui, permissionAuditLog: [] },
    }).toEqual({
      ...stateWithToolSettings,
      session: {
        ...stateWithToolSettings.session,
        runModelKey: "Claude 3.5 Sonnet",
        history: [
          {
            contextItems: [],
            message: {
              id: "1",
              role: "user",
              content: "Please search the codebase",
            },
          },
          {
            appliedRules: [],
            contextItems: [],
            editorState: mockEditorState,
            recalledMemory: undefined,
            message: {
              id: expect.any(String),
              role: "user",
              content: "Hello, please help me with this code",
            },
          },
          {
            contextItems: [],
            message: {
              content: "I'll search the codebase for you.",
              id: expect.any(String),
              role: "assistant",
              toolCalls: [
                {
                  id: "tool-call-1",
                  type: "function",
                  function: {
                    name: grepName,
                    arguments: JSON.stringify({ query: "test function" }),
                  },
                },
              ],
            },
            promptLogs: [
              {
                completion: "I'll search the codebase for you.",
                modelProvider: "anthropic",
                modelTitle: "Claude 3.5 Sonnet",
                prompt: "Please search the codebase",
              },
            ],
            toolCallStates: [
              {
                toolCallId: "tool-call-1",
                toolCall: {
                  id: "tool-call-1",
                  type: "function",
                  function: {
                    name: grepName,
                    arguments: JSON.stringify({ query: "test function" }),
                  },
                },
                parsedArgs: { query: "test function" },
                status: "done",
                startedAt: expect.any(Number),
                endedAt: expect.any(Number),
                output: [
                  {
                    name: "Search Results",
                    description: "Found 3 matches",
                    content: "Result 1\nResult 2\nResult 3",
                    icon: "search",
                    hidden: false,
                  },
                ],
                mcpSessionRecoveryApproved: false,
                mcpUiState: undefined,
                tool: grepTool,
              },
            ],
          },
          {
            contextItems: [],
            message: {
              content: "Result 1\nResult 2\nResult 3",
              id: expect.any(String),
              role: "tool",
              toolCallId: "tool-call-1",
            },
          },
          {
            contextItems: [],
            isGatheringContext: false,
            message: {
              content: "Search completed.",
              id: "mock-uuid-123",
              role: "assistant",
            },
            promptLogs: [
              {
                completion: "Search completed.",
                modelProvider: "anthropic",
                modelTitle: "Claude 3.5 Sonnet",
                prompt: "continuing after tool",
              },
            ],
          },
        ],
        title: "Session summary",
        id: "session-123",
        streamAborter: expect.any(AbortController),
        contextPercentage: 0.9,
        isPruned: false,
        inlineErrorMessage: undefined,
        contextBreakdown: undefined,
        interrupted: undefined,
        queuedFor: undefined,
        runFailed: undefined,
        unknownOutcomes: undefined,
      },
    });
  });

  it("should handle streaming abort", async () => {
    // Create an AbortController that we'll abort during streaming
    const testAbortController = new AbortController();

    // Create store with our test abort controller, starting from setupTest config
    const abortState = getRootStateWithClaude();
    abortState.session.streamAborter = testAbortController;
    abortState.session.history = [
      {
        message: { id: "1", role: "user", content: "Hello" },
        contextItems: [],
      },
    ];
    abortState.session.id = "session-123";
    const mockStoreWithAbort = createMockStore(abortState);
    const mockIdeMessengerAbort = mockStoreWithAbort.mockIdeMessenger;
    mockIdeMessengerAbort.responses["llm/compileChat"] = {
      compiledChatMessages: [{ role: "user", content: "Hello" }],
      didPrune: false,
      contextPercentage: 0.8,
    };
    const requestSpy = vi.spyOn(mockIdeMessengerAbort, "request");
    const postSpy = vi.spyOn(mockIdeMessengerAbort, "post");

    // Setup streaming generator that simulates abort by user interaction
    async function* mockStreamGeneratorWithAbort(): AsyncGenerator<
      AssistantChatMessage[],
      PromptLog
    > {
      yield [{ role: "assistant", content: "First chunk" }];

      // Add a delay to allow the first chunk to be processed
      await new Promise((resolve) => setTimeout(resolve, 5));

      // Simulate user clicking abort button - dispatch setInactive immediately
      mockStoreWithAbort.dispatch({ type: "session/setInactive" });

      // Add a small delay to let the abort action be processed
      await new Promise((resolve) => setTimeout(resolve, 5));

      // Try to yield second chunk (should be ignored due to abort)
      yield [{ role: "assistant", content: "Second chunk" }];

      return {
        prompt: "Hello",
        completion: "Complete response",
        modelProvider: "anthropic",
        modelTitle: "claude",
      };
    }

    const mockStreamChat = vi
      .fn()
      .mockReturnValue(mockStreamGeneratorWithAbort());
    mockIdeMessengerAbort.llmStreamChat = mockStreamChat;

    // Execute thunk - should be aborted
    const result = await mockStoreWithAbort.dispatch(
      streamResponseThunk({
        editorState: mockEditorState,
        modifiers: mockModifiers,
      }) as any,
    );

    // Verify thunk completed successfully (abort just stops streaming early)
    expect(result.type).toBe("chat/streamResponse/fulfilled");

    // Verify exact action sequence - should start but then be aborted
    const dispatchedActions = mockStoreWithAbort.getActions();
    expect(dispatchedActions).toEqual([
      {
        type: "chat/streamResponse/pending",
        meta: {
          arg: {
            editorState: mockEditorState,
            modifiers: mockModifiers,
          },
          requestId: expect.any(String),
          requestStatus: "pending",
        },
        payload: undefined,
      },
      {
        type: "chat/streamWrapper/pending",
        meta: {
          arg: expect.any(Function),
          requestId: expect.any(String),
          requestStatus: "pending",
        },
        payload: undefined,
      },
      {
        type: "session/setRunModelKey",
        payload: "Claude 3.5 Sonnet",
      },
      {
        type: "session/submitEditorAndInitAtIndex",
        payload: {
          editorState: mockEditorState,
          index: 1,
        },
      },
      {
        type: "session/resetNextCodeBlockToApplyIndex",
        payload: undefined,
      },
      {
        type: "symbols/updateFromContextItems/pending",
        meta: {
          arg: [],
          requestId: expect.any(String),
          requestStatus: "pending",
        },
        payload: undefined,
      },
      {
        type: "session/updateHistoryItemAtIndex",
        payload: {
          index: 1,
          updates: {
            contextItems: [],
            message: {
              content: "Hello, please help me with this code",
              id: "mock-uuid-123",
              role: "user",
            },
          },
        },
      },
      {
        type: "chat/streamNormalInput/pending",
        meta: {
          arg: {},
          requestId: expect.any(String),
          requestStatus: "pending",
        },
        payload: undefined,
      },
      {
        type: "session/setAppliedRulesAtIndex",
        payload: {
          appliedRules: [],
          index: 1,
        },
      },
      {
        type: "session/setActive",
        payload: undefined,
      },
      {
        type: "session/setInlineErrorMessage",
        payload: undefined,
      },
      {
        type: "session/setIsPruned",
        payload: false,
      },
      {
        type: "session/setContextPercentage",
        payload: 0.8,
      },
      {
        type: "session/setContextBreakdown",
        payload: undefined,
      },
      {
        type: "symbols/updateFromContextItems/fulfilled",
        meta: {
          arg: [],
          requestId: expect.any(String),
          requestStatus: "fulfilled",
        },
        payload: undefined,
      },
      {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant",
            content: "First chunk",
          },
        ],
      },
      // User abort action (dispatched by the test)
      {
        type: "session/setInactive",
      },
      // Stream abort dispatch (called by implementation)
      {
        type: "session/abortStream",
        payload: undefined,
      },
      // Interrupted prompt log drained and attached for metrics persistence
      {
        type: "session/addPromptCompletionPair",
        payload: [
          {
            prompt: "Hello",
            completion: "Complete response",
            modelProvider: "anthropic",
            modelTitle: "claude",
          },
        ],
      },
      {
        type: "chat/streamNormalInput/fulfilled",
        meta: {
          arg: {},
          requestId: expect.any(String),
          requestStatus: "fulfilled",
        },
        payload: undefined,
      },
      {
        type: "session/saveCurrent/pending",
        meta: {
          arg: {
            generateTitle: true,
            openNewSession: false,
          },
          requestId: expect.any(String),
          requestStatus: "pending",
        },
        payload: undefined,
      },
      {
        type: "session/update/pending",
        meta: {
          arg: expect.objectContaining({
            history: expect.any(Array),
            sessionId: "session-123",
            title: "Session summary",
            workspaceDirectory: "",
          }),
          requestId: expect.any(String),
          requestStatus: "pending",
        },
        payload: undefined,
      },
      {
        type: "session/updateSessionMetadata",
        payload: {
          sessionId: "session-123",
          title: "Session summary",
        },
      },
      {
        type: "session/refreshMetadata/pending",
        meta: {
          arg: {},
          requestId: expect.any(String),
          requestStatus: "pending",
        },
        payload: undefined,
      },
      {
        type: "session/setIsSessionMetadataLoading",
        payload: false,
      },
      {
        type: "session/setAllSessionMetadata",
        payload: [],
      },
      {
        type: "session/refreshMetadata/fulfilled",
        meta: {
          arg: {},
          requestId: expect.any(String),
          requestStatus: "fulfilled",
        },
        payload: [],
      },
      {
        type: "session/update/fulfilled",
        meta: {
          arg: expect.objectContaining({
            history: expect.any(Array),
            sessionId: "session-123",
            title: "Session summary",
            workspaceDirectory: "",
          }),
          requestId: expect.any(String),
          requestStatus: "fulfilled",
        },
        payload: undefined,
      },
      {
        type: "session/saveCurrent/fulfilled",
        meta: {
          arg: {
            generateTitle: true,
            openNewSession: false,
          },
          requestId: expect.any(String),
          requestStatus: "fulfilled",
        },
        payload: undefined,
      },
      {
        type: "chat/streamWrapper/fulfilled",
        meta: {
          arg: expect.any(Function),
          requestId: expect.any(String),
          requestStatus: "fulfilled",
        },
        payload: undefined,
      },
      {
        type: "chat/streamResponse/fulfilled",
        meta: {
          arg: {
            editorState: mockEditorState,
            modifiers: mockModifiers,
          },
          requestId: expect.any(String),
          requestStatus: "fulfilled",
        },
        payload: undefined,
      },
    ]);

    // Verify IDE messenger calls
    expect(requestSpy).toHaveBeenCalledWith(
      "llm/compileChat",
      {
        modelKey: "Claude 3.5 Sonnet",
        messages: [
          {
            role: "system",
            content: "You are a helpful assistant.",
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Hello",
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Hello, please help me with this code",
              },
            ],
          },
        ],
        options: {},
      },
      expect.any(AbortSignal),
    );

    expect(mockIdeMessengerAbort.llmStreamChat).toHaveBeenCalledWith(
      {
        modelKey: "Claude 3.5 Sonnet",
        completionOptions: {},
        messageOptions: { precompiled: true, contextPlanId: undefined },
        messages: [
          {
            role: "user",
            content: "Hello",
          },
        ],
        title: "Claude 3.5 Sonnet",
        sessionId: "session-123",
        mode: "agent",
        toolAuthorization: {
          permissionMode: "smart",
          autonomousOptedIn: false,
          delegateResearchPolicy: "allowedWithPermission",
          permissionRules: [],
          toolPolicies: {},
          toolModeAccess: {
            chat: ["read"],
            plan: ["read", "artifact"],
            agent: ["read", "write"],
            background: ["read", "write"],
          },
          effectiveTools: [],
          hasPlan: false,
        },
      },
      expect.any(AbortSignal),
    );

    // Dev data logging should not occur since streaming was stopped early
    expect(postSpy).not.toHaveBeenCalledWith("devdata/log", expect.anything());

    // Verify session save was called despite abort
    expect(requestSpy).toHaveBeenCalledWith("history/save", expect.anything());

    // Verify final state - streaming should be stopped, partial content preserved
    const finalState = mockStoreWithAbort.getState();
    expect(finalState).toEqual({
      ...abortState,
      session: {
        ...abortState.session,
        runModelKey: "Claude 3.5 Sonnet",
        history: [
          {
            contextItems: [],
            message: { id: "1", role: "user", content: "Hello" },
          },
          {
            appliedRules: [],
            contextItems: [],
            editorState: mockEditorState,
            recalledMemory: undefined,
            message: {
              content: "Hello, please help me with this code",
              id: "mock-uuid-123",
              role: "user",
            },
          },
          {
            contextItems: [],
            isGatheringContext: false,
            message: {
              content: "First chunk", // Only first chunk before abort
              id: "mock-uuid-123",
              role: "assistant",
            },
            promptLogs: [
              {
                prompt: "Hello",
                completion: "Complete response",
                modelProvider: "anthropic",
                modelTitle: "claude",
              },
            ],
          },
        ],
        id: "session-123",
        streamAborter: expect.any(AbortController), // New controller after abort
        contextPercentage: 0.8,
        inlineErrorMessage: undefined,
        isPruned: false,
        title: "Session summary",
      },
    });
  });
});

describe("web search grounding", () => {
  it("resolves last week to a calendar date range", () => {
    const q = resolveWebSearchQuery(
      "who won football matches in Germany last week",
      new Date("2026-12-26T12:00:00Z"),
    );
    expect(q).toContain("date range 2026-12-19 to 2026-12-25");
    expect(q).toContain("today 2026-12-26");
  });

  it("forbids placeholders and invented facts", () => {
    expect(WEB_SEARCH_GROUNDING_INSTRUCTION).toContain(
      "only facts explicitly stated",
    );
    expect(WEB_SEARCH_GROUNDING_INSTRUCTION).toContain(
      "Never use placeholders",
    );
    expect(WEB_SEARCH_GROUNDING_INSTRUCTION).toContain("insufficient");
    expect(WEB_SEARCH_GROUNDING_INSTRUCTION).not.toContain("short sample");
  });
});
