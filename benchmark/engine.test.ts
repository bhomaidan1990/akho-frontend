import { describe, expect, it } from "vitest";
import { resolveBenchmarkTransport, startBackendTransport } from "./engine";

describe("benchmark transport", () => {
  it("prefers a running backend over WebSocket", () => {
    expect(
      resolveBenchmarkTransport({ AKHO_BACKEND_URL: "ws://127.0.0.1:8090/" }),
    ).toEqual({ kind: "websocket", backendUrl: "http://127.0.0.1:8090" });
    expect(
      resolveBenchmarkTransport({ AKHO_BACKEND_URL: "https://backend.local" }),
    ).toEqual({ kind: "websocket", backendUrl: "https://backend.local" });
  });

  it("falls back to the legacy engine path and rejects bad urls", () => {
    expect(resolveBenchmarkTransport({ AKHO_ENGINE_PATH: "/tmp/engine.cjs" })).toEqual({
      kind: "engine",
      enginePath: "/tmp/engine.cjs",
    });
    expect(() =>
      resolveBenchmarkTransport({ AKHO_BACKEND_URL: "file:///tmp/backend" }),
    ).toThrow(/must be http/);
  });

  it("collects usage from backend protocol messages", async () => {
    const transport = startBackendTransport("/tmp/workspace");
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          messageType: "llm/streamChat",
          data: { done: true, content: { usage: { promptTokens: 3, completionTokens: 5 } } },
        },
      }),
    );
    expect(transport.usage).toEqual([{ promptTokens: 3, completionTokens: 5 }]);
    await transport.close();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { messageType: "llm/streamChat", data: { done: true, content: {} } },
      }),
    );
    expect(transport.usage).toHaveLength(1);
  });
});

import {
  applyBenchmarkModel,
  fetchBackendVersion,
  registerBenchmarkWorkspace,
  verifyBenchmarkModel,
} from "./engine";

describe("benchmark workspace isolation", () => {
  it("registers the temporary workspace and verifies identity", async () => {
    let seen: any;
    const registered = await registerBenchmarkWorkspace(
      "http://backend:8090",
      "/tmp/bench/workspace",
      "token",
      (async (url: string, init: any) => {
        seen = { url, init };
        return {
          ok: true,
          json: async () => ({
            workspace: { id: "ws-1", hostPath: "/tmp/bench/workspace" },
          }),
        };
      }) as any,
    );
    expect(registered).toEqual({ id: "ws-1", hostPath: "/tmp/bench/workspace" });
    expect(seen.url).toBe("http://backend:8090/api/workspaces");
    expect(seen.init.headers.authorization).toBe("Bearer token");
    expect(JSON.parse(seen.init.body)).toEqual({ path: "/tmp/bench/workspace" });
  });

  it("rejects a different workspace and registration failure", async () => {
    await expect(
      registerBenchmarkWorkspace("http://b", "/tmp/a", undefined, (async () => ({
        ok: true,
        json: async () => ({ workspace: { id: "ws-2", hostPath: "/tmp/other" } }),
      })) as any),
    ).rejects.toThrow(/does not match temporary workspace/);
    await expect(
      registerBenchmarkWorkspace("http://b", "/tmp/a", undefined, (async () => ({
        ok: false,
        status: 401,
      })) as any),
    ).rejects.toThrow(/infrastructure failure.*401/);
  });
});

describe("benchmark model configuration", () => {
  it("adds and selects the requested model with context", async () => {
    const calls: any[] = [];
    const added = {
      title: "benchmark-model-x",
      provider: "llamarack",
      model: "model-x",
      contextLength: 32768,
    };
    const model = await applyBenchmarkModel({
      request: { provider: "llamarack", model: "model-x", contextLength: 32768 },
      getModels: () => [],
      getProfileId: () => "profile-1",
      sendRequest: async (messageType, data) => {
        calls.push([messageType, data]);
        return { status: "success" };
      },
      waitForModel: async () => added,
    });
    expect(model).toBe(added);
    expect(calls[0][0]).toBe("config/addModel");
    expect(calls[0][1].model.contextLength).toBe(32768);
    expect(calls[1]).toEqual([
      "config/updateSelectedModel",
      { profileId: "profile-1", role: "chat", title: "benchmark-model-x" },
    ]);
    verifyBenchmarkModel(added, {
      provider: "llamarack",
      model: "model-x",
      contextLength: 32768,
    });
  });

  it("fails explicitly on mismatch and backend rejection", async () => {
    expect(() =>
      verifyBenchmarkModel(
        { provider: "ollama", model: "other", contextLength: 8192 },
        { provider: "llamarack", model: "model-x", contextLength: 32768 },
      ),
    ).toThrow(/configuration failure/);
    await expect(
      applyBenchmarkModel({
        request: { provider: "llamarack", model: "model-x", contextLength: 32768 },
        getModels: () => [],
        getProfileId: () => "profile-1",
        sendRequest: async () => ({ status: "error", error: "unknown provider" }),
        waitForModel: async () => undefined,
      }),
    ).rejects.toThrow(/backend rejected model/);
  });
});

describe("benchmark transport health and version", () => {
  it("reports disconnect as infrastructure failure", async () => {
    const transport = startBackendTransport("/tmp/workspace");
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          messageType: "akho/hello",
          data: { workspace: { id: "ws-1", hostPath: "/tmp/workspace" } },
        },
      }),
    );
    expect(transport.connectionState).toBe("open");
    transport.assertRunning();
    window.dispatchEvent(
      new CustomEvent("akho/connection", { detail: { state: "closed" } }),
    );
    expect(() => transport.assertRunning()).toThrow(
      /infrastructure failure: backend disconnected/,
    );
    await transport.close();
  });

  it("version comes from backend health or unavailable", async () => {
    await expect(
      fetchBackendVersion("http://b", (async () => ({
        ok: true,
        json: async () => ({ version: "2.0.0", commit: "abc123" }),
      })) as any),
    ).resolves.toBe("2.0.0 (abc123)");
    await expect(
      fetchBackendVersion("http://b", (async () => ({
        ok: true,
        json: async () => ({ status: "ok" }),
      })) as any),
    ).resolves.toBe("unavailable");
  });
});
