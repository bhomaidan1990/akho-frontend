import { useCallback, useEffect, useState } from "react";
import { Button } from "../../../components/ui/Button";
import { Card } from "../../../components/ui/Card";
import { loadRuntimeConfig } from "../../../config";

interface SshMachineHost {
  host: string;
  user?: string;
  sshPort?: number;
  remotePort?: number;
  provider?: string;
  connected?: boolean;
  source?: string;
}

interface MachineRow {
  key: string;
  labels: string[];
  provider: string;
  connected: boolean;
  secretName?: string;
}

// Mirrors backend sshInferenceSecretName: the credential store is keyed
// by this name, and only names are ever read back.
export function sshInferenceSecretName(
  host: string,
  provider: string,
): string | undefined {
  if (provider === "ollama") return undefined;
  const providerPart = provider.toUpperCase().replace(/[^A-Z0-9]+/g, "_");
  const hostPart = host
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return hostPart
    ? `${providerPart}_INFERENCE_API_KEY_${hostPart}`
    : undefined;
}

function providerLabel(provider: string): string {
  if (provider === "llamarack") return "LlamaRack";
  if (provider === "llama.cpp") return "llama.cpp";
  if (provider === "ollama") return "Ollama (legacy)";
  return provider;
}

function machineRows(hosts: SshMachineHost[]): MachineRow[] {
  const rows = new Map<string, MachineRow>();
  for (const entry of hosts) {
    const host = String(entry.host ?? "").trim();
    if (!host) continue;
    const provider = String(entry.provider ?? "llamarack")
      .trim()
      .toLowerCase();
    const secretName = sshInferenceSecretName(host, provider);
    const key = secretName ?? `${provider}:${host}`;
    const label = entry.user ? `${entry.user}@${host}` : host;
    const existing = rows.get(key);
    if (existing) {
      if (!existing.labels.includes(label)) existing.labels.push(label);
      existing.connected = existing.connected || Boolean(entry.connected);
    } else {
      rows.set(key, {
        key,
        labels: [label],
        provider,
        connected: Boolean(entry.connected),
        secretName,
      });
    }
  }
  return [...rows.values()];
}

async function backendBase(): Promise<string> {
  const config = await loadRuntimeConfig();
  return (config.backendUrl ?? "").replace(/\/$/, "");
}

export function SshSettingsSection() {
  const [rows, setRows] = useState<MachineRow[]>();
  const [secretNames, setSecretNames] = useState<string[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string>();
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [error, setError] = useState<string>();

  const refresh = useCallback(async () => {
    const base = await backendBase();
    const [statusRes, secretsRes] = await Promise.all([
      fetch(`${base}/api/ssh/status`),
      fetch(`${base}/api/secrets`),
    ]);
    if (!statusRes.ok || !secretsRes.ok) {
      throw new Error("load failed");
    }
    const status = await statusRes.json();
    const secrets = await secretsRes.json();
    setRows(machineRows(Array.isArray(status.hosts) ? status.hosts : []));
    setSecretNames(
      Array.isArray(secrets.names)
        ? secrets.names.filter((name: unknown) => typeof name === "string")
        : [],
    );
  }, []);

  useEffect(() => {
    refresh().catch(() =>
      setError("Could not load SSH machines or saved key status."),
    );
  }, [refresh]);

  async function saveKey(row: MachineRow) {
    const value = (values[row.key] ?? "").trim();
    if (!row.secretName || !value) return;
    setBusyKey(row.key);
    setError(undefined);
    setNotice(undefined);
    try {
      const base = await backendBase();
      const res = await fetch(`${base}/api/secrets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: row.secretName, value }),
      });
      if (!res.ok) throw new Error("save failed");
      const body = await res.json().catch(() => undefined);
      if (Array.isArray(body?.names)) setSecretNames(body.names);
      setValues((current) => ({ ...current, [row.key]: "" }));
      setNotice(
        `API key saved for ${row.labels.join(", ")}. Reconnect the machine to use it.`,
      );
    } catch {
      setError(
        `Could not save the API key for ${row.labels.join(", ")}. The key was not stored.`,
      );
    } finally {
      setBusyKey(undefined);
    }
  }

  async function removeKey(row: MachineRow) {
    if (!row.secretName) return;
    setBusyKey(row.key);
    setError(undefined);
    setNotice(undefined);
    try {
      const base = await backendBase();
      const res = await fetch(`${base}/api/secrets`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: row.secretName }),
      });
      if (!res.ok) throw new Error("remove failed");
      const body = await res.json().catch(() => undefined);
      if (Array.isArray(body?.names)) setSecretNames(body.names);
      setValues((current) => ({ ...current, [row.key]: "" }));
      setConfirmRemoveKey(undefined);
      setNotice(
        `API key removed for ${row.labels.join(", ")}. Reconnect the machine to apply the change.`,
      );
    } catch {
      setError(
        `Could not remove the API key for ${row.labels.join(", ")}.`,
      );
    } finally {
      setBusyKey(undefined);
    }
  }

  return (
    <Card>
      <div className="flex flex-col gap-3">
        <div>
          <h3 className="m-0 text-sm font-semibold">SSH Settings</h3>
          <p className="m-0 mt-1 text-xs text-description-muted">
            Per-machine inference API keys for SSH machines. Keys are
            write-only here and stored in the encrypted credential store
            under the secret name shown for each machine. The value is
            never shown again, logged, or written to plaintext config.
            Leave a key empty when the machine needs no authentication.
          </p>
        </div>

        {notice && (
          <p className="m-0 text-xs" role="status">
            {notice}
          </p>
        )}
        {error && (
          <p className="m-0 text-xs text-error" role="alert">
            {error}
          </p>
        )}

        {rows === undefined && !error && (
          <p className="m-0 text-xs text-description-muted">
            Loading SSH machines...
          </p>
        )}
        {rows !== undefined && rows.length === 0 && (
          <p className="m-0 text-xs text-description-muted">
            No SSH machines are known yet. Machines from your SSH config
            and saved SSH machines appear here automatically.
          </p>
        )}

        {rows?.map((row) => {
          const saved = row.secretName
            ? secretNames.includes(row.secretName)
            : false;
          const nameTooLong = (row.secretName?.length ?? 0) > 128;
          const busy = busyKey === row.key;
          const label = row.labels.join(", ");
          return (
            <div
              key={row.key}
              data-testid={`ssh-secret-${row.key}`}
              className="flex flex-col gap-2 rounded-[10px] border border-solid border-border bg-card px-4 py-3 text-xs"
            >
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{label}</span>
                <span className="text-description-muted">
                  {providerLabel(row.provider)}
                </span>
                <span className="text-description-muted">
                  {row.connected ? "SSH connected" : "SSH disconnected"}
                </span>
                {row.secretName && (
                  <span className="text-description-muted">
                    {saved ? "Key saved" : "No key saved"}
                  </span>
                )}
              </div>

              {row.secretName ? (
                <>
                  <span className="font-mono text-[11px] text-description-muted">
                    {row.secretName}
                  </span>
                  {nameTooLong ? (
                    <p className="m-0 text-xs text-error" role="alert">
                      This machine name makes a secret name longer than
                      the credential store allows, so a key cannot be
                      saved for it here.
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        id={`ssh-api-key-${row.key}`}
                        name={`ssh-api-key-${row.key}`}
                        autoComplete="off"
                        spellCheck={false}
                        type="password"
                        aria-label={`${label} ${providerLabel(row.provider)} API key`}
                        placeholder={
                          saved
                            ? "Enter a new key to rotate"
                            : "Enter API key"
                        }
                        value={values[row.key] ?? ""}
                        disabled={busy}
                        onChange={(event) =>
                          setValues((current) => ({
                            ...current,
                            [row.key]: event.target.value,
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter") void saveKey(row);
                        }}
                        className="h-9 min-w-56 flex-1 rounded-md border border-solid border-input-border bg-background px-3 text-sm text-foreground"
                      />
                      <Button
                        type="button"
                        variant="outline"
                        disabled={busy || !(values[row.key] ?? "").trim()}
                        aria-label={`${saved ? "Rotate" : "Save"} API key for ${label}`}
                        onClick={() => void saveKey(row)}
                      >
                        {busy
                          ? "Saving..."
                          : saved
                            ? "Rotate key"
                            : "Save key"}
                      </Button>
                      {saved &&
                        (confirmRemoveKey === row.key ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={busy}
                              aria-label={`Confirm remove API key for ${label}`}
                              onClick={() => void removeKey(row)}
                            >
                              Confirm remove
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              disabled={busy}
                              onClick={() => setConfirmRemoveKey(undefined)}
                            >
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="outline"
                            disabled={busy}
                            aria-label={`Remove API key for ${label}`}
                            onClick={() => setConfirmRemoveKey(row.key)}
                          >
                            Remove key
                          </Button>
                        ))}
                    </div>
                  )}
                </>
              ) : (
                <p className="m-0 text-xs text-description-muted">
                  No API key is used for legacy Ollama machines.
                </p>
              )}
            </div>
          );
        })}

        <div>
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              setError(undefined);
              refresh().catch(() =>
                setError("Could not load SSH machines or saved key status."),
              );
            }}
          >
            Refresh machines
          </Button>
        </div>
      </div>
    </Card>
  );
}
