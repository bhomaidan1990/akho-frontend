import { ChatMessage, IDE, PromptLog } from "@akho/contracts";
import { ToCoreProtocol, ToWebviewProtocol } from "@akho/contracts/protocol";
import { Message } from "@akho/contracts/protocol/messenger";
import { MessageIde } from "@akho/contracts/protocol/messenger/messageIde";
import {
  GeneratorReturnType,
  GeneratorYieldType,
  WebviewSingleMessage,
} from "@akho/contracts/protocol/util";
import { FrontendProtocol, IIdeMessenger } from "./IdeMessenger";

type MockResponses = Partial<{
  [K in keyof FrontendProtocol]: FrontendProtocol[K][1];
}>;

export type MockResponseHandler<T extends keyof FrontendProtocol> = (
  input: FrontendProtocol[T][0],
) => Promise<FrontendProtocol[T][1]>;

type MockResponseHandlers = Partial<{
  [K in keyof FrontendProtocol]: MockResponseHandler<K>;
}>;

const DEFAULT_MOCK_CORE_RESPONSES: MockResponses = {
  "tools/approve": { approved: true },
  fileExists: true,
  getCurrentFile: {
    isUntitled: false,
    contents: "Current file contents",
    path: "file:///Users/user/workspace1/current_file.py",
  },
  getWorkspaceDirs: [
    "file:///Users/user/workspace1",
    "file:///Users/user/workspace2",
  ],
  "history/list": [],
  "stats/getProviderUsage": [],
  "webReader/getStatus": { hasKey: false, mode: "free" },
  "webSearch/getStatus": {
    engines: [
      {
        id: "exa",
        state: "ready",
        message: "Keyless MCP, rate limited. Optional API key.",
        hasKey: false,
        connected: false,
      },
      {
        id: "ddgs",
        state: "needs-setup",
        message: "Needs setup: install ddgs.",
        connected: false,
      },
      {
        id: "ddgs-duckduckgo",
        state: "needs-setup",
        message: "Needs setup: install ddgs.",
        connected: false,
      },
      {
        id: "crawl4ai",
        state: "needs-setup",
        message: "Needs setup: add a Crawl4AI API key.",
        hasKey: false,
        connected: false,
      },
    ],
    effectiveOrder: ["exa", "ddgs", "ddgs-duckduckgo", "crawl4ai"],
  },
  "webSearch/connect": { engine: "exa", message: "Connected." },
  "history/search": [],
  "history/export": { filename: "session.md", content: "# Session\n" },
  "memory/list": [],
  "memory/suggestions": [],
  "memory/learn": undefined,
  "memory/enabled": false,
  "audit/list": {
    entries: [],
    total: 0,
    verification: { ok: true, checked: 0 },
  },
  "subagents/planExecution": { found: false },
  "subagents/getOrchestrationState": {
    availability: {
      researchWorkers: {
        active: false,
        status: "disabled",
        explanation:
          "Read-only research workers are off. Enable “Enable read-only research workers” in Settings > Subagents. No research workers can start.",
      },
      writeWorkers: {
        active: false,
        status: "disabled",
        explanation:
          "Isolated write workers are off. Enable “Enable isolated write workers” in Settings > Subagents. No write worker can start.",
      },
      researchPlanDecomposition: {
        active: false,
        status: "disabled",
        explanation:
          "Task decomposition is off (disabled). Research plans use the single-agent fallback and start no workers.",
      },
      writePlanDecomposition: {
        active: false,
        status: "disabled",
        explanation:
          "Task decomposition is off (disabled). Write plans are blocked before any worker starts.",
      },
      parallelResearchPlanSubtasks: {
        active: false,
        status: "requires",
        explanation:
          "Parallel research-plan subtasks require “Enable task decomposition”. No decomposed research worker starts until that prerequisite is enabled.",
      },
      researchBatchWorkers: {
        active: false,
        status: "disabled",
        explanation:
          "Regular multi-task research batches cannot start because read-only research workers are off. Enable “Enable read-only research workers” in Settings > Subagents. The configured cap is 3 workers once enabled.",
      },
      asynchronousResearchLaunch: {
        active: false,
        status: "disabled",
        explanation:
          "Asynchronous research launch is off. Research calls wait for workers to finish before returning.",
      },
      runTrackingAndControl: {
        active: false,
        status: "disabled",
        explanation:
          "Run inspection, cancellation, and retry controls are off. Enable “Enable async research, run tracking, and parallel writers” in Settings > Subagents.",
      },
      parallelWriters: {
        active: false,
        status: "disabled",
        explanation:
          "Parallel writing is off; writes remain single-worker. Enable “Enable async research, run tracking, and parallel writers” to activate parallel write scheduling.",
      },
      hostTestExecution: {
        active: false,
        status: "disabled",
        explanation:
          "Write workers cannot run repository tests with host permissions. Their test-execution tool remains blocked.",
      },
      fleet: {
        active: false,
        status: "requires",
        explanation:
          "Fleet is not active. Enable read-only research workers, isolated write workers, task decomposition, parallel research-plan subtasks, async research, run tracking, and parallel writers in Settings > Subagents. Until then only the individually enabled capabilities above can start, and no fleet batch starts.",
      },
      researchWorkerLimit: 3,
      writerLimit: 2,
    },
    selectedModel: null,
    research: null,
    writes: null,
    unavailableReason:
      "No chat model is selected. Select a chat model to inspect its execution capacity.",
  },
  "history/save": undefined,
  "config/getSerializedProfileInfo": {
    profileId: "local",
    profiles: [],
    result: {
      config: {
        tools: [],
        slashCommands: [],
        mcpServerStatuses: [],
        modelsByRole: {
          chat: [],
          apply: [],
          edit: [],
          summarize: [],
          autocomplete: [],
          rerank: [],
          embed: [],
        },
        selectedModelByRole: {
          chat: null,
          apply: null,
          edit: null,
          summarize: null,
          autocomplete: null,
          rerank: null,
          embed: null,
        },
        rules: [],
      },
      errors: [],
      configLoadInterrupted: false,
    },
  },
  "chatDescriber/describe": { title: "Session summary" },
  applyToFile: undefined,
  writeManagedPlanFile: undefined,
  deleteManagedPlanFile: undefined,
  acceptDiff: undefined,
  readFile: "File contents",
  "tools/call": {
    contextItems: [
      {
        content: "Tool call executed successfully",
        name: "Tool Result",
        description: "Mock tool result",
      },
    ],
  },
  "context/getSymbolsForFiles": {},
  "tools/preprocessArgs": {
    preprocessedArgs: undefined,
  },
  "tools/journal": [],
  "tools/abort": { aborted: true },
  "plan/snapshot": { snapshot: "a".repeat(40), diff: "", state: "same" },
  "llm/compileChat": {
    compiledChatMessages: [],
    didPrune: false,
    contextPercentage: 0.5,
  },
};

const DEFAULT_MOCK_CORE_RESPONSE_HANDLERS: MockResponseHandlers = {
  "llm/complete": async (data) => {
    if (data.prompt.startsWith("Judge this plan sub-task")) {
      return JSON.stringify({
        verdict: "PASS",
        rationale: "Evidence satisfies the task.",
      });
    }
    throw new Error("MockIdeMessenger: No llm/complete response defined");
  },
  "config/updateSharedConfig": async (data) => data,
  "audit/append": async (data) => {
    // Mirror core: raw sessionId is never persisted/returned.
    const { sessionId: _sessionId, ...entry } = data;
    return {
      ...entry,
      seq: 1,
      prevHash: "0".repeat(64),
      hash: "f".repeat(64),
    };
  },
  "tools/evaluatePolicy": async (data) => {
    return {
      policy: data.basePolicy,
      displayValue: undefined,
    };
  },
};

const DEFAULT_CHAT_RESPONSE: ChatMessage[] = [
  {
    role: "assistant",
    content: "This is a test",
  },
];
export class MockIdeMessenger implements IIdeMessenger {
  ide: IDE;

  constructor() {
    this.ide = new MessageIde(
      async (messageType, data) => {
        const response = await this.request.bind(this)(messageType, data);
        if (response.status === "error") {
          throw new Error(response.error);
        } else {
          return response.content;
        }
      },
      (messageType, callback) => {
        return;
      },
    );
  }

  /**
   * Simulates a message being sent from the IDE to the webview
   * @param messageType The type of message to send
   * @param data The data to send with the message
   */
  mockMessageToWebview<T extends keyof ToWebviewProtocol>(
    messageType: T,
    data: ToWebviewProtocol[T][0],
  ): void {
    // Create a message object that matches what the useWebviewListener hook expects
    const messageData: Message<ToWebviewProtocol[T][0]> = {
      messageType,
      data,
      messageId: `mock-${Date.now()}-${Math.random().toString(36).substring(2)}`,
    };

    // Dispatch a custom message event that the window event listener will pick up
    window.dispatchEvent(
      new MessageEvent("message", {
        data: messageData,
        origin: window.location.origin,
      }),
    );
  }

  responses: MockResponses = { ...DEFAULT_MOCK_CORE_RESPONSES };
  responseHandlers: MockResponseHandlers = {
    ...DEFAULT_MOCK_CORE_RESPONSE_HANDLERS,
  };
  chatResponse: ChatMessage[] = DEFAULT_CHAT_RESPONSE;
  chatStreamDelay: number = 0;
  setChatResponseText(text: string): void {
    this.chatResponse = [
      {
        role: "assistant",
        content: text,
      },
    ];
  }

  async *llmStreamChat(
    msg: ToCoreProtocol["llm/streamChat"][0],
    cancelToken: AbortSignal,
  ): AsyncGenerator<ChatMessage[], PromptLog | undefined> {
    for (const response of this.chatResponse) {
      if (cancelToken.aborted) {
        console.log("MockIdeMessenger: Stream aborted");
        return undefined;
      }
      console.log(
        "MockIdeMessenger: Yielding chunk",
        JSON.stringify(response, null, 2),
      );
      yield [response];
      if (this.chatStreamDelay > 0) {
        await new Promise((resolve) =>
          setTimeout(resolve, this.chatStreamDelay),
        );
      }
    }
    return undefined;
  }

  post<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    messageId?: string,
    attempt?: number,
  ): void {}

  async request<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
  ): Promise<WebviewSingleMessage<FrontendProtocol[T][1]>> {
    const handler = this.responseHandlers[messageType];
    const explicitResponse =
      messageType in this.responses &&
      this.responses[messageType] !== DEFAULT_MOCK_CORE_RESPONSES[messageType];
    if (
      handler &&
      !(
        explicitResponse &&
        handler === DEFAULT_MOCK_CORE_RESPONSE_HANDLERS[messageType]
      )
    ) {
      const content = await handler(data);
      return {
        status: "success",
        content,
        done: true,
      };
    }
    if (messageType in this.responses) {
      const content = this.responses[messageType];
      return {
        status: "success",
        content,
        done: true,
      };
    }
    console.error(messageType);
    throw new Error(
      "MockIdeMessenger: No response handler or response defined for " +
        messageType,
    );
  }

  respond<T extends keyof ToWebviewProtocol>(
    messageType: T,
    data: ToWebviewProtocol[T][1],
    messageId: string,
  ): void {}

  async *streamRequest<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    cancelToken?: AbortSignal,
  ): AsyncGenerator<
    GeneratorYieldType<FrontendProtocol[T][1]>[],
    GeneratorReturnType<FrontendProtocol[T][1]> | undefined
  > {
    return undefined;
  }

  resetMocks(): void {
    this.responses = { ...DEFAULT_MOCK_CORE_RESPONSES };
    this.responseHandlers = { ...DEFAULT_MOCK_CORE_RESPONSE_HANDLERS };
    this.chatResponse = DEFAULT_CHAT_RESPONSE;
    this.chatStreamDelay = 0;
  }
}
