export interface InspectView {
  supported: boolean;
  fileName: string;
  warnings: string[];
  error?: {
    code: string;
    message: string;
    recovery: string;
    requiredLlamaCppBuild?: number;
    currentLlamaCppBuild?: number;
  };
  gguf?: { architecture?: string; quant?: string; trainedContextTokens?: number; vision?: boolean };
  effectiveContextTokens?: number;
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
  error?: InspectView["error"];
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

export function canStartDownload(inspect?: InspectView, targetConnected = true): boolean {
  return Boolean(inspect?.supported && targetConnected);
}

export function progressLabel(job?: JobView): string {
  if (!job) return "";
  const total = job.totalBytes ? ` of ${job.totalBytes}` : "";
  const resume = job.resumeOffset > 0 && job.state !== "ready" ? `, resume offset ${job.resumeOffset}` : "";
  return `${job.state}: ${job.downloadedBytes}${total} bytes${resume}`;
}

export function detailsLines(job?: JobView): string[] {
  if (!job) return [];
  const lines = [
    `Instance ${job.slug} on ${job.endpointId}`,
    progressLabel(job),
  ];
  if (job.error) {
    lines.push(`Failed: ${job.error.message}`);
    lines.push(`Recovery: ${job.error.recovery}`);
  }
  return lines;
}
