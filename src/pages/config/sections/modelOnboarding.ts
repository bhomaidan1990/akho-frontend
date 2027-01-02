export interface InspectView {
  supported: boolean;
  fileName: string;
  sizeBytes?: number;
  sha256?: string;
  warnings: string[];
  error?: {
    code: string;
    message: string;
    recovery: string;
    requiredLlamaCppBuild?: number;
    currentLlamaCppBuild?: number;
  };
  gguf?: {
    architecture?: string;
    quant?: string;
    trainedContextTokens?: number;
    vision?: boolean;
    clipProjectorType?: string;
  };
  mmproj?: { fileName: string; clipProjectorType?: string; paired: boolean };
  effectiveContextTokens?: number;
  minContextTokens?: number;
  parallelSlots?: number;
  duplicateOf?: string;
}

export interface JobView {
  id: string;
  slug: string;
  endpointId: string;
  state: string;
  downloadedBytes: number;
  totalBytes?: number;
  resumeOffset: number;
  sha256?: string;
  targetPath?: string;
  mmprojPath?: string;
  discoveredModelId?: string;
  parallelSlots?: number;
  inspect?: InspectView;
  error?: InspectView["error"];
}

export interface SshHostView {
  host: string;
  id?: string;
  label?: string;
  connected?: boolean;
  state?: string;
  detail?: string;
}

export function inspectWarning(inspect?: InspectView): string | undefined {
  if (!inspect || inspect.supported) return undefined;
  const required = inspect.error?.requiredLlamaCppBuild;
  const current = inspect.error?.currentLlamaCppBuild;
  const builds = required
    ? ` Requires llama.cpp b${required}+${current ? `, target runtime is b${current}` : ""}.`
    : "";
  return `Unsupported before download: ${inspect.error?.message ?? "not supported on this target"}${builds} ${inspect.error?.recovery ?? ""}`.trim();
}

export function canStartDownload(
  inspect?: InspectView,
  targetConnected = true,
): boolean {
  return Boolean(inspect?.supported && targetConnected);
}

export function isTerminalJobState(state?: string): boolean {
  return ["ready", "failed", "unsupported", "cancelled"].includes(state ?? "");
}

export function progressLabel(job?: JobView): string {
  if (!job) return "";
  const total = job.totalBytes ? ` of ${job.totalBytes}` : "";
  const percent =
    job.totalBytes && job.totalBytes > 0
      ? ` (${Math.min(100, Math.floor((job.downloadedBytes / job.totalBytes) * 100))}%)`
      : "";
  const resume =
    job.resumeOffset > 0 && job.state !== "ready"
      ? `, resume offset ${job.resumeOffset}`
      : "";
  return `${job.state}: ${job.downloadedBytes}${total} bytes${percent}${resume}`;
}

export function detailsLines(job?: JobView): string[] {
  if (!job) return [];
  const lines = [
    `Instance ${job.slug} on ${job.endpointId}`,
    progressLabel(job),
  ];
  if (job.targetPath) lines.push(`Target path: ${job.targetPath}`);
  if (job.mmprojPath) lines.push(`Projector: ${job.mmprojPath}`);
  if (job.discoveredModelId) {
    lines.push(`Discovered model: ${job.discoveredModelId}`);
  }
  if (job.inspect?.effectiveContextTokens) {
    lines.push(
      `Context ${job.inspect.effectiveContextTokens} tokens, parallel ${job.parallelSlots ?? job.inspect.parallelSlots ?? 1}`,
    );
  }
  if (job.error) {
    lines.push(`Failed: ${job.error.message}`);
    lines.push(`Recovery: ${job.error.recovery}`);
  }
  return lines;
}
