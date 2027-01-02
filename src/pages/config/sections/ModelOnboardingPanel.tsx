import { useEffect, useState } from "react";
import { loadRuntimeConfig } from "../../../config";
import { Card } from "../../../components/ui/Card";
import {
  canStartDownload,
  detailsLines,
  inspectWarning,
  isTerminalJobState,
  progressLabel,
  type InspectView,
  type JobView,
  type SshHostView,
} from "./modelOnboarding";

async function backendBase(): Promise<string> {
  const config = await loadRuntimeConfig();
  return (config.backendUrl ?? "").replace(/\/$/, "");
}

export function ModelOnboardingPanel() {
  const [targetId, setTargetId] = useState("local");
  const [hosts, setHosts] = useState<SshHostView[]>([]);
  const [hostsError, setHostsError] = useState<string>();
  const [sourceKind, setSourceKind] = useState<"huggingface" | "url" | "local">(
    "huggingface",
  );
  const [repo, setRepo] = useState("");
  const [file, setFile] = useState("");
  const [url, setUrl] = useState("");
  const [path, setPath] = useState("");
  const [mmproj, setMmproj] = useState("");
  const [parallelSlots, setParallelSlots] = useState(1);
  const [inspect, setInspect] = useState<InspectView>();
  const [job, setJob] = useState<JobView>();
  const [details, setDetails] = useState<JobView>();
  const [showDetails, setShowDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const selectedHost = hosts.find((host) => `ssh:${host.host}` === targetId);
  const targetConnected =
    targetId === "local" || Boolean(selectedHost?.connected);
  const target =
    targetId === "local"
      ? { kind: "local" }
      : {
          kind: "ssh",
          endpointId: selectedHost?.host ?? targetId.slice(4),
          connected: Boolean(selectedHost?.connected),
        };
  const source =
    sourceKind === "huggingface"
      ? { kind: "huggingface", repo, file }
      : sourceKind === "url"
        ? { kind: "url", url }
        : { kind: "local", path };
  const warning = inspectWarning(inspect);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const base = await backendBase();
        const res = await fetch(`${base}/api/ssh/status`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (!cancelled) {
          setHosts(Array.isArray(data.hosts) ? data.hosts : []);
        }
      } catch {
        if (!cancelled) {
          setHostsError(
            "Could not load SSH machines. Local target still works, connect SSH machines in Settings.",
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!job || isTerminalJobState(job.state)) return;
    const timer = setInterval(async () => {
      try {
        const base = await backendBase();
        const res = await fetch(
          `${base}/api/model-onboarding/jobs/${encodeURIComponent(job.id)}`,
        );
        if (res.ok) setJob(await res.json());
      } catch {
        return;
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [job]);

  function invalidateInspect() {
    setInspect(undefined);
    setDetails(undefined);
    setShowDetails(false);
  }

  function payload() {
    const trimmed = mmproj.trim();
    return {
      target,
      source,
      parallelSlots,
      ...(trimmed
        ? /^https?:\/\//i.test(trimmed)
          ? { mmprojUrl: trimmed }
          : { mmprojPath: trimmed }
        : {}),
    };
  }

  async function post(route: string, body: unknown) {
    const base = await backendBase();
    const res = await fetch(`${base}/api/model-onboarding/${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok && route === "inspect") {
      throw new Error(data.error ?? "inspect failed");
    }
    return data;
  }

  async function runInspect() {
    setBusy(true);
    setError(undefined);
    try {
      setInspect(await post("inspect", payload()));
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
      setJob(await post("jobs", payload()));
      setDetails(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function retry() {
    if (!job) return;
    setBusy(true);
    setError(undefined);
    try {
      setJob(await post(`jobs/${job.id}/retry`, payload()));
      setDetails(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!job) return;
    setJob(await post(`jobs/${job.id}/cancel`, {}));
  }

  async function toggleDetails() {
    if (showDetails) {
      setShowDetails(false);
      return;
    }
    setShowDetails(true);
    if (!job) return;
    try {
      const base = await backendBase();
      const res = await fetch(
        `${base}/api/model-onboarding/instances/${encodeURIComponent(job.slug)}/details?endpointId=${encodeURIComponent(job.endpointId)}`,
      );
      if (res.ok) {
        const data = await res.json();
        if (data.job) setDetails(data.job);
      }
    } catch {
      return;
    }
  }

  return (
    <Card>
      <div className="space-y-3 p-4">
        <h3 className="text-sm font-semibold">Add model</h3>
        <label className="block text-xs">
          Target machine
          <select
            aria-label="Target machine"
            id="onboarding-target"
            name="onboarding-target"
            autoComplete="off"
            value={targetId}
            onChange={(e) => {
              setTargetId(e.target.value);
              invalidateInspect();
            }}
          >
            <option value="local">Local</option>
            {hosts.map((host) => (
              <option key={host.host} value={`ssh:${host.host}`}>
                {host.label ?? host.host} (
                {host.connected ? "connected" : "disconnected"})
              </option>
            ))}
          </select>
        </label>
        {hostsError && <p className="text-xs">{hostsError}</p>}
        {targetId !== "local" && !targetConnected && (
          <p className="text-xs">
            SSH target disconnected. Connect it in Settings before downloading,
            nothing is downloaded to this machine instead.
          </p>
        )}
        <label className="block text-xs">
          Source
          <select
            aria-label="Source"
            id="onboarding-source"
            name="onboarding-source"
            autoComplete="off"
            value={sourceKind}
            onChange={(e) => {
              setSourceKind(e.target.value as typeof sourceKind);
              invalidateInspect();
            }}
          >
            <option value="huggingface">Hugging Face</option>
            <option value="url">URL</option>
            <option value="local">Local GGUF path</option>
          </select>
        </label>
        {sourceKind === "huggingface" && (
          <div className="space-y-2">
            <input
              aria-label="Hugging Face repo"
              id="onboarding-hf-repo"
              name="onboarding-hf-repo"
              autoComplete="off"
              placeholder="owner/repo-GGUF"
              value={repo}
              onChange={(e) => {
                setRepo(e.target.value);
                invalidateInspect();
              }}
            />
            <input
              aria-label="Hugging Face file"
              id="onboarding-hf-file"
              name="onboarding-hf-file"
              autoComplete="off"
              placeholder="model-Q4_0.gguf"
              value={file}
              onChange={(e) => {
                setFile(e.target.value);
                invalidateInspect();
              }}
            />
          </div>
        )}
        {sourceKind === "url" && (
          <input
            aria-label="Model URL"
            id="onboarding-url"
            name="onboarding-url"
            autoComplete="off"
            placeholder="https://.../model.gguf"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              invalidateInspect();
            }}
          />
        )}
        {sourceKind === "local" && (
          <input
            aria-label="Local GGUF path"
            id="onboarding-local-path"
            name="onboarding-local-path"
            autoComplete="off"
            placeholder="/path/on/target/model.gguf"
            value={path}
            onChange={(e) => {
              setPath(e.target.value);
              invalidateInspect();
            }}
          />
        )}
        <input
          aria-label="mmproj path or URL"
          id="onboarding-mmproj"
          name="onboarding-mmproj"
          autoComplete="off"
          placeholder="mmproj path or URL (vision, optional)"
          value={mmproj}
          onChange={(e) => {
            setMmproj(e.target.value);
            invalidateInspect();
          }}
        />
        <label className="block text-xs">
          Parallel slots
          <input
            aria-label="Parallel slots"
            id="onboarding-parallel"
            name="onboarding-parallel"
            autoComplete="off"
            type="number"
            min={1}
            max={16}
            value={parallelSlots}
            onChange={(e) => {
              setParallelSlots(Number(e.target.value) || 1);
              invalidateInspect();
            }}
          />
        </label>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void runInspect()}
          >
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
        {error && (
          <p role="alert" className="text-xs">
            {error}
          </p>
        )}
        {warning && (
          <p role="alert" className="text-xs">
            {warning}
          </p>
        )}
        {inspect?.supported && (
          <p className="text-xs">
            {inspect.fileName}
            {inspect.gguf?.architecture
              ? `, architecture ${inspect.gguf.architecture}`
              : ""}
            {inspect.gguf?.quant ? `, ${inspect.gguf.quant}` : ""}
            {inspect.gguf?.vision ? ", vision" : ""}
            {inspect.mmproj
              ? `, mmproj ${inspect.mmproj.fileName} ${inspect.mmproj.paired ? "paired" : "mismatch"}`
              : ""}
            {inspect.effectiveContextTokens
              ? `, context ${inspect.effectiveContextTokens}`
              : ""}
            {inspect.parallelSlots ? `, parallel ${inspect.parallelSlots}` : ""}
            {inspect.duplicateOf ? `, duplicate of ${inspect.duplicateOf}` : ""}
          </p>
        )}
        {inspect?.warnings.map((w) => (
          <p key={w} className="text-xs">
            {w}
          </p>
        ))}
        {job && (
          <div className="space-y-2">
            <p className="text-xs">{progressLabel(job)}</p>
            <div className="flex gap-2">
              {(job.state === "failed" ||
                job.state === "cancelled" ||
                job.state === "unsupported") && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void retry()}
                >
                  Retry
                </button>
              )}
              {job.state === "downloading" && (
                <button type="button" onClick={() => void cancel()}>
                  Cancel
                </button>
              )}
              <button type="button" onClick={() => void toggleDetails()}>
                Details
              </button>
            </div>
            {showDetails && (
              <div aria-label="Instance details" className="space-y-1">
                {detailsLines(details ?? job).map((line) => (
                  <p key={line} className="text-xs">
                    {line}
                  </p>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
