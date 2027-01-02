export interface ModelIdentityInput {
  title?: string | null;
  model?: string | null;
  modelId?: string | null;
  modelTitle?: string | null;
  provider?: string | null;
  underlyingProviderName?: string | null;
  origin?: string | null;
  originName?: string | null;
  machine?: string | null;
  machineLabel?: string | null;
  apiBase?: string | null;
  architecture?: string | null;
  family?: string | null;
  quantization?: string | null;
  quant?: string | null;
  parameterSize?: string | number | null;
  parameters?: string | number | null;
  parameterCount?: string | number | null;
  contextLength?: number | null;
  trainedContextLength?: number | null;
  loadedContextLength?: number | null;
  effectiveContextLength?: number | null;
  configuredContextLength?: number | null;
  modelContextTokens?: number | null;
  unavailable?: boolean;
  uniqueId?: string | null;
  instanceUuid?: string | null;
  instance_uuid?: string | null;
  instanceId?: string | null;
  displayName?: string | null;
  slug?: string | null;
  endpoint?: string | null;
  metadata?: Record<string, unknown> | null;
  details?: Record<string, unknown> | null;
}

const PLACEHOLDER_RE = /^fleet(?:[-_\s]?[a-z0-9]+)?$/i;
const PLACEHOLDER_TOKEN_RE = /\bfleet(?:[-_][a-z0-9]+|\s+[a-z0-9])\b/gi;
const LEGACY_ALIAS_RE = /^(?:generic[-_ ]?)?(?:openai[-_ ]?local|local[-_ ]?openai|openai[-_ ]?compatible[-_ ]?local)$/i;

export function isLegacyModelAlias(value?: string | null): boolean {
  return LEGACY_ALIAS_RE.test((value ?? "").trim());
}

export function instanceUuidOf(input: ModelIdentityInput): string | undefined {
  const value = metaValue(input, ["instanceUuid", "instance_uuid", "instanceId"]);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function endpointOf(input: ModelIdentityInput): string | undefined {
  const raw = String(metaValue(input, ["endpoint", "apiBase"]) ?? "").trim();
  if (!raw) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.toString().replace(/\/$/, "");
  } catch {
    return raw.replace(/\/$/, "");
  }
}

export function instanceIdentityKey(input: ModelIdentityInput): string | undefined {
  const uuid = instanceUuidOf(input);
  const endpoint = endpointOf(input);
  return uuid && endpoint
    ? `instance:${encodeURIComponent(endpoint)}:${encodeURIComponent(uuid)}`
    : undefined;
}

export function isPlaceholderModelAlias(
  value?: string | null,
): boolean {
  return PLACEHOLDER_RE.test((value ?? "").trim());
}

export function cleanModelLabel(
  value?: string | null,
): string | undefined {
  if (!value) return undefined;
  let text = value.trim();
  try {
    text = decodeURIComponent(text);
  } catch {
    text = value.trim();
  }
  text = text
    .replace(PLACEHOLDER_TOKEN_RE, " ")
    .replace(/\(\s*(ssh|local|remote|cloud)\s*:\s*([^)]+)\)/gi, "$1 $2")
    .replace(/\(\s*\)/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s\-_·:|/()]+|[\s\-_·:|/()]+$/g, "")
    .replace(/\(\s+/g, "(")
    .replace(/\s+\)/g, ")")
    .trim();
  if (!text || isPlaceholderModelAlias(text) || isLegacyModelAlias(text)) return undefined;
  if (!text.includes(" ") && /-ctx\d+/.test(text) && /-r\d+$/.test(text)) {
    return undefined;
  }
  if (/^unknown$/i.test(text)) return undefined;
  return text;
}

function metaValue(
  input: ModelIdentityInput,
  keys: string[],
): string | number | undefined {
  const sources = [input, input.metadata ?? {}, input.details ?? {}] as Record<
    string,
    unknown
  >[];
  for (const source of sources) {
    for (const key of keys) {
      const value = source[key];
      if (typeof value === "string" && value.trim()) return value.trim();
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
  }
  return undefined;
}

function normalized(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function containsToken(name: string, token: string): boolean {
  const haystack = normalized(name);
  const needle = normalized(token);
  return needle.length > 0 && haystack.includes(needle);
}

function formatParams(value: string | number | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number") {
    if (value >= 1_000_000_000) {
      return `${trimNumber(value / 1_000_000_000)}B`;
    }
    if (value >= 1_000_000) return `${trimNumber(value / 1_000_000)}M`;
    return String(value);
  }
  const cleaned = cleanModelLabel(value);
  return cleaned?.replace(/(\d(?:\.\d+)?)([bm])\b/gi, (_, n, unit) =>
    `${n}${String(unit).toUpperCase()}`,
  );
}

function trimNumber(value: number): string {
  return String(Math.round(value * 10) / 10).replace(/\.0$/, "");
}

function formatContext(value: number | undefined): string | undefined {
  if (!value || value <= 0) return undefined;
  if (value >= 1024) return `ctx ${trimNumber(value / 1024)}K`;
  return `ctx ${value}`;
}

function contextTokens(input: ModelIdentityInput): number | undefined {
  const value = metaValue(input, [
    "effectiveContextLength",
    "loadedContextLength",
    "contextLength",
    "modelContextTokens",
    "trainedContextLength",
    "configuredContextLength",
  ]);
  return typeof value === "number" ? value : undefined;
}

function originLabel(input: ModelIdentityInput): string | undefined {
  const origin = String(metaValue(input, ["origin"]) ?? "")
    .trim()
    .toLowerCase();
  const machine = cleanModelLabel(
    String(
      metaValue(input, ["originName", "machineLabel", "machine"]) ?? "",
    ),
  );
  const usableMachine =
    machine && !/^(local|ssh|remote|cloud)$/i.test(machine) &&
    !/^(\d{1,3}\.){3}\d{1,3}$/.test(machine)
      ? machine
      : undefined;
  if (origin === "ssh") return usableMachine ? `SSH ${usableMachine}` : "SSH";
  if (origin === "local") {
    return usableMachine ? `Local ${usableMachine}` : "Local";
  }
  if (origin === "remote") {
    return usableMachine ? `Remote ${usableMachine}` : "Remote";
  }
  if (origin === "cloud") return "Cloud";
  return usableMachine;
}

function prettyModelId(value?: string | null): string | undefined {
  const cleaned = cleanModelLabel(value);
  if (!cleaned) return undefined;
  const base = cleaned.split("/").filter(Boolean).at(-1) ?? cleaned;
  const withoutExt = base.replace(/\.(gguf|bin|safetensors)$/i, "");
  return cleanModelLabel(withoutExt);
}

function endpointLabel(input: ModelIdentityInput): string | undefined {
  const apiBase = String(metaValue(input, ["apiBase"]) ?? "").trim();
  if (!apiBase) return undefined;
  try {
    const url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(apiBase) ? apiBase : `http://${apiBase}`,
    );
    return url.port ? `${url.hostname}:${url.port}` : url.hostname;
  } catch {
    return undefined;
  }
}


interface SlugIdentity {
  name?: string;
  context?: number;
  replica?: string;
  device?: string;
}

function slugIdentity(input: ModelIdentityInput): SlugIdentity {
  const sources = [input.title, input.modelTitle, input.model, input.modelId]
    .filter((value): value is string => Boolean(value))
    .map((value) => value.trim().toLowerCase());
  const slug = sources.find(
    (value) =>
      !value.includes(" ") &&
      (/-ctx\d+/.test(value) || /-r\d+$/.test(value) || /-(cuda|gpu|metal|cpu)\d+/.test(value)),
  );
  if (!slug) return {};
  const base = slug.split("/").filter(Boolean).at(-1) ?? slug;
  const context = base.match(/-ctx(\d+)/)?.[1];
  const replica = base.match(/-r(\d+)$/)?.[1];
  const device = base.match(/-(cuda|gpu|metal|cpu)(\d+)/);
  const namePart = base
    .replace(/-ctx\d+.*$/, "")
    .replace(/-p\d+(?=-|$)/g, "")
    .replace(/-(cuda|gpu|metal|cpu)\d+(?=-|$)/g, "")
    .replace(/-r\d+$/, "");
  return {
    name: prettySlugName(namePart),
    context: context ? Number(context) : undefined,
    replica,
    device: device ? `${device[1].toUpperCase()}${device[2]}` : undefined,
  };
}

function prettySlugName(slug: string): string | undefined {
  const tokens = slug.split("-").filter(Boolean);
  if (!tokens.length) return undefined;
  const parts: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (/^q\d+$/.test(token) && /^[a-z]$/.test(tokens[i + 1] ?? "")) {
      let quant = token.toUpperCase();
      while (/^[a-z]$/.test(tokens[i + 1] ?? "")) {
        quant += `_${tokens[++i].toUpperCase()}`;
      }
      parts.push(quant);
      continue;
    }
    if (/\d$/.test(token) && /^\d+$/.test(tokens[i + 1] ?? "")) {
      parts.push(prettySlugToken(`${token}.${tokens[++i]}`));
      continue;
    }
    if (/^\d+$/.test(token) && /^\d+[bm]$/.test(tokens[i + 1] ?? "")) {
      const next = tokens[++i];
      parts.push(`${token}.${next.slice(0, -1)}${next.at(-1)?.toUpperCase()}`);
      continue;
    }
    parts.push(prettySlugToken(token));
  }
  return parts.join(" ");
}

function prettySlugToken(token: string): string {
  const params = token.match(/^(\d+(?:\.\d+)?)([bm])$/);
  if (params) return `${params[1]}${params[2].toUpperCase()}`;
  const mixed = token.match(/^([a-z]+)([\d.]*)$/);
  if (mixed) {
    const word = mixed[1];
    const label = /[aeiou]/.test(word)
      ? word.charAt(0).toUpperCase() + word.slice(1)
      : word.toUpperCase();
    return `${label}${mixed[2]}`;
  }
  return token;
}

function replicaOf(model: ModelIdentityInput): string | undefined {
  const value = metaValue(model, ["replica", "replicaIndex", "instance"]);
  if (value !== undefined) return String(value).replace(/^r/i, "");
  return slugIdentity(model).replica;
}

function baseDisplayName(
  input: ModelIdentityInput,
  includeOrigin: boolean,
  includeContext: boolean,
): string {
  const title = cleanModelLabel(input.title ?? input.modelTitle);
  const modelName = prettyModelId(input.model ?? input.modelId);
  const architecture = cleanModelLabel(
    String(metaValue(input, ["architecture", "family"]) ?? ""),
  );
  const params = formatParams(
    metaValue(input, ["parameterSize", "parameters", "parameterCount"]),
  );
  const quantRaw = cleanModelLabel(
    String(metaValue(input, ["quantization", "quant"]) ?? ""),
  );
  const quant = quantRaw?.toUpperCase();
  const slug = slugIdentity(input);
  const titleIsSlug = Boolean(title && slug.name && !title.includes(" "));
  const derived = !title || titleIsSlug;
  let name =
    (title && !titleIsSlug ? title : undefined) ??
    (architecture
      ? [architecture, params, quant].filter(Boolean).join(" ")
      : slug.name ?? modelName) ??
    "";
  if (!name) {
    const provider = cleanModelLabel(
      String(
        metaValue(input, ["provider", "underlyingProviderName"]) ?? "",
      ),
    );
    name = provider ? `${provider} model` : "Model";
  }
  const details: string[] = [];
  for (const detail of [architecture, params, quant]) {
    if (detail && !containsToken(name, detail) && !details.includes(detail)) {
      details.push(detail);
    }
  }
  const hasMetadata = details.length > 0 || Boolean(architecture || params || quant);
  if (includeContext && (derived || hasMetadata || slug.context)) {
    const ctx = formatContext(contextTokens(input) ?? slug.context);
    if (ctx && !details.includes(ctx)) {
      details.push(ctx);
    }
  }
  if (slug.replica && !containsToken(name, `replica${slug.replica}`)) {
    details.push(`replica ${slug.replica}`);
  }
  if (slug.device && !containsToken(name, slug.device)) {
    details.push(slug.device);
  }
  if (details.length) name = `${name} · ${details.join(" · ")}`;
  if (includeOrigin) {
    const origin = originLabel(input);
    if (origin && !containsToken(name, origin)) {
      name = `${name} · ${origin}`;
    }
  }
  return name;
}

export function modelDisplayName(
  input: ModelIdentityInput,
  options?: {
    peers?: readonly ModelIdentityInput[];
    includeOrigin?: boolean;
    includeContext?: boolean;
  },
): string {
  const includeOrigin = options?.includeOrigin ?? false;
  const includeContext = options?.includeContext ?? true;
  const explicitDisplay = cleanModelLabel(
    String(metaValue(input, ["displayName"]) ?? ""),
  );
  const explicitSlug =
    cleanModelLabel(String(metaValue(input, ["slug"]) ?? "")) ??
    (instanceUuidOf(input)
      ? cleanModelLabel(input.model ?? input.modelId)
      : undefined);
  if (explicitDisplay && explicitSlug && explicitDisplay !== explicitSlug) {
    const origin = includeOrigin ? originLabel(input) : undefined;
    return origin
      ? `${explicitDisplay} \u00b7 ${explicitSlug} \u00b7 ${origin}`
      : `${explicitDisplay} \u00b7 ${explicitSlug}`;
  }
  const name = baseDisplayName(input, includeOrigin, includeContext);
  const peers = options?.peers;
  if (!peers || peers.length < 2) return name;
  const duplicates = peers.filter(
    (peer) =>
      baseDisplayName(peer, includeOrigin, includeContext) === name,
  );
  if (duplicates.length < 2) return name;
  const endpoints = duplicates.map(endpointLabel);
  const ownEndpoint = endpointLabel(input);
  if (
    ownEndpoint &&
    new Set(endpoints.filter(Boolean)).size === duplicates.length
  ) {
    return `${name} · ${ownEndpoint}`;
  }
  const index = duplicates.findIndex((peer) => peer === input);
  const ordinal =
    index >= 0
      ? index + 1
      : duplicates.findIndex(
          (peer) =>
            peer.model === input.model &&
            peer.modelId === input.modelId &&
            peer.title === input.title &&
            peer.origin === input.origin &&
            peer.originName === input.originName &&
            peer.apiBase === input.apiBase,
        ) + 1;
  return `${name} · instance ${ordinal > 0 ? ordinal : duplicates.length}`;
}

export function modelSelectionKey(
  model: ModelIdentityInput & { model: string },
): string {
  const instance = instanceIdentityKey(model);
  if (instance) return instance;
  const slug = cleanModelLabel(model.slug ?? undefined) ?? model.model;
  return model.origin === "ssh"
    ? `ssh:${model.originName ?? ""}:${slug}`
    : model.title &&
        !isPlaceholderModelAlias(model.title) &&
        !isLegacyModelAlias(model.title)
      ? model.title
      : slug;
}

export function modelIdentityKey(
  model: ModelIdentityInput & { model: string },
): string {
  const instance = instanceIdentityKey(model);
  if (instance) return instance;
  const identity = [
    model.uniqueId ? `uniqueId=${encodeURIComponent(model.uniqueId)}` : "",
    model.apiBase ? `apiBase=${encodeURIComponent(model.apiBase)}` : "",
  ].filter(Boolean);
  const base = modelSelectionKey(model);
  return identity.length ? `${base}|${identity.join("|")}` : base;
}

export function resolveModelSelection<
  T extends ModelIdentityInput & { model: string },
>(models: readonly T[], persisted?: string | null): T | undefined {
  const key = (persisted ?? "").trim();
  if (!key || !models.length) return undefined;
  if (key.startsWith("instance:")) {
    const matches = models.filter((model) => instanceIdentityKey(model) === key);
    return matches.length === 1 ? matches[0] : undefined;
  }
  const available = (list: readonly T[]) =>
    list.find((model) => !model.unavailable) ?? list[0];
  const exactIdentity = models.filter((model) => modelIdentityKey(model) === key);
  if (exactIdentity.length) return available(exactIdentity);
  const exactKey = models.filter((model) => modelSelectionKey(model) === key);
  if (exactKey.length) {
    const identities = new Set(exactKey.map(modelIdentityKey));
    return identities.size === 1 ? available(exactKey) : undefined;
  }

  const baseKey = key.split("|")[0];
  const sshParts = baseKey.match(/^ssh:([^:]*):([\s\S]+)$/i);
  if (sshParts) {
    const machine = sshParts[1];
    const wanted = sshParts[2];
    const candidates = models.filter(
      (model) =>
        model.origin === "ssh" && (!machine || model.originName === machine),
    );
    const exact = candidates.filter(
      (model) =>
        model.model === wanted ||
        model.modelId === wanted ||
        model.title === wanted,
    );
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return undefined;
    if (!isPlaceholderModelAlias(wanted)) return undefined;
    const alias = candidates.filter(
      (model) =>
        model.title?.toLowerCase() === wanted.toLowerCase() ||
        model.model.toLowerCase() === wanted.toLowerCase() ||
        model.modelId?.toLowerCase() === wanted.toLowerCase(),
    );
    if (alias.length) return available(alias);
    const letter = wanted.match(/[-_\s]([a-z])$/i)?.[1]?.toLowerCase();
    if (!letter) return undefined;
    const replica = String(letter.charCodeAt(0) - 96);
    const replicaMatches = candidates.filter(
      (model) => replicaOf(model) === replica,
    );
    if (replicaMatches.length) return available(replicaMatches);
    const sorted = [...candidates].sort((a, b) =>
      modelDisplayName(a).localeCompare(modelDisplayName(b)),
    );
    const index = letter.charCodeAt(0) - 97;
    return sorted.length === 1 ? sorted[0] : available(sorted.slice(index, index + 1));
  }

  const exactTitle = models.filter((model) => model.title === baseKey);
  if (exactTitle.length) return available(exactTitle);
  const exactModel = models.filter(
    (model) =>
      model.model === baseKey || model.modelId === baseKey || model.slug === baseKey,
  );
  if (exactModel.length) {
    const identities = new Set(exactModel.map(modelIdentityKey));
    return identities.size === 1 ? available(exactModel) : undefined;
  }
  if (!isPlaceholderModelAlias(baseKey)) return undefined;
  const aliasMatches = models.filter(
    (model) =>
      model.title?.toLowerCase() === baseKey.toLowerCase() ||
      model.model.toLowerCase() === baseKey.toLowerCase() ||
      model.modelId?.toLowerCase() === baseKey.toLowerCase(),
  );
  if (aliasMatches.length) return available(aliasMatches);
  const letterIndex = baseKey.match(/[-_\s]([a-z])$/i)?.[1]?.toLowerCase();
  if (letterIndex) {
    const replica = String(letterIndex.charCodeAt(0) - 96);
    const replicaMatches = models.filter(
      (model) => replicaOf(model) === replica,
    );
    if (replicaMatches.length) return available(replicaMatches);
  }
  let candidates = models.filter(
    (model) => model.origin === "local" || model.origin === "ssh",
  );
  if (!candidates.length) candidates = [...models];
  const sorted = [...candidates].sort((a, b) =>
    modelDisplayName(a).localeCompare(modelDisplayName(b)),
  );
  const letter = baseKey.match(/[-_\s]([a-z])$/i)?.[1]?.toLowerCase();
  const index = letter ? letter.charCodeAt(0) - 97 : 0;
  return available(sorted.slice(index, index + 1).length
    ? sorted.slice(index, index + 1)
    : sorted);
}
