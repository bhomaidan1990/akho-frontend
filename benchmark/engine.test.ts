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
