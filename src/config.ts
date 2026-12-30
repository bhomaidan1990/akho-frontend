export interface RuntimeConfig {
  backendUrl?: string;
  workspaceId?: string;
}

let cached: Promise<RuntimeConfig> | undefined;

export function loadRuntimeConfig(): Promise<RuntimeConfig> {
  if (!cached) {
    cached = fetch("config.json")
      .then((res) => (res.ok ? res.json() : {}))
      .catch(() => ({}))
      .then((config) => {
        const workspaceId =
          typeof window === "undefined"
            ? undefined
            : (new URLSearchParams(window.location.search).get("workspace") ??
              window.localStorage.getItem("akho.activeWorkspace"));
        return workspaceId ? { ...config, workspaceId } : config;
      });
  }
  return cached;
}
