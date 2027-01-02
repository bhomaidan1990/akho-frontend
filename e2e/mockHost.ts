import type { Page } from "@playwright/test";

// Shared e2e host: the app talks to the backend over WebSocket
// (src/context/IdeMessenger.tsx), so the mock replaces WebSocket and the
// workspace lookup fetch. The old window.vscode mock was never read.
export const mockModel = {
  model: "mock",
  provider: "mock",
  title: "E2E Mock Model",
  underlyingProviderName: "mock",
  capabilities: { tools: true },
};

export async function installMockHost(
  page: Page,
  tools: unknown[] = [],
): Promise<void> {
  await page.addInitScript(
    ({ model, tools }) => {
      const storageKey = "__akhoE2EHostState";
      const hostState = JSON.parse(
        window.localStorage.getItem(storageKey) ?? "{}",
      );
      hostState.messages ??= [];
      const persistHostState = () => {
        window.localStorage.setItem(storageKey, JSON.stringify(hostState));
      };
      (window as any).__akhoE2EHostState = hostState;

      const roles = [
        "chat",
        "apply",
        "edit",
        "summarize",
        "autocomplete",
        "rerank",
        "embed",
      ];
      const config = {
        slashCommands: [],
        tools,
        mcpServerStatuses: [],
        modelsByRole: Object.fromEntries(
          roles.map((role) => [role, role === "chat" ? [model] : []]),
        ),
        selectedModelByRole: Object.fromEntries(
          roles.map((role) => [role, role === "chat" ? model : null]),
        ),
        rules: [],
        experimental: {},
        ui: {},
      };

      const originalFetch = window.fetch.bind(window);
      window.fetch = (async (input: any, init?: any) => {
        const url = String(input?.url ?? input);
        if (url.includes("/api/workspaces")) {
          return new Response(
            JSON.stringify({
              workspaces: [{ id: "e2e", path: "/workspace", name: "e2e" }],
            }),
            { headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("config.json")) {
          return new Response("{}", {
            headers: { "Content-Type": "application/json" },
          });
        }
        return originalFetch(input, init);
      }) as typeof window.fetch;

      const streamTimers = new Map<string, number[]>();

      class MockWebSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        readyState = 0;
        onopen: (() => void) | null = null;
        onmessage: ((event: { data: string }) => void) | null = null;
        onclose: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(public url: string) {
          window.setTimeout(() => {
            this.readyState = 1;
            this.onopen?.();
          }, 0);
        }
        close() {
          this.readyState = 3;
        }
        private reply(messageId: string, data: unknown) {
          this.onmessage?.({
            data: JSON.stringify({ messageId, messageType: "reply", data }),
          });
        }
        send(text: string) {
          const message = JSON.parse(text) as {
            messageType: string;
            messageId?: string;
            data?: any;
          };
          hostState.messages.push({
            messageType: message.messageType,
            messageId: message.messageId,
            data: message.data,
          });

          if (message.messageType === "history/save") {
            hostState.savedSession = message.data;
          }
          if (message.messageType === "abort" && message.messageId) {
            (streamTimers.get(message.messageId) ?? []).forEach((t) =>
              window.clearTimeout(t),
            );
            streamTimers.delete(message.messageId);
            persistHostState();
            return;
          }
          if (message.messageType === "llm/streamChat" && message.messageId) {
            const messageId = message.messageId;
            const chunks =
              (window as any).__continueE2EReply?.(message.data) ?? [
                { role: "assistant", content: "E2E assistant response" },
              ];
            const delay = (window as any).__continueE2EReplyDelayMs ?? 25;
            streamTimers.set(messageId, [
              window.setTimeout(
                () =>
                  chunks.forEach((content: unknown) =>
                    this.reply(messageId, { done: false, content }),
                  ),
                delay,
              ),
              window.setTimeout(
                () =>
                  this.reply(messageId, { done: true, content: undefined }),
                delay + 25,
              ),
            ]);
            persistHostState();
            return;
          }
          if (!message.messageId) {
            persistHostState();
            return;
          }

          let content: unknown;
          switch (message.messageType) {
            case "config/getSerializedProfileInfo":
              content = {
                profileId: "local",
                profiles: [{ id: "local", title: "Local" }],
                result: { config, errors: [], configLoadInterrupted: false },
              };
              break;
            case "history/load":
              content = hostState.savedSession ?? {
                sessionId: message.data.id,
                title: "E2E Session",
                workspaceDirectory: "",
                history: [],
              };
              break;
            case "getWorkspaceDirs":
              content = ["/workspace"];
              break;
            case "history/list":
              content = [];
              break;
            case "context/getSymbolsForFiles":
              content = {};
              break;
            case "llm/complete":
              content = JSON.stringify({
                schemaVersion: 1,
                band: "single_step",
                estimatedSteps: 1,
                independentSubtasks: 0,
                dependencyDepth: 0,
                ambiguity: "low",
                risk: "low",
                contextPressure: "low",
                needsInvestigation: false,
                splitRecommended: false,
                planRecommended: false,
                explicitPlanRequest: false,
                confidence: 1,
                rationale: "Single bounded step.",
                subtaskOutline: [],
              });
              break;
            case "llm/compileChat":
              content = {
                compiledChatMessages: message.data.messages,
                didPrune: false,
                contextPercentage: 0.1,
              };
              break;
            case "audit/append": {
              const { sessionId: _sessionId, ...entry } = message.data;
              content = {
                ...entry,
                seq: 1,
                prevHash: "0".repeat(64),
                hash: "f".repeat(64),
              };
              break;
            }
            case "tools/evaluatePolicy":
              content = {
                policy: message.data.basePolicy,
                displayValue: undefined,
              };
              break;
            case "tools/call": {
              content = (window as any).__continueE2EToolCall(message.data);
              const events =
                (window as any).__continueE2EToolEvents?.(message.data) ?? [];
              for (const event of events) {
                window.setTimeout(
                  () =>
                    this.onmessage?.({
                      data: JSON.stringify({
                        messageId: crypto.randomUUID(),
                        messageType: event.messageType,
                        data: event.data,
                      }),
                    }),
                  event.delayMs ?? 0,
                );
              }
              break;
            }
            case "plan/snapshot":
              content = {
                snapshot: "a".repeat(40),
                diff: message.data.since ? "-expect(total).toBe(3)" : "",
              };
              break;
            case "tools/preprocessArgs":
              content = { preprocessedArgs: undefined };
              break;
            case "stats/getTokensPerDay":
              content = [{ day: "2026-12-29", promptTokens: 120, generatedTokens: 80 }];
              break;
            case "stats/getTokensPerModel":
              content = [{ model: "mock", promptTokens: 120, generatedTokens: 80 }];
              break;
            case "memory/list":
            case "memory/suggestions":
              content = [];
              break;
            default:
              content = undefined;
          }
          const { messageId } = message;
          const replyDelay =
            message.messageType === "tools/call"
              ? ((window as any).__continueE2EToolDelayMs ?? 0)
              : 0;
          window.setTimeout(
            () =>
              this.reply(messageId, { status: "success", content, done: true }),
            replyDelay,
          );
          persistHostState();
        }
      }
      (window as any).WebSocket = MockWebSocket;
    },
    { model: mockModel, tools },
  );
}
