import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdeMessenger } from "./IdeMessenger";

class MockSocket {
  static instances: MockSocket[] = [];
  static OPEN = 1;
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(public url: string) {
    MockSocket.instances.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  reply(messageId: string, data: unknown) {
    this.onmessage?.({
      data: JSON.stringify({ messageId, messageType: "reply", data }),
    });
  }
}

let messenger: IdeMessenger;
let socket: MockSocket;

async function setup() {
  messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
  await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
  socket = MockSocket.instances[0];
  socket.open();
  return messenger;
}

beforeEach(() => {
  MockSocket.instances = [];
  vi.stubGlobal("WebSocket", MockSocket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      json: async () => ({
        workspaces: [{ id: "ws1", path: "/workspace", name: "workspace" }],
      }),
    })),
  );
});

afterEach(() => {
  messenger?.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("IdeMessenger WebSocket transport", () => {
  it("connects to backend ws with workspace and sets globals", async () => {
    await setup();
    expect(socket.url).toBe("ws://backend:8080/ws?workspace=ws1");
    expect(window.workspacePaths).toEqual(["/workspace"]);
    expect(window.windowId).toBe("ws1");
  });

  it("never sends a legacy runtime token from browser JavaScript", async () => {
    messenger = new IdeMessenger({
      backendUrl: "http://backend:8080",
      token: "legacy-token",
    } as any);
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    expect(fetch).toHaveBeenCalledWith("http://backend:8080/api/workspaces");
  });

  it("request resolves on socket reply with envelope schemaVersion", async () => {
    await setup();
    const resultPromise = messenger.request("getIdeInfo", undefined);
    expect(socket.sent[0]).toMatchObject({
      messageType: "getIdeInfo",
      schemaVersion: 1,
    });
    socket.reply(socket.sent[0].messageId, {
      done: true,
      status: "success",
      content: "ok",
    });
    expect(await resultPromise).toMatchObject({
      status: "success",
      content: "ok",
    });
  });

  it("queues posts until socket opens", async () => {
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    messenger.post("getIdeInfo", undefined, "early-1");
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    socket = MockSocket.instances[0];
    expect(socket.sent).toEqual([]);
    socket.open();
    expect(socket.sent[0]).toMatchObject({ messageId: "early-1" });
  });

  it("streamRequest yields chunks and ends on done", async () => {
    await setup();
    const chunks: unknown[] = [];
    const collect = (async () => {
      for await (const next of messenger.streamRequest(
        "llm/streamChat",
        {} as any,
      )) {
        chunks.push(...next);
      }
    })();
    await vi.waitFor(() => expect(socket.sent.length).toBe(1));
    const id = socket.sent[0].messageId;
    socket.reply(id, { done: false, content: "a" });
    socket.reply(id, { done: true, content: undefined });
    await collect;
    expect(chunks).toEqual(["a"]);
  });

  it("request settles cancelled on abort and posts abort", async () => {
    await setup();
    const controller = new AbortController();
    const resultPromise = messenger.request(
      "getIdeInfo",
      undefined,
      controller.signal,
    );
    controller.abort();
    expect(await resultPromise).toMatchObject({ status: "error" });
    expect(socket.sent.map((m) => m.messageType)).toEqual([
      "getIdeInfo",
      "abort",
    ]);
  });
});

describe("IdeMessenger duplicate chunk replay", () => {
  it("workspace switch while connecting keeps one live socket", async () => {
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "akho/workspace", workspaceId: "ws2" },
        origin: window.location.origin,
      }),
    );
    await vi.waitFor(() =>
      expect(
        MockSocket.instances.filter((x) => x.url.includes("backend:8080"))
          .length,
      ).toBe(2),
    );
    const [stale, live] = MockSocket.instances.filter((x) =>
      x.url.includes("backend:8080"),
    );
    expect(stale.readyState).toBe(3);
    live.open();
    const chunks: unknown[] = [];
    const collect = (async () => {
      for await (const next of messenger.streamRequest(
        "llm/streamChat",
        {} as any,
      )) {
        chunks.push(...next);
      }
    })();
    await vi.waitFor(() => expect(live.sent.length).toBe(1));
    const id = live.sent[0].messageId;
    stale.reply(id, { done: false, content: "host OS " });
    live.reply(id, { done: false, content: "host OS " });
    live.reply(id, { done: false, content: "Docker" });
    live.reply(id, { done: true, content: undefined });
    await collect;
    expect(chunks).toEqual(["host OS ", "Docker"]);
  });
});

describe("IdeMessenger interrupted stream", () => {
  it("drains after abort and returns the PromptLog with metrics", async () => {
    await setup();
    const controller = new AbortController();
    const gen = messenger.llmStreamChat({} as any, controller.signal);
    const firstPromise = gen.next();
    await vi.waitFor(() => expect(socket.sent.length).toBe(1));
    const id = socket.sent[0].messageId;
    socket.reply(id, {
      done: false,
      content: [{ role: "assistant", content: "partial" }],
    });
    const first = await firstPromise;
    expect(first.done).toBe(false);
    const restPromise = gen.next();
    await new Promise((resolve) => setTimeout(resolve, 70));
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 120));
    const promptLog = {
      prompt: "hi",
      completion: "partial",
      modelProvider: "ollama",
      modelTitle: "m",
      usage: { promptTokens: 10, completionTokens: 5 },
      metrics: {
        inputTokens: 10,
        outputTokens: 5,
        durationMs: 500,
        throughputTokensPerSecond: 10,
        throughputBasis: "total",
      },
    };
    socket.reply(id, { done: true, content: promptLog });
    const rest = await restPromise;
    expect(rest.done).toBe(true);
    expect(rest.value).toEqual(promptLog);
    expect(socket.sent.map((m) => m.messageType)).toContain("abort");
  });
});

describe("IdeMessenger workspace isolation", () => {
  it("keeps requested workspace id instead of falling back to first", async () => {
    const states: string[] = [];
    const onConnection = (event: Event) =>
      states.push((event as CustomEvent).detail.state);
    window.addEventListener("akho/connection", onConnection);
    messenger = new IdeMessenger({
      backendUrl: "http://backend:8080",
      workspaceId: "bench-ws",
    });
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    socket = MockSocket.instances[0];
    expect(socket.url).toBe("ws://backend:8080/ws?workspace=bench-ws");
    socket.open();
    expect(states).toContain("open");
    messenger.close();
    window.removeEventListener("akho/connection", onConnection);
  });
});
