import type { Usage } from "@akho/contracts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export type BenchmarkTransport =
  | { kind: "websocket"; backendUrl: string }
  | { kind: "engine"; enginePath: string };

export function resolveBenchmarkTransport(
  env: Record<string, string | undefined> = process.env,
): BenchmarkTransport {
  const backendUrl = env.AKHO_BACKEND_URL?.trim();
  if (backendUrl) {
    const url = new URL(backendUrl);
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) {
      throw new Error("AKHO_BACKEND_URL must be http or ws, got " + url.protocol);
    }
    const httpUrl = backendUrl.replace(/^ws/, "http").replace(/\/$/, "");
    return { kind: "websocket", backendUrl: httpUrl };
  }
  return {
    kind: "engine",
    enginePath: env.AKHO_ENGINE_PATH
      ? resolve(env.AKHO_ENGINE_PATH)
      : resolve(import.meta.dirname, "../../akho-backend/out/engine.cjs"),
  };
}

export function startBackendTransport(workspace: string) {
  const usage: Usage[] = [];
  let lastConfigUpdate = Date.now();
  const onMessage = (event: MessageEvent) => {
    const message = event.data;
    if (message?.messageType === "llm/streamChat" && message.data?.done) {
      usage.push(
        message.data.content?.usage ?? { promptTokens: 0, completionTokens: 0 },
      );
    }
    if (message?.messageType === "configUpdate") lastConfigUpdate = Date.now();
  };
  window.addEventListener("message", onMessage);
  Object.assign(window, {
    isEmbeddedHost: true,
    workspacePaths: [pathToFileURL(workspace).href],
  });
  return {
    usage,
    configIsStable: () => Date.now() - lastConfigUpdate > 3000,
    assertRunning() {},
    async close() {
      window.removeEventListener("message", onMessage);
    },
  };
}

export function resolveEnginePath(): string {
  return process.env.AKHO_ENGINE_PATH
    ? resolve(process.env.AKHO_ENGINE_PATH)
    : resolve(import.meta.dirname, "../../akho-backend/out/engine.cjs");
}

export function startEngine(workspace: string, globalDir: string) {
  const enginePath = resolveEnginePath();
  if (!existsSync(enginePath)) {
    throw new Error(
      `akho-backend engine is missing at ${enginePath}. Build it with: npm run build --prefix ../akho-backend, or set AKHO_ENGINE_PATH to a built out/engine.cjs.`,
    );
  }
  const child = spawn(process.execPath, [enginePath, workspace], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: "production",
      HOME: dirname(globalDir),
      USERPROFILE: dirname(globalDir),
      CONTINUE_GLOBAL_DIR: globalDir,
      CONTINUE_USER_DATA_DIR: join(globalDir, "user-data"),
    },
  });
  const usage: Usage[] = [];
  let stderr = "";
  let buffer = "";
  let failure: Error | undefined;
  let closing = false;
  let lastConfigUpdate = Date.now();

  const send = (message: object) => {
    if (!closing) child.stdin.write(`${JSON.stringify(message)}\r\n`);
  };

  child.stderr.on("data", (data) => {
    stderr = (stderr + String(data)).slice(-4000);
  });
  child.on("exit", (code) => {
    failure = new Error(`The engine exited with code ${code}.\n${stderr}`);
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    const lines = (buffer + chunk).split("\r\n");
    buffer = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line);
      if (message.messageType === "llm/streamChat" && message.data?.done) {
        usage.push(
          message.data.content?.usage ?? {
            promptTokens: 0,
            completionTokens: 0,
          },
        );
      }
      if (message.messageType === "configUpdate") lastConfigUpdate = Date.now();
      if (message.messageType === "showToast") {
        send({ ...message, data: null });
        continue;
      }
      window.dispatchEvent(new MessageEvent("message", { data: message }));
    }
  });

  Object.assign(window, {
    isEmbeddedHost: true,
    workspacePaths: [pathToFileURL(workspace).href],
  });

  return {
    usage,
    configIsStable: () => Date.now() - lastConfigUpdate > 3000,
    assertRunning() {
      if (failure) throw failure;
    },
    async close() {
      closing = true;
      if (failure) return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    },
  };
}
