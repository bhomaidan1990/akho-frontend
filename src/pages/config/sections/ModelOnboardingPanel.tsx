import { useState } from "react";
import { loadRuntimeConfig } from "../../../config";
import { Card } from "../../../components/ui/Card";
import {
  canStartDownload,
  detailsLines,
  inspectWarning,
  progressLabel,
  type InspectView,
  type JobView,
} from "./modelOnboarding";

async function backendBase(): Promise<string> {
  const config = await loadRuntimeConfig();
  return (config.backendUrl ?? "").replace(/\/$/, "");
}

export function ModelOnboardingPanel() {
  const [targetKind, setTargetKind] = useState<"local" | "ssh">("local");
  const [endpointId, setEndpointId] = useState("");
  const [sshConnected, setSshConnected] = useState(false);
  const [sourceKind, setSourceKind] = useState<"huggingface" | "url" | "local">("huggingface");
  const [repo, setRepo] = useState("");
  const [file, setFile] = useState("");
  const [url, setUrl] = useState("");
  const [path, setPath] = useState("");
  const [inspect, setInspect] = useState<InspectView>();
  const [job, setJob] = useState<JobView>();
  const [showDetails, setShowDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const target =
    targetKind === "local"
      ? { kind: "local" }
      : { kind: "ssh", endpointId, connected: sshConnected };
  const source =
    sourceKind === "huggingface"
      ? { kind: "huggingface", repo, file }
      : sourceKind === "url"
        ? { kind: "url", url }
        : { kind: "local", path };
  const warning = inspectWarning(inspect);
  const targetConnected = targetKind === "local" || sshConnected;

  async function post(route: string, body: unknown) {
    const base = await backendBase();
    const res = await fetch(`${base}/api/model-onboarding/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && route === "inspect") throw new Error(data.error ?? "inspect failed");
    return data;
  }

  async function runInspect() {
    setBusy(true);
    setError(undefined);
    try {
      setInspect(await post("inspect", { target, source }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function start() {
    setBusy(true);
    setError(undefined);
    try {
      setJob(await post("jobs", { target, source }));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function retry() {
    if (!job) return;
    setBusy(true);
    try {
      setJob(await post(`jobs/${job.id}/retry`, {}));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!job) return;
    setJob(await post(`jobs/${job.id}/cancel`, {}));
  }

  return (
    <Card>
      <div className="space-y-3 p-4">
        <h3 className="text-sm font-semibold">Add model</h3>
        <label className="block text-xs">
          Target machine
          <select
            aria-label="Target machine"
            value={targetKind}
            onChange={(e) => setTargetKind(e.target.value as "local" | "ssh")}
          >
            <option value="local">Local</option>
            <option value="ssh">SSH machine</option>
          </select>
        </label>
        {targetKind === "ssh" && (
          <div className="space-y-2">
            <input
              aria-label="SSH endpoint id"
              placeholder="SSH endpoint id"
              value={endpointId}
              onChange={(e) => setEndpointId(e.target.value)}
            />
            <label className="block text-xs">
              <input
                type="checkbox"
                checked={sshConnected}
                onChange={(e) => setSshConnected(e.target.checked)}
              />{" "}
              SSH target connected
            </label>
            {!sshConnected && <p className="text-xs">SSH target disconnected. Connect it before downloading.</p>}
          </div>
        )}
        <label className="block text-xs">
          Source
          <select
            aria-label="Source"
            value={sourceKind}
            onChange={(e) => setSourceKind(e.target.value as typeof sourceKind)}
          >
            <option value="huggingface">Hugging Face</option>
            <option value="url">URL</option>
            <option value="local">Local GGUF path</option>
          </select>
        </label>
        {sourceKind === "huggingface" && (
          <div className="space-y-2">
            <input aria-label="Hugging Face repo" placeholder="owner/repo-GGUF" value={repo} onChange={(e) => setRepo(e.target.value)} />
            <input aria-label="Hugging Face file" placeholder="model-Q4_0.gguf" value={file} onChange={(e) => setFile(e.target.value)} />
          </div>
        )}
        {sourceKind === "url" && (
          <input aria-label="Model URL" placeholder="https://.../model.gguf" value={url} onChange={(e) => setUrl(e.target.value)} />
        )}
        {sourceKind === "local" && (
          <input aria-label="Local GGUF path" placeholder="/path/to/model.gguf" value={path} onChange={(e) => setPath(e.target.value)} />
        )}
        <div className="flex gap-2">
          <button type="button" disabled={busy} onClick={() => void runInspect()}>
            Inspect
          </button>
          <button
            type="button"
            disabled={busy || !canStartDownload(inspect, targetConnected)}
            onClick={() => void start()}
          >
            Download
          </button>
        </div>
        {warning && (
          <p role="alert" className="text-xs">
            {warning}
          </p>
        )}
        {inspect?.supported && (
          <p className="text-xs">
            {inspect.fileName}
            {inspect.gguf?.architecture ? `, architecture ${inspect.gguf.architecture}` : ""}
            {inspect.gguf?.quant ? `, ${inspect.gguf.quant}` : ""}
            {inspect.effectiveContextTokens ? `, context ${inspect.effectiveContextTokens}` : ""}
            {inspect.duplicateOf ? `, duplicate of ${inspect.duplicateOf}` : ""}
          </p>
        )}
        {inspect?.warnings.map((w) => (
          <p key={w} className="text-xs">{w}</p>
        ))}
        {job && (
          <div className="space-y-2">
            <p className="text-xs">{progressLabel(job)}</p>
            <div className="flex gap-2">
              {(job.state === "failed" || job.state === "cancelled" || job.state === "unsupported") && (
                <button type="button" disabled={busy} onClick={() => void retry()}>
                  Retry
                </button>
              )}
              {job.state === "downloading" && (
                <button type="button" onClick={() => void cancel()}>
                  Cancel
                </button>
              )}
              <button type="button" onClick={() => setShowDetails((v) => !v)}>
                Details
              </button>
            </div>
            {showDetails && (
              <div aria-label="Instance details" className="space-y-1">
                {detailsLines(job).map((line) => (
                  <p key={line} className="text-xs">{line}</p>
                ))}
              </div>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-xs">{error}</p>
        )}
      </div>
    </Card>
  );
}
