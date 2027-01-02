import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdeMessenger } from "./IdeMessenger";

class MockSocket {
  static instances: MockSocket[] = [];
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event?: { code?: number }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(public url: string) {
    MockSocket.instances.push(this);
  }
  send(text: string) {
    this.sent.push(JSON.parse(text));
  }
  close(code = 1006) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
  error() {
    this.onerror?.(new Event("error"));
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
  vi.useRealTimers();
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
    expect(fetch).toHaveBeenCalledWith("http://backend:8080/api/workspaces", {
      signal: expect.any(AbortSignal),
    });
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

describe("IdeMessenger WebSocket hardening", () => {
  it("refused connection settles queued request and does not replay it", async () => {
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    const resultPromise = messenger.request("getIdeInfo", undefined);
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    vi.useFakeTimers();
    MockSocket.instances[0].error();
    MockSocket.instances[0].close();
    await expect(resultPromise).resolves.toMatchObject({ status: "error" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(MockSocket.instances.length).toBe(2);
    MockSocket.instances[1].open();
    expect(MockSocket.instances[1].sent).toEqual([]);
  });

  it("handshake timeout closes the socket and schedules reconnect", async () => {
    vi.useFakeTimers();
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    await vi.advanceTimersByTimeAsync(0);
    expect(MockSocket.instances.length).toBe(1);
    await vi.advanceTimersByTimeAsync(10000);
    expect(MockSocket.instances[0].readyState).toBe(3);
    await vi.advanceTimersByTimeAsync(2000);
    expect(MockSocket.instances.length).toBe(2);
  });

  it("disconnect settles pending request, drops non-idempotent queue, replays latest state once", async () => {
    await setup();
    const resultPromise = messenger.request("getIdeInfo", undefined);
    vi.useFakeTimers();
    socket.close();
    await expect(resultPromise).resolves.toMatchObject({ status: "error" });
    messenger.post("rejectDiff", {} as any, "reject-1");
    messenger.post(
      "config/updateSelectedModel",
      { model: "old" } as any,
      "model-1",
    );
    messenger.post(
      "config/updateSelectedModel",
      { model: "new" } as any,
      "model-2",
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(MockSocket.instances.length).toBe(2);
    MockSocket.instances[1].open();
    expect(MockSocket.instances[1].sent).toHaveLength(1);
    expect(MockSocket.instances[1].sent[0]).toMatchObject({
      messageType: "config/updateSelectedModel",
      messageId: "model-2",
      data: { model: "new" },
    });
  });

  it("disconnect ends a pending stream with an error", async () => {
    await setup();
    const collect = (async () => {
      for await (const _next of messenger.streamRequest(
        "llm/streamChat",
        {} as any,
      )) {
        // No chunks expected.
      }
    })();
    await vi.waitFor(() => expect(socket.sent.length).toBe(1));
    socket.close();
    await expect(collect).rejects.toThrow(/connection/i);
  });

  it("close settles pending request and prevents reconnect", async () => {
    await setup();
    const resultPromise = messenger.request("getIdeInfo", undefined);
    messenger.close();
    await expect(resultPromise).resolves.toMatchObject({ status: "error" });
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(30000);
    expect(MockSocket.instances.length).toBe(1);
  });

  it("workspace switch settles old pending work and does not replay old queue", async () => {
    await setup();
    const resultPromise = messenger.request("getIdeInfo", undefined);
    socket.close();
    messenger.post("rejectDiff", {} as any, "old-workspace-reject");
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { type: "akho/workspace", workspaceId: "ws2" },
        origin: window.location.origin,
      }),
    );
    await expect(resultPromise).resolves.toMatchObject({ status: "error" });
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(2));
    const live = MockSocket.instances[1];
    expect(live.url).toContain("workspace=ws2");
    live.open();
    expect(live.sent).toEqual([]);
  });

  it("duplicate queued messageId replays only once", async () => {
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    messenger.post("getIdeInfo", undefined, "dup-1");
    messenger.post("getIdeInfo", undefined, "dup-1");
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    MockSocket.instances[0].open();
    expect(MockSocket.instances[0].sent).toHaveLength(1);
  });

  it("stalled workspace fetch times out and still attempts the socket", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      ),
    );
    vi.useFakeTimers();
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    await vi.advanceTimersByTimeAsync(10000);
    expect(MockSocket.instances.length).toBe(1);
    MockSocket.instances[0].open();
    const resultPromise = messenger.request("getIdeInfo", undefined);
    const sent = MockSocket.instances[0].sent[0];
    MockSocket.instances[0].reply(sent.messageId, {
      done: true,
      status: "success",
      content: "ok",
    });
    await expect(resultPromise).resolves.toMatchObject({ status: "success" });
  });

  it("synchronous socket send failure settles pending request", async () => {
    await setup();
    socket.send = () => {
      throw new Error("send failed");
    };
    const resultPromise = messenger.request("getIdeInfo", undefined);
    await expect(resultPromise).resolves.toMatchObject({ status: "error" });
  });

  it("synchronous socket send failure ends pending stream with an error", async () => {
    await setup();
    socket.send = () => {
      throw new Error("send failed");
    };
    const collect = (async () => {
      for await (const _next of messenger.streamRequest(
        "llm/streamChat",
        {} as any,
      )) {
        // No chunks expected.
      }
    })();
    await expect(collect).rejects.toThrow(/connection/i);
  });

  it("stalled runtime config load times out and still attempts the socket", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string) =>
        url === "config.json"
          ? new Promise(() => {})
          : Promise.resolve({
              ok: true,
              json: async () => ({
                workspaces: [
                  { id: "ws1", path: "/workspace", name: "workspace" },
                ],
              }),
            }),
      ),
    );
    vi.resetModules();
    const fresh = await import("./IdeMessenger");
    vi.useFakeTimers();
    messenger = new fresh.IdeMessenger();
    await vi.advanceTimersByTimeAsync(10000);
    expect(MockSocket.instances.length).toBe(1);
    expect(MockSocket.instances[0].url).toContain("/ws?workspace=ws1");
    fresh.sharedIdeMessenger().close();
  });

  it("queue flush send failure reports ordinary post instead of dropping silently", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    messenger.post("getIdeInfo", undefined, "flush-1");
    await vi.waitFor(() => expect(MockSocket.instances.length).toBe(1));
    socket = MockSocket.instances[0];
    socket.send = () => {
      throw new Error("send failed");
    };
    socket.open();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("getIdeInfo"),
    );
    expect(errorSpy.mock.calls.flat().join(" ")).toContain("Connection lost");
  });

  it("bounded reconnect attempts reach failed state", async () => {
    const states: string[] = [];
    const onConnection = (event: Event) =>
      states.push((event as CustomEvent).detail.state);
    window.addEventListener("akho/connection", onConnection);
    vi.useFakeTimers();
    messenger = new IdeMessenger({ backendUrl: "http://backend:8080" });
    await vi.advanceTimersByTimeAsync(0);
    expect(MockSocket.instances.length).toBe(1);
    for (let i = 0; i < 12; i++) {
      const current = MockSocket.instances[MockSocket.instances.length - 1];
      current.error();
      current.close();
      await vi.advanceTimersByTimeAsync(15000);
    }
    window.removeEventListener("akho/connection", onConnection);
    expect(states).toContain("reconnecting");
    expect(states).toContain("failed");
    expect(MockSocket.instances.length).toBeLessThanOrEqual(9);
  });
});
