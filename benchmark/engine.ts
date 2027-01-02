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

export interface RegisteredWorkspace {
  id: string;
  hostPath: string;
}

export async function registerBenchmarkWorkspace(
  backendUrl: string,
  workspace: string,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<RegisteredWorkspace> {
  const res = await fetchImpl(`${backendUrl}/api/workspaces`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ path: workspace }),
  });
  if (!res.ok) {
    throw new Error(
      `benchmark infrastructure failure: workspace registration failed with HTTP ${res.status}`,
    );
  }
  const body: any = await res.json();
  const entry = body.workspace ?? body;
  const hostPath = entry.hostPath ?? entry.path;
  if (!entry.id || hostPath !== workspace) {
    throw new Error(
      `benchmark infrastructure failure: registered workspace ${entry.id ?? "missing"} at ${hostPath ?? "missing"} does not match temporary workspace ${workspace}`,
    );
  }
  return { id: entry.id, hostPath };
}

export async function fetchBackendVersion(
  backendUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  try {
    const res = await fetchImpl(`${backendUrl}/healthz`);
    if (!res.ok) return "unavailable";
    const body: any = await res.json().catch(() => ({}));
    const version = body.version ?? body.backendVersion;
    const commit = body.commit ?? body.gitCommit;
    if (!version) return "unavailable";
    return commit ? `${version} (${commit})` : String(version);
  } catch {
    return "unavailable";
  }
}

export interface BenchmarkModelRequest {
  provider: string;
  model: string;
  contextLength: number;
  apiKey?: string;
}

export function findBenchmarkModel(models: any[], request: BenchmarkModelRequest) {
  return models.find(
    (entry) =>
      entry.provider === request.provider &&
      (entry.model === request.model || entry.title === request.model),
  );
}

export function modelContextLength(model: any): number | undefined {
  return (
    model?.contextLength ??
    model?.defaultCompletionOptions?.contextLength ??
    model?.completionOptions?.contextLength
  );
}

export async function applyBenchmarkModel(args: {
  request: BenchmarkModelRequest;
  getModels: () => any[];
  getProfileId: () => string | null;
  sendRequest: (messageType: string, data: any) => Promise<any>;
  waitForModel: (title: string) => Promise<any>;
}): Promise<any> {
  const { request } = args;
  let model = findBenchmarkModel(args.getModels(), request);
  if (!model || modelContextLength(model) !== request.contextLength) {
    const title = `benchmark-${request.model}`;
    const added = await args.sendRequest("config/addModel", {
      role: "chat",
      model: {
        name: title,
        title,
        provider: request.provider,
        model: request.model,
        contextLength: request.contextLength,
        capabilities: ["tool_use"],
        defaultCompletionOptions: { contextLength: request.contextLength },
        ...(request.apiKey ? { apiKey: request.apiKey } : {}),
      },
    });
    if (added?.status === "error") {
      throw new Error(
        `benchmark configuration failure: backend rejected model ${request.provider}/${request.model}: ${added.error}`,
      );
    }
    model = await args.waitForModel(title);
  }
  if (!model) {
    throw new Error(
      `benchmark configuration failure: model ${request.provider}/${request.model} is not available on the backend`,
    );
  }
  const profileId = args.getProfileId();
  if (!profileId) {
    throw new Error("benchmark configuration failure: no backend profile is selected");
  }
  const selected = await args.sendRequest("config/updateSelectedModel", {
    profileId,
    role: "chat",
    title: model.title ?? model.name ?? request.model,
  });
  if (selected?.status === "error") {
    throw new Error(
      `benchmark configuration failure: backend rejected model selection: ${selected.error}`,
    );
  }
  return model;
}

export function verifyBenchmarkModel(model: any, request: BenchmarkModelRequest) {
  if (!model) {
    throw new Error("benchmark configuration failure: no active chat model");
  }
  const providerOk = model.provider === request.provider;
  const modelOk =
    model.model === request.model ||
    model.title === request.model ||
    model.title === `benchmark-${request.model}`;
  const context = modelContextLength(model);
  if (!providerOk || !modelOk || context !== request.contextLength) {
    throw new Error(
      `benchmark configuration failure: active model ${model.provider}/${model.model ?? model.title} ctx ${context ?? "unknown"} != requested ${request.provider}/${request.model} ctx ${request.contextLength}`,
    );
  }
}

export function startBackendTransport(workspace: string) {
  const usage: Usage[] = [];
  let lastConfigUpdate = Date.now();
  let connectionState: "connecting" | "open" | "closed" = "connecting";
  let sawHello = false;
  const onMessage = (event: MessageEvent) => {
    const message = event.data;
    if (message?.messageType === "akho/hello") {
      sawHello = true;
      connectionState = "open";
      const helloPath =
        message.data?.workspace?.hostPath ?? message.data?.workspace?.path;
      if (helloPath && helloPath !== workspace) {
        connectionState = "closed";
      }
    }
    if (message?.messageType === "llm/streamChat" && message.data?.done) {
      usage.push(
        message.data.content?.usage ?? { promptTokens: 0, completionTokens: 0 },
      );
    }
    if (message?.messageType === "configUpdate") lastConfigUpdate = Date.now();
  };
  const onConnection = (event: Event) => {
    const state = (event as CustomEvent).detail?.state;
    if (state === "open" || state === "closed") connectionState = state;
  };
  window.addEventListener("message", onMessage);
  window.addEventListener("akho/connection", onConnection);
  Object.assign(window, {
    isEmbeddedHost: true,
    workspacePaths: [pathToFileURL(workspace).href],
  });
  return {
    usage,
    get connectionState() {
      return connectionState;
    },
    configIsStable: () => Date.now() - lastConfigUpdate > 3000,
    assertRunning() {
      if (connectionState === "closed") {
        throw new Error(
          sawHello
            ? "benchmark infrastructure failure: backend disconnected"
            : "benchmark infrastructure failure: backend connection closed before hello, workspace isolation not verified",
        );
      }
    },
    async close() {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("akho/connection", onConnection);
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
