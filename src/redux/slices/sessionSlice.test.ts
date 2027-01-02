import { ChatMessage } from "@akho/contracts";
import { renderChatMessage } from "@akho/contracts/util/messageContent";
import { v4 as uuidv4 } from "uuid";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addToolCallDeltaToState } from "../../util/toolCallState";
import { ChatHistoryItemWithMessageId, sessionSlice } from "./sessionSlice";

// Mock dependencies
vi.mock("uuid");
vi.mock("@akho/contracts/util/messageContent");
vi.mock("../../util/toolCallState");

const mockUuidv4 = vi.mocked(uuidv4);
const mockRenderChatMessage = vi.mocked(renderChatMessage);
const mockAddToolCallDeltaToState = vi.mocked(addToolCallDeltaToState);

it("isolates stream cancellation between session stores", () => {
  const first = sessionSlice.getInitialState();
  const second = sessionSlice.getInitialState();
  sessionSlice.reducer(first, sessionSlice.actions.abortStream());
  expect(first.streamAborter.signal.aborted).toBe(true);
  expect(second.streamAborter.signal.aborted).toBe(false);
  expect(sessionSlice.getInitialState().streamAborter.signal.aborted).toBe(
    false,
  );
});

describe("sessionSlice streamUpdate", () => {
  beforeEach(() => {
    // Reset mocks before each test
    vi.clearAllMocks();

    // Mock uuidv4 to return predictable values
    let callCount = 0;
    mockUuidv4.mockImplementation(
      (() => `mock-uuid-${++callCount}`) as typeof uuidv4,
    );

    // Mock renderChatMessage to return content as is
    mockRenderChatMessage.mockImplementation((message: ChatMessage) => {
      if (typeof message.content === "string") {
        return message.content;
      }
      return "";
    });

    // Mock addToolCallDeltaToState
    mockAddToolCallDeltaToState.mockImplementation((delta, state) => {
      return {
        status: "generating" as const,
        toolCall: {
          id: delta.id || "mock-tool-id",
          type: "function" as const,
          function: {
            name: delta.function?.name || "mock-function",
            arguments: delta.function?.arguments || "{}",
          },
        },
        toolCallId: delta.id || "mock-tool-id",
        parsedArgs: {},
      };
    });
  });

  const createInitialState = () => ({
    lastSessionId: undefined,
    allSessionMetadata: [],
    history: [
      {
        message: {
          role: "user" as const,
          content: "This is a test.",
          id: "initial-user-message",
        },
        contextItems: [],
      },
    ] as ChatHistoryItemWithMessageId[],
    isStreaming: false,
    title: "Test Session",
    id: "test-session-id",
    streamAborter: new AbortController(),
    composerDraft: {
      type: "doc",
      content: [{ type: "paragraph" }],
    },
    symbols: {},
    mode: "chat" as const,
    isInEdit: false,
    codeBlockApplyStates: {
      states: [],
      curIndex: 0,
    },
    applyStatesBySession: {},
    newestToolbarPreviewForInput: {},
    isSessionMetadataLoading: false,
    compactionLoading: {},
    workspaceDirectory: "",
  });

  describe("Basic Chat Message", () => {
    it("should append assistant message to history", () => {
      const initialState = createInitialState();
      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "Here is a response to your message without thinking.",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe(
        "Here is a response to your message without thinking.",
      );
      expect(newState.history[1].message.id).toBe("mock-uuid-1");
      expect(newState.history[1].contextItems).toEqual([]);
    });
  });

  describe("Chat Message With Thinking", () => {
    it("should split thinking and assistant content correctly", () => {
      const initialState = createInitialState();
      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content:
              "<think>I should send the user a response.</think> Here is a response to your message with thinking.",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);

      // Check reasoning
      expect(newState.history[1].reasoning?.text).toBe(
        "I should send the user a response.",
      );

      // Check assistant message
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe(
        "Here is a response to your message with thinking.",
      );
      expect(newState.history[1].message.id).toBe("mock-uuid-1");
    });
  });

  describe("Leaked think tags", () => {
    const run = (chunks: string[]) => {
      let state: any = createInitialState();
      for (const content of chunks) {
        state = sessionSlice.reducer(state, {
          type: "session/streamUpdate",
          payload: [{ role: "assistant" as const, content }],
        });
      }
      return state.history.at(-1)!;
    };

    it("routes orphan closing tag text to reasoning", () => {
      const item = run(["secret plan</think>Final answer"]);
      expect(item.reasoning?.text).toBe("secret plan");
      expect(item.message.content).toBe("Final answer");
    });

    it("handles split open and close tags across chunks", () => {
      const item = run(["<thi", "nk>plan</thi", "nk>Answer"]);
      expect(item.reasoning?.text).toBe("plan");
      expect(item.message.content).toBe("Answer");
    });

    it("keeps unclosed thinking out of the answer", () => {
      const item = run(["<think>still thinking"]);
      expect(item.reasoning?.text).toBe("still thinking");
      expect(item.reasoning?.active).toBe(true);
      expect(item.message.content).toBe("");
    });

    it("handles multiple think blocks", () => {
      const item = run(["<think>one</think>A <think>two</think>B"]);
      expect(item.reasoning?.text).toBe("one\ntwo");
      expect(item.message.content).toBe("A B");
    });
  });

  describe("Tool Call With Response", () => {
    it("should handle tool call followed by tool response and assistant message", () => {
      const initialState = createInitialState();
      const toolCallAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "<think>I should use a tool call.</think>",
            toolCalls: [
              {
                id: "1234",
                type: "function" as const,
                function: {
                  name: "builtin_ls",
                  arguments: '{"dirPath":".","recursive":false}',
                },
              },
            ],
          },
        ],
      };

      let newState = sessionSlice.reducer(initialState, toolCallAction);
      expect(newState.history).toHaveLength(2);

      // Check reasoning
      expect(newState.history[1].reasoning?.text).toBe(
        "I should use a tool call.",
      );

      // Check generating message
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe("");
      expect(newState.history[1].toolCallStates?.[0]?.status).toBe(
        "generating",
      );
      expect(newState.history[1].toolCallStates?.[0]?.toolCallId).toBe("1234");

      const toolResponseAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "tool" as const,
            toolCallId: "1234",
            content: "foo.txt\nbar.txt\nexample.php",
          },
          {
            role: "assistant" as const,
            content: "I see, the tool found 3 files.",
          },
        ],
      };
      newState = sessionSlice.reducer(newState, toolResponseAction);
      expect(newState.history).toHaveLength(4);

      // Check tool message
      expect(newState.history[2].message.role).toBe("tool");
      expect(newState.history[2].message.content).toBe(
        "foo.txt\nbar.txt\nexample.php",
      );
      expect((newState.history[2].message as any).toolCallId).toBe("1234");

      // Check final assistant message
      expect(newState.history[3].message.role).toBe("assistant");
      expect(newState.history[3].message.content).toBe(
        "I see, the tool found 3 files.",
      );
    });
  });

  describe("Tool Call With Streaming Response", () => {
    it("should handle streaming assistant response after tool call", () => {
      const initialState = createInitialState();
      const toolCallAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "<think>I should use a tool call.</think>",
            toolCalls: [
              {
                id: "1234",
                type: "function" as const,
                function: {
                  name: "builtin_ls",
                  arguments: '{"dirPath":".","recursive":false}',
                },
              },
            ],
          },
        ],
      };

      let newState = sessionSlice.reducer(initialState, toolCallAction);
      expect(newState.history).toHaveLength(2);

      // Check reasoning
      expect(newState.history[1].reasoning?.text).toBe(
        "I should use a tool call.",
      );

      // Check generating message
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].message.content).toBe("");
      expect(newState.history[1].toolCallStates?.[0]?.status).toBe(
        "generating",
      );
      expect(newState.history[1].toolCallStates?.[0]?.toolCallId).toBe("1234");

      const toolResponseAction = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "tool" as const,
            toolCallId: "1234",
            content: "foo.txt\nbar.txt\nexample.php",
          },
          {
            role: "assistant" as const,
            content: "<think>",
          },
          {
            role: "assistant" as const,
            content: "Good, ",
          },
          {
            role: "assistant" as const,
            content: "I received a list",
          },
          {
            role: "assistant" as const,
            content: " of files.",
          },
          {
            role: "assistant" as const,
            content: "</think>",
          },
          {
            role: "assistant" as const,
            content: "\n",
          },
          {
            role: "assistant" as const,
            content: "I see, ",
          },
          {
            role: "assistant" as const,
            content: "the tool ",
          },
          {
            role: "assistant" as const,
            content: "found 3 ",
          },
          {
            role: "assistant" as const,
            content: "files.",
          },
        ],
      };

      newState = sessionSlice.reducer(newState, toolResponseAction);

      expect(newState.history).toHaveLength(4);

      // Check tool message
      expect(newState.history[2].message.role).toBe("tool");
      expect(newState.history[2].message.content).toBe(
        "foo.txt\nbar.txt\nexample.php",
      );

      // Check response message
      expect(newState.history[3].message.role).toBe("assistant");
      expect(newState.history[3].message.content).toBe(
        "I see, the tool found 3 files.",
      );
      expect(newState.history[3].reasoning?.text).toBe(
        "Good, I received a list of files.",
      );
      expect(newState.history[3].reasoning?.active).toBe(false);
    });
  });

  describe("Edge Cases", () => {
    it("should handle empty history gracefully", () => {
      const initialState = createInitialState();
      initialState.history = [];

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "Hello",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      // Should not crash and history should remain empty
      expect(newState.history).toHaveLength(0);
    });

    it("should handle redacted thinking messages", () => {
      const initialState = createInitialState();
      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "thinking" as const,
            content: "This should be hidden",
            redactedThinking: true,
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.role).toBe("thinking");
      expect(newState.history[1].message.content).toBe(
        "internal reasoning is hidden due to safety reasons",
      );
      expect((newState.history[1].message as any).redactedThinking).toBe(true);
    });

    it("should handle signature updates for thinking messages", () => {
      const initialState = createInitialState();
      // First add a thinking message
      initialState.history.push({
        message: {
          role: "thinking",
          content: "Some thinking",
          id: "thinking-message",
        },
        contextItems: [],
      });

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "thinking" as const,
            signature: "test-signature",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect((newState.history[1].message as any).signature).toBe(
        "test-signature",
      );
    });

    it("should accumulate content for same role messages", () => {
      const initialState = createInitialState();
      // Add an assistant message first
      initialState.history.push({
        message: {
          role: "assistant",
          content: "Hello ",
          id: "assistant-message",
        },
        contextItems: [],
      });

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "world!",
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.content).toBe("Hello world!");
    });

    it("should handle basic tool call streaming", () => {
      const initialState = createInitialState();
      const toolCallId = "call_123";

      const action = {
        type: "session/streamUpdate",
        payload: [
          {
            role: "assistant" as const,
            content: "",
            toolCalls: [
              {
                id: toolCallId,
                type: "function" as const,
                function: {
                  name: "test_tool",
                  arguments: '{"arg":"value"}',
                },
              },
            ],
          },
        ],
      };

      const newState = sessionSlice.reducer(initialState, action);

      expect(newState.history).toHaveLength(2);
      expect(newState.history[1].message.role).toBe("assistant");
      expect(newState.history[1].toolCallStates).toHaveLength(1);
    });
  });
});

describe("activity metrics and web activity", () => {
  const metrics = {
    inputTokens: 100,
    outputTokens: 50,
    durationMs: 1200,
    decodeMs: 1000,
    throughputTokensPerSecond: 50,
    throughputBasis: "decode" as const,
  };
  const usage = { promptTokens: 100, completionTokens: 50, decodeMs: 1000 };
  const stateWith = (history: any[]) =>
    ({
      history,
      isStreaming: true,
      title: "Test",
      id: "test-session-id",
      streamAborter: new AbortController(),
      codeBlockApplyStates: { states: [], curIndex: 0 },
      applyStatesBySession: {},
      newestToolbarPreviewForInput: {},
      compactionLoading: {},
      workspaceDirectory: "",
    }) as any;
  const userItem = {
    message: { role: "user", content: "hi", id: "u1" },
    contextItems: [],
  };
  const assistantItem = (content = "answer") => ({
    message: { role: "assistant", content, id: "a1" },
    contextItems: [],
    toolCallStates: [
      {
        toolCallId: "call-web",
        toolCall: {
          id: "call-web",
          type: "function",
          function: { name: "search_web", arguments: "{}" },
        },
        status: "calling",
        parsedArgs: {},
      },
      {
        toolCallId: "call-other",
        toolCall: {
          id: "call-other",
          type: "function",
          function: { name: "ls", arguments: "{}" },
        },
        status: "done",
        parsedArgs: {},
      },
    ],
  });

  it("assigns usage and metrics from a stream chunk to the existing assistant message", () => {
    const next = sessionSlice.reducer(
      stateWith([userItem, assistantItem()]),
      sessionSlice.actions.streamUpdate([
        { role: "assistant", content: "", usage, metrics } as any,
      ]),
    );
    expect(next.history).toHaveLength(2);
    expect((next.history[1].message as any).usage).toEqual(usage);
    expect((next.history[1].message as any).metrics).toEqual(metrics);
  });

  it("assigns a usage-only chunk after a tool result to the turn assistant without an empty message", () => {
    const toolItem = {
      message: {
        role: "tool",
        content: "result",
        toolCallId: "call-web",
        id: "t1",
      },
      contextItems: [],
    };
    const next = sessionSlice.reducer(
      stateWith([userItem, assistantItem(""), toolItem]),
      sessionSlice.actions.streamUpdate([
        { role: "assistant", content: "", usage, metrics } as any,
      ]),
    );
    expect(next.history).toHaveLength(3);
    expect((next.history[1].message as any).metrics).toEqual(metrics);
  });

  it("creates no empty assistant message for a usage-only chunk with no assistant in the turn", () => {
    const next = sessionSlice.reducer(
      stateWith([userItem]),
      sessionSlice.actions.streamUpdate([
        { role: "assistant", content: "", usage, metrics } as any,
      ]),
    );
    expect(next.history).toHaveLength(1);
  });

  it("replaces web activity on the correct tool call and keeps the final state", () => {
    let next = sessionSlice.reducer(
      stateWith([userItem, assistantItem("")]),
      (sessionSlice.actions as any).updateToolCallWebActivity({
        toolCallId: "call-web",
        webActivity: { state: "active", bytesOut: 10 },
      }),
    );
    expect(next.history[1].toolCallStates![0].webActivity).toEqual({
      state: "active",
      bytesOut: 10,
    });
    expect(next.history[1].toolCallStates![1].webActivity).toBeUndefined();
    next = sessionSlice.reducer(
      next,
      (sessionSlice.actions as any).updateToolCallWebActivity({
        toolCallId: "call-web",
        webActivity: { state: "active", bytesOut: 10, bytesIn: 200 },
      }),
    );
    expect(next.history[1].toolCallStates![0].webActivity).toEqual({
      state: "active",
      bytesOut: 10,
      bytesIn: 200,
    });
    next = sessionSlice.reducer(
      next,
      (sessionSlice.actions as any).updateToolCallWebActivity({
        toolCallId: "call-web",
        webActivity: { state: "rate-limited", bytesOut: 10, bytesIn: 200 },
      }),
    );
    next = sessionSlice.reducer(
      next,
      (sessionSlice.actions as any).updateToolCallWebActivity({
        toolCallId: "call-web",
        webActivity: { state: "active", bytesOut: 1 },
      }),
    );
    expect(next.history[1].toolCallStates![0].webActivity).toEqual({
      state: "rate-limited",
      bytesOut: 10,
      bytesIn: 200,
    });
    const unchanged = sessionSlice.reducer(
      next,
      (sessionSlice.actions as any).updateToolCallWebActivity({
        toolCallId: "missing",
        webActivity: { state: "ok" },
      }),
    );
    expect(unchanged.history[1].toolCallStates![0].webActivity?.state).toBe(
      "rate-limited",
    );
  });

  it("attaches an interrupted prompt log to the turn assistant and copies metrics onto its message", () => {
    const toolItem = {
      message: {
        role: "tool",
        content: "result",
        toolCallId: "call-web",
        id: "t1",
      },
      contextItems: [],
    };
    const log = {
      prompt: "hi",
      completion: "partial",
      modelProvider: "ollama",
      modelTitle: "m",
      usage,
      metrics,
    };
    const next = sessionSlice.reducer(
      stateWith([userItem, assistantItem("partial"), toolItem]),
      sessionSlice.actions.addPromptCompletionPair([log] as any),
    );
    expect(next.history[1].promptLogs).toEqual([log]);
    expect((next.history[1].message as any).metrics).toEqual(metrics);
    expect((next.history[1].message as any).usage).toEqual(usage);
    expect(next.history[2].promptLogs).toBeUndefined();
  });

  it("preserves web activity and metrics through save serialization and restoration", () => {
    const item: any = assistantItem("answer");
    item.message.metrics = metrics;
    item.message.usage = usage;
    item.toolCallStates[0].webActivity = {
      state: "ok",
      bytesIn: 1234,
      bytesOut: 56,
    };
    item.promptLogs = [
      {
        prompt: "hi",
        completion: "answer",
        modelProvider: "ollama",
        modelTitle: "m",
        usage,
        metrics,
      },
    ];
    const saved = JSON.parse(
      JSON.stringify({
        sessionId: "s2",
        title: "Saved",
        history: [userItem, item],
      }),
    );
    const restored = sessionSlice.reducer(
      stateWith([]),
      sessionSlice.actions.newSession(saved),
    );
    expect((restored.history[1].message as any).metrics).toEqual(metrics);
    expect(restored.history[1].toolCallStates![0].webActivity).toEqual({
      state: "ok",
      bytesIn: 1234,
      bytesOut: 56,
    });
    expect(restored.history[1].promptLogs![0].metrics).toEqual(metrics);
  });
});

describe("sessionSlice clearDanglingMessages composer restore", () => {
  const editorState = (text: string) => ({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });
  const stateWith = (hidden: boolean) =>
    ({
      ...sessionSlice.getInitialState(),
      history: [
        {
          message: { role: "user", content: "Original request", id: "u1" },
          contextItems: [],
          editorState: editorState("Original request"),
        },
        {
          message: { role: "assistant", content: "Working", id: "a1" },
          contextItems: [],
        },
        {
          message: {
            role: "user",
            content: "Dispatching delegated research tasks",
            id: "u2",
          },
          contextItems: [],
          editorState: editorState("Dispatching delegated research tasks"),
          ...(hidden ? { hiddenFromDisplay: true } : {}),
        },
        {
          message: { role: "assistant", content: "", id: "a2" },
          contextItems: [],
        },
      ],
    }) as any;

  it("never leaks a hidden internal dispatch title into the composer", () => {
    const next = sessionSlice.reducer(
      stateWith(true),
      sessionSlice.actions.clearDanglingMessages(),
    );
    expect(next.mainEditorContentTrigger).toBeUndefined();
    expect(next.history).toHaveLength(2);
  });

  it("still restores a visible user prompt to the composer on cancel", () => {
    const next = sessionSlice.reducer(
      stateWith(false),
      sessionSlice.actions.clearDanglingMessages(),
    );
    expect(next.mainEditorContentTrigger).toEqual(
      editorState("Dispatching delegated research tasks"),
    );
    expect(next.history).toHaveLength(2);
  });
});

describe("sessionSlice terminal plan restore", () => {
  const exactTasks = [
    {
      id: "task-1",
      title: "Review frontend with file evidence",
      description: "Review frontend. Do not edit files.",
      files: [],
      status: "completed",
      execution: "research",
      attempts: 1,
      dispatchId: "run-30913c1c",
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
      dispatchId: "run-30913c1c",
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
      dispatchId: "run-30913c1c",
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
        "Synthesized verified frontend and backend evidence; docs blocked: No evidence located.",
    },
  ];
  const exactPlan = (overrides: Record<string, unknown> = {}) => ({
    id: "30913c1c",
    title: "Coordinator fleet plan",
    objective:
      "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
    summary: "Collective decomposition.",
    originalRequest:
      "Review frontend, backend, docs separately, cross-check, consolidate verified findings exact file evidence, do not edit.",
    status: "in_progress",
    createdAt: 1,
    updatedAt: 1,
    risks: [],
    testStrategy: [],
    markdownPath: "/workspace/.continue/plans/30913c1c/PLAN.md",
    tasks: exactTasks,
    ...overrides,
  });

  it("reload restores partial state and partial notice with Resume, without streaming or redispatch state", () => {
    const restored = sessionSlice.reducer(
      sessionSlice.getInitialState(),
      sessionSlice.actions.newSession({
        sessionId: "reloaded-session",
        title: "Coordinator fleet plan",
        workspaceDirectory: "/workspace",
        history: [],
        plan: exactPlan(),
      } as any),
    );
    expect(restored.plan?.status).toBe("partial");
    expect(restored.plan?.currentTaskId).toBeUndefined();
    expect(restored.isStreaming).toBe(false);
    expect(restored.userNotice?.kind).toBe("plan-failure");
    expect(restored.userNotice?.title).toContain("Plan partially completed");
    expect(restored.userNotice?.title).toContain("3 of 4");
    expect(restored.userNotice?.progressDone).toBe(3);
    expect(restored.userNotice?.progressTotal).toBe(4);
    expect(restored.userNotice?.details).toContain(
      "Review docs with file evidence",
    );
    expect(restored.userNotice?.details).toContain("No evidence located");
    expect(restored.userNotice?.message).toContain("Resume");
  });

  it("setPlan derives partial for exact terminal shape and completed when every task completed", () => {
    const partial = sessionSlice.reducer(
      sessionSlice.getInitialState(),
      sessionSlice.actions.setPlan(exactPlan() as any),
    );
    expect(partial.plan?.status).toBe("partial");
    const completed = sessionSlice.reducer(
      sessionSlice.getInitialState(),
      sessionSlice.actions.setPlan(
        exactPlan({
          tasks: exactTasks.map((task) => ({ ...task, status: "completed" })),
        }) as any,
      ),
    );
    expect(completed.plan?.status).toBe("completed");
  });

  it("keeps validation session in progress until validation decides, then accepts explicit completed", () => {
    const validating = exactPlan({
      validationSessionId: "validation-session",
      tasks: exactTasks.map((task) => ({ ...task, status: "completed" })),
    });
    const restored = sessionSlice.reducer(
      sessionSlice.getInitialState(),
      sessionSlice.actions.newSession({
        sessionId: "validation-session",
        title: "Coordinator fleet plan",
        workspaceDirectory: "/workspace",
        history: [],
        plan: validating,
      } as any),
    );
    expect(restored.plan?.status).toBe("in_progress");
    const decided = sessionSlice.reducer(
      restored,
      sessionSlice.actions.setPlan({
        ...validating,
        status: "completed",
      } as any),
    );
    expect(decided.plan?.status).toBe("completed");
  });
});
