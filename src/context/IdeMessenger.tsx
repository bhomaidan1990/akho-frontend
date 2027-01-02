import { loadRuntimeConfig, RuntimeConfig } from "../config";
import { isTrustedMessage } from "../util/isTrustedMessage";
import { ChatMessage, IDE, PromptLog } from "@akho/contracts";
import type {
  FromWebviewProtocol,
  ToCoreProtocol,
  ToWebviewProtocol,
} from "@akho/contracts/protocol";
import { Message } from "@akho/contracts/protocol/messenger";
import { MessageIde } from "@akho/contracts/protocol/messenger/messageIde";
import {
  GeneratorReturnType,
  GeneratorYieldType,
  WebviewGeneratorMessage,
  WebviewSingleMessage,
} from "@akho/contracts/protocol/util";
import protocol from "../../contracts/protocol.json";
import { createContext } from "react";
import { v4 as uuidv4 } from "uuid";

export type ManagedPlanFileProtocol = {
  writeManagedPlanFile: [{ path: string; contents: string }, void];
  deleteManagedPlanFile: [{ path: string }, void];
};

export type ComputerControlConsentRequest = {
  action: "grant" | "revoke" | "status";
  sessionId: string;
  capability: "computer_control";
  leaseId?: string;
};
export type ComputerControlConsentResult = {
  consented: boolean;
  sessionId: string;
  capability: "computer_control";
  leaseId?: string;
  expiresAt?: number;
};
export type ComputerControlConsentProtocol = {
  "computer-control/consent": [
    ComputerControlConsentRequest,
    ComputerControlConsentResult,
  ];
};
export type FrontendProtocol = FromWebviewProtocol &
  ManagedPlanFileProtocol &
  ComputerControlConsentProtocol;

export interface IIdeMessenger {
  post<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    messageId?: string,
    attempt?: number,
  ): void;

  respond<T extends keyof ToWebviewProtocol>(
    messageType: T,
    data: ToWebviewProtocol[T][1],
    messageId: string,
  ): void;

  request<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    signal?: AbortSignal,
  ): Promise<WebviewSingleMessage<FrontendProtocol[T][1]>>;

  streamRequest<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    cancelToken?: AbortSignal,
  ): AsyncGenerator<
    GeneratorYieldType<FrontendProtocol[T][1]>[],
    GeneratorReturnType<FrontendProtocol[T][1]> | undefined
  >;

  llmStreamChat(
    msg: ToCoreProtocol["llm/streamChat"][0],
    cancelToken: AbortSignal,
  ): AsyncGenerator<ChatMessage[], PromptLog | undefined>;

  ide: IDE;
}

const HANDSHAKE_TIMEOUT_MS = 10000;
const MAX_RECONNECT_ATTEMPTS = 8;
const REPLAYABLE_MESSAGE_TYPES = new Set([
  "abort",
  "config/updateSelectedModel",
  "config/updateSharedConfig",
  "diagnostics/setMode",
]);
const LATEST_STATE_MESSAGE_TYPES = new Set([
  "config/updateSelectedModel",
  "config/updateSharedConfig",
  "diagnostics/setMode",
]);

type ConnectionState =
  "connecting" | "open" | "reconnecting" | "closed" | "failed";
type QueueEntry = {
  text: string;
  messageType: string;
  messageId: string;
  onDrop?: (reason: string) => void;
};

export class IdeMessenger implements IIdeMessenger {
  ide: IDE;
  private socket: WebSocket | undefined;
  private queue: QueueEntry[] = [];
  private closed = false;
  private connecting = false;
  private attemptCount = 0;
  private state: ConnectionState = "closed";
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private handshakeTimer: ReturnType<typeof setTimeout> | undefined;
  private pending = new Map<string, (reason: string) => void>();
  private generation = 0;
  private hasOpened = false;
  private windowHandler: ((event: MessageEvent) => void) | undefined;

  constructor(private configOverride?: RuntimeConfig) {
    this.ide = new MessageIde(
      async (messageType, data) => {
        const result = await this.request(messageType, data);
        if (result.status === "error") {
          throw new Error(result.error);
        }
        return result.content;
      },
      () => {},
    );
    if (typeof window !== "undefined") {
      this.windowHandler = (event) => {
        if (event.origin !== window.location.origin) return;
        const data = event.data;
        if (data?.type === "akho/chat" && data.messageType) {
          window.dispatchEvent(
            new MessageEvent("message", {
              data: {
                messageType: String(data.messageType).replace(
                  /^desktop\//,
                  "host/",
                ),
                data: data.data,
                messageId: data.messageId,
              },
            }),
          );
          return;
        }
        if (data?.type !== "akho/workspace" || !data.workspaceId) return;
        if (this.configOverride?.workspaceId === data.workspaceId) return;
        this.configOverride = {
          ...(this.configOverride ?? {}),
          workspaceId: data.workspaceId,
        };
        this.switchWorkspace();
      };
      window.addEventListener("message", this.windowHandler);
    }
    void this.connect();
  }

  close() {
    this.closed = true;
    this.generation++;
    this.clearTimers();
    this.settlePending("Connection closed");
    this.dropQueue("Connection closed");
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      this.detach(socket);
      socket.close();
    }
    if (this.windowHandler && typeof window !== "undefined") {
      window.removeEventListener("message", this.windowHandler);
      this.windowHandler = undefined;
    }
    this.setState("closed");
  }

  private switchWorkspace() {
    this.hasOpened = false;
    this.generation++;
    this.attemptCount = 0;
    this.clearTimers();
    this.settlePending("Workspace changed");
    this.dropQueue("Workspace changed");
    const socket = this.socket;
    this.socket = undefined;
    if (socket) {
      this.detach(socket);
      socket.close();
    }
    void this.connect();
  }

  private setState(state: ConnectionState) {
    this.state = state;
    if (typeof window === "undefined") return;
    window.dispatchEvent(
      new CustomEvent("akho/connection", {
        detail: { state, attempt: this.attemptCount },
      }),
    );
  }

  private clearTimers() {
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.handshakeTimer);
    this.reconnectTimer = undefined;
    this.handshakeTimer = undefined;
  }

  private detach(socket: WebSocket) {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
  }

  private settlePending(reason: string) {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const settle of pending) settle(reason);
  }

  private dropQueue(reason: string, keepReplayable = false) {
    const kept: QueueEntry[] = [];
    for (const entry of this.queue) {
      if (keepReplayable && REPLAYABLE_MESSAGE_TYPES.has(entry.messageType)) {
        kept.push(entry);
      } else if (entry.onDrop) {
        entry.onDrop(reason);
      } else {
        console.error(`Dropped queued ${entry.messageType} message: ${reason}`);
      }
    }
    this.queue = kept;
  }

  private scheduleReconnect() {
    if (this.closed) return;
    if (this.attemptCount >= MAX_RECONNECT_ATTEMPTS) {
      this.dropQueue("Connection failed");
      this.setState("failed");
      return;
    }
    this.attemptCount++;
    this.setState("reconnecting");
    const delay = Math.min(1000 * 2 ** (this.attemptCount - 1), 10000);
    this.reconnectTimer = setTimeout(
      () => {
        this.reconnectTimer = undefined;
        void this.connect();
      },
      delay + Math.random() * delay * 0.3,
    );
  }

  private async connect() {
    if (this.closed || this.connecting) return;
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.CONNECTING ||
        this.socket.readyState === WebSocket.OPEN)
    ) {
      return;
    }
    this.connecting = true;
    try {
      let generation: number;
      do {
        generation = this.generation;
        await this.connectOnce(generation);
      } while (generation !== this.generation && !this.closed);
    } catch {
      if (!this.closed) {
        this.dropQueue("Connection failed", true);
        this.setState("closed");
        this.scheduleReconnect();
      }
    } finally {
      this.connecting = false;
    }
  }

  private async connectOnce(generation: number) {
    let config = this.configOverride;
    if (!config) {
      let configTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        config = await Promise.race([
          loadRuntimeConfig(),
          new Promise<RuntimeConfig>((resolve) => {
            configTimer = setTimeout(() => resolve({}), HANDSHAKE_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(configTimer);
      }
    }
    const backendUrl = (config.backendUrl ?? "").replace(/\/$/, "");
    let workspaceId = config.workspaceId || undefined;
    const fetchController = new AbortController();
    const fetchTimer = setTimeout(
      () => fetchController.abort(),
      HANDSHAKE_TIMEOUT_MS,
    );
    try {
      const res = await fetch(`${backendUrl}/api/workspaces`, {
        signal: fetchController.signal,
      });
      if (res.ok) {
        const body = await res.json();
        const workspaces = body.workspaces ?? [];
        const entry = workspaceId
          ? workspaces.find((w: any) => w.id === workspaceId)
          : workspaces[0];
        if (entry && generation === this.generation) {
          workspaceId = entry.id;
          window.workspacePaths = [entry.hostPath ?? entry.path];
          window.windowId = entry.id;
        }
      }
    } catch {
      // Backend may still accept the socket with its default workspace.
    } finally {
      clearTimeout(fetchTimer);
    }
    if (
      this.closed ||
      generation !== this.generation ||
      typeof window === "undefined"
    ) {
      return;
    }
    const base = backendUrl
      ? backendUrl.replace(/^http/, "ws")
      : `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`;
    const query = workspaceId
      ? `?workspace=${encodeURIComponent(workspaceId)}`
      : "";
    const socket = new WebSocket(`${base}/ws${query}`);
    this.socket = socket;
    this.setState("connecting");
    let opened = false;
    let settled = false;
    const fail = (reason: string) => {
      if (settled || this.socket !== socket) return;
      settled = true;
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
      this.socket = undefined;
      this.detach(socket);
      socket.close();
      if (opened) this.settlePending("Connection lost");
      this.dropQueue(reason, true);
      this.setState("closed");
      this.scheduleReconnect();
    };
    this.handshakeTimer = setTimeout(() => {
      if (!opened) fail("WebSocket handshake timed out");
    }, HANDSHAKE_TIMEOUT_MS);
    socket.onopen = () => {
      if (this.socket !== socket || this.closed) return;
      opened = true;
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = undefined;
      this.attemptCount = 0;
      this.setState("open");
      const reconnected = this.hasOpened;
      this.hasOpened = true;
      for (const entry of this.queue.splice(0)) {
        if (reconnected && !REPLAYABLE_MESSAGE_TYPES.has(entry.messageType)) {
          if (entry.onDrop) entry.onDrop("Connection lost");
          else {
            console.error(
              `Dropped queued ${entry.messageType} message: Connection lost`,
            );
          }
          continue;
        }
        try {
          socket.send(entry.text);
        } catch {
          if (entry.onDrop) entry.onDrop("Connection lost");
          else {
            console.error(
              `Dropped queued ${entry.messageType} message: Connection lost`,
            );
          }
        }
      }
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      let msg: any;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.messageType === "akho/hello" && msg.data?.workspace) {
        window.workspacePaths = [
          msg.data.workspace.hostPath ?? msg.data.workspace.path,
        ];
        window.windowId = msg.data.workspace.id;
      }
      window.dispatchEvent(new MessageEvent("message", { data: msg }));
    };
    socket.onerror = () => {
      if (!opened) fail("WebSocket connection failed");
    };
    socket.onclose = () => {
      fail(opened ? "Connection lost" : "WebSocket connection failed");
    };
  }

  private _postToIde(
    messageType: string,
    data: any,
    messageId: string = uuidv4(),
    onDrop?: (reason: string) => void,
  ) {
    const msg: Message & { schemaVersion: number } = {
      messageId,
      messageType,
      data,
      schemaVersion: protocol.schemaVersion,
    };
    const text = JSON.stringify(msg);
    if (
      messageType.startsWith("host/") &&
      messageType !== "host/requestContextGrowth" &&
      typeof window !== "undefined" &&
      window.parent !== window
    ) {
      window.parent.postMessage(text, window.location.origin);
      return;
    }
    if (this.socket?.readyState === WebSocket.OPEN) {
      try {
        this.socket.send(text);
      } catch {
        onDrop?.("Connection lost");
        if (!onDrop) {
          console.error(`Dropped ${messageType} message: Connection lost`);
        }
      }
      return;
    }
    if (this.closed) {
      onDrop?.("Connection closed");
      if (!onDrop) {
        console.error(`Dropped ${messageType} message: Connection closed`);
      }
      return;
    }
    if (this.queue.some((entry) => entry.messageId === messageId)) {
      onDrop?.("Duplicate queued message");
      return;
    }
    if (LATEST_STATE_MESSAGE_TYPES.has(messageType)) {
      this.queue = this.queue.filter(
        (entry) => entry.messageType !== messageType,
      );
    }
    this.queue.push({ text, messageType, messageId, onDrop });
    if (this.state === "failed") {
      this.attemptCount = 0;
      void this.connect();
    }
  }

  post<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    messageId?: string,
    attempt: number = 0,
  ) {
    void attempt;
    try {
      this._postToIde(messageType, data, messageId);
    } catch (error) {
      console.error(`Message ${messageType} could not be sent.`, error);
    }
  }

  respond<T extends keyof ToWebviewProtocol>(
    messageType: T,
    data: ToWebviewProtocol[T][1],
    messageId: string,
  ) {
    this._postToIde(messageType, data, messageId);
  }

  request<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    signal?: AbortSignal,
  ): Promise<WebviewSingleMessage<FrontendProtocol[T][1]>> {
    const messageId = uuidv4();

    return new Promise((resolve) => {
      let settled = false;
      const settle = (result: WebviewSingleMessage<FrontendProtocol[T][1]>) => {
        if (settled) return;
        settled = true;
        this.pending.delete(messageId);
        signal?.removeEventListener("abort", cancel);
        window.removeEventListener("message", handler);
        resolve(result);
      };
      const settleError = (error: string) =>
        settle({
          done: true,
          status: "error",
          error,
        } as WebviewSingleMessage<FrontendProtocol[T][1]>);
      this.pending.set(messageId, settleError);
      const cancelled = {
        done: true,
        status: "error",
        error: "Request cancelled",
      } as WebviewSingleMessage<FrontendProtocol[T][1]>;
      const cancel = () => {
        this.post("abort", undefined, messageId);
        settle(cancelled);
      };
      const handler = (event: any) => {
        if (isTrustedMessage(event) && event.data.messageId === messageId) {
          settle(
            event.data.data as WebviewSingleMessage<FrontendProtocol[T][1]>,
          );
        }
      };
      if (signal?.aborted) {
        settle(cancelled);
        return;
      }
      window.addEventListener("message", handler);

      signal?.addEventListener("abort", cancel, { once: true });
      this._postToIde(messageType, data, messageId, settleError);
    });
  }

  /**
   * Because of weird type stuff, we're actually yielding an array of the things
   * that are streamed. For example, if the return type here says
   * AsyncGenerator<ChatMessage>, then it's actually AsyncGenerator<ChatMessage[]>.
   * This needs to be handled by the caller.
   *
   * Using unknown for now to make this more explicit
   */
  async *streamRequest<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    cancelToken?: AbortSignal,
  ): AsyncGenerator<
    GeneratorYieldType<FrontendProtocol[T][1]>[],
    GeneratorReturnType<FrontendProtocol[T][1]> | undefined
  > {
    if (cancelToken?.aborted) return undefined;
    const messageId = uuidv4();

    const buffer: GeneratorYieldType<FrontendProtocol[T][1]>[] = [];
    let index = 0;
    let done = false;
    let returnVal: GeneratorReturnType<FrontendProtocol[T][1]> | undefined =
      undefined;
    let error: string | null = null;

    // This handler receieves individual WebviewMessengerResults
    // And pushes them to buffer
    const handler = (event: {
      data: Message<
        WebviewGeneratorMessage<
          GeneratorYieldType<FrontendProtocol[T][1]>,
          GeneratorReturnType<FrontendProtocol[T][1]>
        >
      >;
      source?: unknown;
      origin?: string;
    }) => {
      if (isTrustedMessage(event) && event.data.messageId === messageId) {
        const responseData = event.data.data;
        if ("error" in responseData) {
          error = responseData.error;
          return;
          // throw new Error(responseData.error);
        }
        if (responseData.done) {
          done = true;
          returnVal = responseData.content;
        } else {
          buffer.push(responseData.content);
        }
      }
    };
    window.addEventListener("message", handler);
    this.pending.set(messageId, (reason) => {
      error = reason;
    });

    let abortAt: number | undefined;
    const handleAbort = () => {
      abortAt = Date.now();
      this.post("abort", undefined, messageId);
    };
    cancelToken?.addEventListener("abort", handleAbort);

    try {
      this._postToIde(messageType, data, messageId, (reason) => {
        error = reason;
      });
      while (!done) {
        if (error) {
          throw new Error(error);
        }
        if (cancelToken?.aborted) {
          abortAt ??= Date.now();
          if (Date.now() - abortAt > 6000) {
            return undefined;
          }
        } else if (buffer.length > index) {
          const chunks = buffer.slice(index);
          index = buffer.length;
          yield chunks;
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      if (buffer.length > index) {
        const chunks = buffer.slice(index);
        yield chunks;
      }

      if (!returnVal) {
        return undefined;
      }
      return returnVal;
    } finally {
      this.pending.delete(messageId);
      window.removeEventListener("message", handler);
      cancelToken?.removeEventListener("abort", handleAbort);
    }
  }

  async *llmStreamChat(
    msg: ToCoreProtocol["llm/streamChat"][0],
    cancelToken: AbortSignal,
  ): AsyncGenerator<ChatMessage[], PromptLog | undefined> {
    const gen = this.streamRequest("llm/streamChat", msg, cancelToken);

    let next = await gen.next();
    while (!next.done) {
      yield next.value;
      next = await gen.next();
    }
    return next.value;
  }
}

let sharedMessenger: IdeMessenger | undefined;

export function sharedIdeMessenger(): IdeMessenger {
  sharedMessenger ??= new IdeMessenger();
  return sharedMessenger;
}

export const IdeMessengerContext =
  createContext<IIdeMessenger>(sharedIdeMessenger());

export const IdeMessengerProvider: React.FC<{
  children: React.ReactNode;
  messenger?: IIdeMessenger;
}> = ({ children, messenger = sharedIdeMessenger() }) => {
  return (
    <IdeMessengerContext.Provider value={messenger}>
      {children}
    </IdeMessengerContext.Provider>
  );
};
