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

export type FrontendProtocol = FromWebviewProtocol & ManagedPlanFileProtocol;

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

export class IdeMessenger implements IIdeMessenger {
  ide: IDE;
  private socket: WebSocket | undefined;
  private queue: string[] = [];
  private reconnectMs = 1000;
  private closed = false;
  private connecting = false;
  private reconnectAfterClose = false;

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
      window.addEventListener("message", (event) => {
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
        if (this.socket && this.socket.readyState !== WebSocket.CLOSED) {
          this.reconnectAfterClose = true;
          this.socket.close();
        } else {
          void this.connect();
        }
      });
    }
    void this.connect();
  }

  close() {
    this.closed = true;
    this.reconnectAfterClose = false;
    this.socket?.close();
  }

  private async connect() {
    if (this.connecting) return;
    if (
      this.socket &&
      (this.socket.readyState === WebSocket.CONNECTING ||
        this.socket.readyState === WebSocket.OPEN)
    ) {
      return;
    }
    this.connecting = true;
    try {
      await this.connectOnce();
    } finally {
      this.connecting = false;
    }
  }

  private async connectOnce() {
    const config = this.configOverride ?? (await loadRuntimeConfig());
    const backendUrl = (config.backendUrl ?? "").replace(/\/$/, "");
    let workspaceId = config.workspaceId || undefined;
    try {
      const res = await fetch(`${backendUrl}/api/workspaces`);
      if (res.ok) {
        const body = await res.json();
        const workspaces = body.workspaces ?? [];
        const entry = workspaceId
          ? workspaces.find((w: any) => w.id === workspaceId)
          : workspaces[0];
        if (entry) {
          workspaceId = entry.id;
          window.workspacePaths = [entry.hostPath ?? entry.path];
          window.windowId = entry.id;
        }
      }
    } catch {
      // Backend may still accept the socket with its default workspace.
    }
    if (this.closed || typeof window === "undefined") return;
    const base = backendUrl
      ? backendUrl.replace(/^http/, "ws")
      : `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`;
    const query = workspaceId
      ? `?workspace=${encodeURIComponent(workspaceId)}`
      : "";
    const socket = new WebSocket(`${base}/ws${query}`);
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket) return;
      window.dispatchEvent(
        new CustomEvent("akho/connection", { detail: { state: "open" } }),
      );
      this.reconnectMs = 1000;
      for (const text of this.queue.splice(0)) socket.send(text);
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
    socket.onclose = () => {
      if (this.socket !== socket) return;
      window.dispatchEvent(
        new CustomEvent("akho/connection", { detail: { state: "closed" } }),
      );
      this.socket = undefined;
      if (this.closed) return;
      if (this.reconnectAfterClose) {
        this.reconnectAfterClose = false;
        void this.connect();
        return;
      }
      const wait = this.reconnectMs;
      this.reconnectMs = Math.min(this.reconnectMs * 2, 10000);
      setTimeout(() => void this.connect(), wait);
    };
  }

  private _postToIde(
    messageType: string,
    data: any,
    messageId: string = uuidv4(),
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
      this.socket.send(text);
    } else {
      this.queue.push(text);
    }
  }

  post<T extends keyof FrontendProtocol>(
    messageType: T,
    data: FrontendProtocol[T][0],
    messageId?: string,
    attempt: number = 0,
  ) {
    try {
      this._postToIde(messageType, data, messageId);
    } catch (error) {
      if (attempt < 5) {
        console.log(`Attempt ${attempt} failed. Retrying...`);
        setTimeout(
          () => this.post(messageType, data, messageId, attempt + 1),
          Math.pow(2, attempt) * 1000,
        );
      } else {
        console.error(
          "Max attempts reached. Message could not be sent.",
          error,
        );
      }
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
      const settle = (result: WebviewSingleMessage<FrontendProtocol[T][1]>) => {
        signal?.removeEventListener("abort", cancel);
        window.removeEventListener("message", handler);
        resolve(result);
      };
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
      this.post(messageType, data, messageId);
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

    let abortAt: number | undefined;
    const handleAbort = () => {
      abortAt = Date.now();
      this.post("abort", undefined, messageId);
    };
    cancelToken?.addEventListener("abort", handleAbort);

    try {
      this.post(messageType, data, messageId);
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
