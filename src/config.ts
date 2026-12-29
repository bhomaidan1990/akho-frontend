export interface RuntimeConfig {
  backendUrl?: string;
  workspaceId?: string;
}

let cached: Promise<RuntimeConfig> | undefined;

export function loadRuntimeConfig(): Promise<RuntimeConfig> {
  if (!cached) {
    cached = fetch("config.json")
      .then((res) => (res.ok ? res.json() : {}))
      .catch(() => ({}));
  }
  return cached;
}
