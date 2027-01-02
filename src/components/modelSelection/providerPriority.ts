import { useCallback, useEffect, useState } from "react";

export const LEGACY_OLLAMA_STORAGE_KEY = "akho.legacyOllamaEnabled";
const LEGACY_OLLAMA_EVENT = "akho:legacy-ollama-change";

export interface ProviderModelLike {
  title?: string;
  provider?: string | null;
  underlyingProviderName?: string | null;
  model?: string;
  apiBase?: string | null;
  origin?: string | null;
  unavailable?: boolean;
  hasKey?: boolean;
}

export function normalizeProviderId(provider?: string | null): string {
  return (provider ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/^llamacpp$/, "llama.cpp")
    .replace(/^llama-cpp$/, "llama.cpp")
    .replace(/^llama-rack$/, "llamarack");
}

function providerOf(
  value: string | ProviderModelLike | null | undefined,
): string {
  if (!value) return "";
  if (typeof value === "string") return normalizeProviderId(value);
  return normalizeProviderId(value.provider ?? value.underlyingProviderName);
}

export function isLegacyOllamaProvider(
  value: string | ProviderModelLike | null | undefined,
): boolean {
  return providerOf(value) === "ollama";
}

export function isPreferredLocalProvider(
  value: string | ProviderModelLike | null | undefined,
): boolean {
  const provider = providerOf(value);
  return provider === "llama.cpp" || provider === "llamarack";
}

export function providerPriorityRank(
  value: string | ProviderModelLike | null | undefined,
): number {
  if (isPreferredLocalProvider(value)) return 0;
  if (isLegacyOllamaProvider(value)) return 2;
  return 1;
}

export function providerDisplayLabel(
  value: string | ProviderModelLike | null | undefined,
): string | undefined {
  if (isPreferredLocalProvider(value)) return "LlamaRack / llama.cpp";
  if (isLegacyOllamaProvider(value)) return "Ollama (legacy, deprecated)";
  return undefined;
}

const GENERIC_MODEL_TITLES = new Set([
  "llamarackllamacpp",
  "llamarack",
  "llamacpp",
  "openai",
  "localopenai",
  "ollama",
  "localollama",
  "localmodel",
  "model",
]);

function normalizedIdentity(value?: string | null): string {
  return (value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function isGenericModelTitle(model: ProviderModelLike): boolean {
  const title = normalizedIdentity(model.title);
  if (!title) return true;
  if (GENERIC_MODEL_TITLES.has(title)) return true;
  return (
    title === normalizedIdentity(providerDisplayLabel(model)) ||
    title === normalizedIdentity(model.provider) ||
    title === normalizedIdentity(model.underlyingProviderName)
  );
}

function isLocalModel(model: ProviderModelLike): boolean {
  if (model.origin === "local") return true;
  if (model.origin === "ssh" || model.origin === "cloud") return false;
  const apiBase = (model.apiBase ?? "").trim();
  if (!apiBase) return isPreferredLocalProvider(model);
  try {
    const host = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(apiBase) ? apiBase : "http://" + apiBase,
    ).hostname.toLowerCase();
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host === "host.docker.internal" ||
      host === "host.containers.internal" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      /^127\./.test(host)
    );
  } catch {
    return false;
  }
}

export function preferredLocalTwin<T extends ProviderModelLike>(
  model: T | null | undefined,
  models: readonly T[],
): T | undefined {
  if (!model?.model || !isGenericModelTitle(model) || !isLocalModel(model)) {
    return undefined;
  }
  const modelId = normalizedIdentity(model.model);
  return models.find(
    (candidate) =>
      candidate !== model &&
      normalizedIdentity(candidate.model) === modelId &&
      isPreferredLocalProvider(candidate) &&
      isLocalModel(candidate) &&
      !isGenericModelTitle(candidate) &&
      !candidate.unavailable,
  );
}

export function dedupeLocalModelDuplicates<T extends ProviderModelLike>(
  models: readonly T[],
): T[] {
  return models.filter((model) => !preferredLocalTwin(model, models));
}

export function sortModelsByProviderPriority<T extends ProviderModelLike>(
  models: readonly T[],
): T[] {
  return [...models].sort((a, b) => {
    const rank = providerPriorityRank(a) - providerPriorityRank(b);
    if (rank !== 0) return rank;
    const originRank =
      (a.origin === "ssh" ? 1 : 0) - (b.origin === "ssh" ? 1 : 0);
    if (originRank !== 0) return originRank;
    const keyRank = (a.hasKey === false ? 1 : 0) - (b.hasKey === false ? 1 : 0);
    if (keyRank !== 0) return keyRank;
    return (a.title ?? a.model ?? "").localeCompare(b.title ?? b.model ?? "");
  });
}

export function partitionLegacyModels<T extends ProviderModelLike>(
  models: readonly T[],
  legacyEnabled: boolean,
): { visible: T[]; legacy: T[] } {
  const sorted = sortModelsByProviderPriority(models);
  const legacy = sorted.filter((model) => isLegacyOllamaProvider(model));
  const visible = legacyEnabled
    ? sorted
    : sorted.filter((model) => !isLegacyOllamaProvider(model));
  return { visible, legacy };
}

export function pickDefaultModel<T extends ProviderModelLike>(
  models: readonly T[],
  options: { legacyEnabled: boolean },
): T | undefined {
  const eligible = models.filter(
    (model) =>
      !model.unavailable &&
      model.hasKey !== false &&
      model.model !== "AUTODETECT" &&
      (options.legacyEnabled || !isLegacyOllamaProvider(model)),
  );
  return sortModelsByProviderPriority(eligible)[0];
}

export function readLegacyOllamaEnabled(): boolean {
  try {
    return window.localStorage.getItem(LEGACY_OLLAMA_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function writeLegacyOllamaEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(
      LEGACY_OLLAMA_STORAGE_KEY,
      enabled ? "true" : "false",
    );
  } catch {
    // Storage can be unavailable in restricted webviews; the event below
    // still updates mounted controls for this session.
  }
  window.dispatchEvent(
    new CustomEvent(LEGACY_OLLAMA_EVENT, { detail: { enabled } }),
  );
}

export function useLegacyOllamaEnabled(): [
  boolean,
  (enabled: boolean) => void,
] {
  const [enabled, setEnabled] = useState(readLegacyOllamaEnabled);
  useEffect(() => {
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ enabled?: boolean }>).detail;
      setEnabled(
        typeof detail?.enabled === "boolean"
          ? detail.enabled
          : readLegacyOllamaEnabled(),
      );
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === LEGACY_OLLAMA_STORAGE_KEY) {
        setEnabled(readLegacyOllamaEnabled());
      }
    };
    window.addEventListener(LEGACY_OLLAMA_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(LEGACY_OLLAMA_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  const update = useCallback((next: boolean) => {
    setEnabled(next);
    writeLegacyOllamaEnabled(next);
  }, []);
  return [enabled, update];
}

export function cycleModels<T extends ProviderModelLike>(
  models: readonly T[],
  legacyEnabled: boolean,
): T[] {
  const { visible, legacy } = partitionLegacyModels(models, legacyEnabled);
  return legacyEnabled
    ? [...visible.filter((m) => !isLegacyOllamaProvider(m)), ...legacy]
    : visible;
}

export function nextCycleModel<
  T extends ProviderModelLike & { value?: string },
>(
  models: readonly T[],
  currentValue: string | undefined,
  legacyEnabled: boolean,
): T | undefined {
  const cycle = cycleModels(models, legacyEnabled);
  if (!cycle.length) return undefined;
  const index = cycle.findIndex((model) => model.value === currentValue);
  return cycle[(index + 1) % cycle.length];
}

export function blockedLegacySelection<T extends ProviderModelLike>(
  selected: T | null | undefined,
  models: readonly T[],
  legacyEnabled: boolean,
): boolean {
  return (
    !legacyEnabled &&
    !!selected &&
    isLegacyOllamaProvider(selected) &&
    !pickDefaultModel(models, { legacyEnabled })
  );
}
