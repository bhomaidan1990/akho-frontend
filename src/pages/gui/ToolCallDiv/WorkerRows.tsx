import { ToolCallState } from "@akho/contracts";
import {
  fleetBlockerKey,
  parseWorkerRunSnapshot,
  WorkerSnapshot,
  WorkerStatus,
} from "@akho/contracts/subagents/workerResult";
import { useContext, useEffect, useMemo, useState } from "react";

import {
  TailscaleApprovalModal,
  validatedTailscaleApprovalUrl,
} from "../../../components/TailscaleApprovalModal";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { ReactReduxContext } from "react-redux";
import { selectSelectedChatModel } from "../../../redux/slices/configSlice";

/**
 * Inline Phase A worker rows (issue #418). Rendered inside the
 * delegate_research tool call in the chat transcript. No Agents tab,
 * tray, or worker tab. Live state arrives as partial tool output
 * snapshots, the final snapshot is the tool output itself.
 */

const STATUS_LABEL: Record<WorkerStatus, string> = {
  queued: "Queued",
  running: "Running",
  cancelling: "Cancelling",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  timed_out: "Timed out",
  budget_exhausted: "Budget exhausted",
  blocked: "Blocked",
  interrupted: "Interrupted",
};

function statusColor(status: WorkerStatus): string {
  switch (status) {
    case "completed":
      return "text-green-500";
    case "running":
    case "cancelling":
      return "text-yellow-500";
    case "failed":
    case "timed_out":
    case "budget_exhausted":
      return "text-red-500";
    case "cancelled":
    case "interrupted":
    case "queued":
    case "blocked":
      return "text-gray-500";
  }
}

function workerOrigin(worker: WorkerSnapshot): string {
  const origin =
    worker.fleet?.origin ?? worker.scheduling?.origin ?? worker.routing?.origin;
  if (origin) {
    return origin;
  }
  const location = worker.modelLocation.trim().toLowerCase();
  if (location === "local" || location.startsWith("local ")) {
    return "local";
  }
  if (location === "ssh" || location.startsWith("ssh ")) {
    return "ssh";
  }
  return "unknown";
}

function hasFleetIdentity(worker: WorkerSnapshot): boolean {
  return Boolean(
    worker.fleet ??
      worker.agentTitle ??
      worker.machineLabel ??
      worker.endpointId ??
      worker.result?.provenance?.endpointId,
  );
}

function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function WorkerRow({
  fleet,
  objective,
  persistence,
  recovered,
  runId,
  worker,
}: {
  fleet?: boolean;
  objective?: string;
  persistence?: { durable: boolean; degraded: boolean; error?: string };
  recovered?: boolean;
  runId: string;
  worker: WorkerSnapshot;
}) {
  const ideMessenger = useContext(IdeMessengerContext);
  const [open, setOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [localApplyState, setApplyState] =
    useState<WorkerSnapshot["applyState"]>();
  const applyState = localApplyState ?? worker.applyState;
  const [applyError, setApplyError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const showWriteSection =
    worker.mode === "write" &&
    (worker.diff !== undefined || worker.status === "interrupted");
  const active =
    worker.status === "queued" ||
    worker.status === "running" ||
    worker.status === "cancelling";
  // Verification gate, issue #26: Apply is unavailable until
  // provenance-backed checks pass for this exact diff. The backend
  // re-assesses before mutation; this only mirrors that state.
  const applyBlockedReason =
    worker.applyBlockedReason ??
    (worker.mode === "write" &&
    worker.diff &&
    worker.diff.files.length > 0 &&
    worker.verificationOutcome !== "PASS"
      ? "Apply unavailable: verification did not pass for this exact diff. Reject or Abandon it, or rerun the write task to produce verified evidence."
      : undefined);

  return (
    <div
      className="rounded-[10px] border border-border px-2.5 py-1.5 shadow-sm"
      data-testid={`worker-row-${worker.workerId}`}
      data-status={worker.status}
    >
      <div className="flex min-w-0 flex-row items-center gap-2 text-[13px]">
        <span
          className={`h-2 w-2 shrink-0 rounded-full bg-current ${statusColor(worker.status)}`}
          aria-hidden
        />
        <button
          type="button"
          className="min-w-0 flex-1 truncate border-0 bg-transparent p-0 text-left text-foreground"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
        >
          <span aria-hidden title="Agent">◉</span>{" "}
          <span className="font-medium">{worker.title}</span>{" "}
          <span
            data-testid={`worker-origin-${worker.workerId}`}
            className={`rounded px-1 text-[10px] font-semibold ${
              workerOrigin(worker) === "ssh"
                ? "bg-yellow-500/20 text-yellow-400"
                : workerOrigin(worker) === "local"
                  ? "bg-green-500/20 text-green-400"
                  : "bg-gray-500/20 text-gray-400"
            }`}
          >
            {workerOrigin(worker).toUpperCase()}
          </span>{" "}
          <span className={statusColor(worker.status)}>
            {STATUS_LABEL[worker.status]}
          </span>{" "}
          <span className="text-[11px] text-description">
            {worker.modelTitle} ({worker.modelLocation}) ·{" "}
            {formatElapsed(worker.elapsedMs)} · {worker.tokensUsed} tokens
          </span>
        </button>
        {active && (
          <button
            type="button"
            className="shrink-0 rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
            disabled={cancelling || worker.status === "cancelling"}
            onClick={async () => {
              setCancelling(true);
              try {
                await ideMessenger.request("subagents/cancelWorker", {
                  runId,
                  workerId: worker.workerId,
                });
              } finally {
                setCancelling(false);
              }
            }}
          >
            Cancel
          </button>
        )}
      </div>
      <div
        className="mt-1 text-[12px] text-description"
        data-testid={`worker-lifecycle-${worker.workerId}`}
      >
        Origin{" "}
        {worker.scheduling?.origin ??
          worker.routing?.origin ??
          worker.modelLocation}{" "}
        · {worker.mode ?? "read"} worker · attempt {worker.attempt ?? 1} ·
        progress {worker.toolsCalled.length} tool call(s),{" "}
        {formatElapsed(worker.elapsedMs)}
        {objective && objective !== worker.title
          ? ` · Objective: ${objective}`
          : ""}
      </div>
      {fleet && (
        <dl
          className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[12px]"
          data-testid={`fleet-card-${worker.workerId}`}
          aria-label={`Fleet agent ${worker.fleet?.agentId ?? worker.agentTitle ?? worker.workerId}, ${STATUS_LABEL[worker.fleet?.status ?? worker.status]}`}
        >
          <dt className="text-description">Agent</dt>
          <dd className="m-0 min-w-0 break-words">
            {worker.fleet?.agentId ??
              worker.agentTitle ??
              worker.agentId ??
              worker.workerId}
          </dd>
          <dt className="text-description">Machine</dt>
          <dd className="m-0 min-w-0 break-words">
            {worker.fleet
              ? `${worker.fleet.machine} (${worker.fleet.origin})`
              : (worker.machineLabel ??
                worker.machineId ??
                worker.endpointId ??
                worker.result?.provenance?.endpointId ??
                worker.modelLocation)}
            {(
              worker.fleet?.deviceId ??
              worker.deviceId ??
              worker.result?.provenance?.deviceId
            )
              ? ` · ${worker.fleet?.deviceId ?? worker.deviceId ?? worker.result?.provenance?.deviceId}`
              : ""}
            {worker.fleet?.endpointId
              ? ` · ${worker.fleet.endpointId}`
              : ""}
          </dd>
          <dt className="text-description">Model</dt>
          <dd className="m-0 min-w-0 break-words">
            {worker.fleet?.modelTitle ?? worker.modelTitle}
            {worker.fleet?.modelId &&
            worker.fleet.modelId !== worker.fleet.modelTitle
              ? ` · ${worker.fleet.modelId}`
              : ""}
            {(
              worker.fleet?.instanceId ??
              worker.instanceId ??
              worker.result?.provenance?.instanceId
            )
              ? ` · ${worker.fleet?.instanceId ?? worker.instanceId ?? worker.result?.provenance?.instanceId}`
              : ""}
          </dd>
          <dt className="text-description">Task</dt>
          <dd className="m-0 min-w-0 break-words">
            {worker.fleet?.task ?? objective ?? worker.objective ?? worker.title}
          </dd>
          <dt className="text-description">Status</dt>
          <dd
            className={`m-0 ${statusColor(worker.fleet?.status ?? worker.status)}`}
          >
            {STATUS_LABEL[worker.fleet?.status ?? worker.status]}
          </dd>
          <dt className="text-description">Result</dt>
          <dd className="m-0 min-w-0 break-words">
            {worker.fleet?.resultSummary ??
              worker.fleet?.blocker ??
              worker.error ??
              worker.result?.summary ??
              (worker.result?.blockers.length
                ? worker.result.blockers.join("; ")
                : undefined) ??
              worker.waitingReason ??
              (active ? "Waiting for result" : "No result reported")}
          </dd>
        </dl>
      )}
      {(worker.error || worker.result?.summary) && (
        <div
          className={`mt-1 text-[12px] ${worker.error ? "text-red-500" : "text-foreground"}`}
          data-testid={`worker-outcome-${worker.workerId}`}
        >
          {worker.error ?? worker.result?.summary}
          {worker.result?.blockers.length
            ? ` Blockers: ${worker.result.blockers.join("; ")}`
            : ""}
        </div>
      )}
      {(recovered ||
        worker.status === "interrupted" ||
        persistence?.degraded) && (
        <div
          className="mt-1 text-[12px] text-yellow-500"
          data-testid={`worker-recovery-${worker.workerId}`}
        >
          {recovered || worker.status === "interrupted"
            ? "Recovered for inspection. It was not auto-restarted; apply, reject, or abandon the diff, or rerun explicitly."
            : "Run persistence is degraded, so this run is session-only and may not survive a restart."}
          {persistence?.error ? ` ${persistence.error}` : ""}
        </div>
      )}
      {(worker.repairAttempts ?? 0) > 0 || worker.decisionReason ? (
        <div
          className="mt-1 text-[12px] text-description"
          data-testid={`worker-repair-${worker.workerId}`}
        >
          Repairs: {worker.repairAttempts ?? 0} of 2
          {worker.decisionReason ? `. ${worker.decisionReason}` : ""}
        </div>
      ) : null}
      {worker.scheduling && (
        <div
          className="mt-1 text-[12px] text-description"
          data-testid={`worker-scheduling-${worker.workerId}`}
        >
          {worker.scheduling.parallelEnabled
            ? "Parallel read-only"
            : "Serial (parallel read-only off)"}{" "}
          · origin {worker.scheduling.origin} · resource limit{" "}
          {worker.scheduling.resourceLimit} ({worker.scheduling.poolKey},{" "}
          {worker.scheduling.capacityStatus}) · context{" "}
          {worker.scheduling.usage.contextTokens} tokens ·{" "}
          {worker.scheduling.usage.toolCalls} tool calls ·{" "}
          {worker.scheduling.usage.tokens} tokens · cost{" "}
          {worker.scheduling.usage.costUsd === undefined
            ? "unknown"
            : `$${worker.scheduling.usage.costUsd.toFixed(4)}`}
        </div>
      )}
      {worker.routing && (
        <details
          className="mt-1 text-[12px] text-description"
          data-testid={`worker-routing-${worker.workerId}`}
        >
          <summary className="cursor-pointer">
            Model selection: {worker.routing.source} · {worker.routing.origin}
            {worker.routing.tier ? ` · ${worker.routing.tier}` : ""}
            {worker.routing.estimatedCost !== undefined
              ? ` · estimated ${worker.routing.estimatedCost.toFixed(4)}`
              : ""}
          </summary>
          <div className="bg-list-active-background mt-1 rounded px-2 py-1.5">
            <div className="font-medium text-foreground">
              {worker.routing.modelId}
            </div>
            <div>{worker.routing.reason}</div>
            {worker.routing.excluded.length > 0 && (
              <div className="mt-1">
                Excluded candidates:
                {worker.routing.excluded.map((entry) => (
                  <div key={entry.modelId}>
                    {entry.modelId}: {entry.reasons.join("; ")}
                  </div>
                ))}
              </div>
            )}
          </div>
        </details>
      )}
      {worker.waitingReason && (
        <div
          className="mt-1 text-[12px] text-description"
          data-testid={`worker-waiting-${worker.workerId}`}
        >
          {worker.waitingReason}
        </div>
      )}
      {showWriteSection && (
        <div
          className="mt-2 flex flex-col gap-1 text-[12px]"
          data-testid="worker-diff"
        >
          <div className="text-foreground">
            {worker.status === "interrupted"
              ? "Interrupted write run recovered from its worktree. Review the diff, then apply, reject, or abandon it to free the writer slot. "
              : ""}
            {worker.diff
              ? `Diff against ${worker.diff.baseCommit.slice(0, 9)}: ${worker.diff.files.length} file(s) changed in isolated worktree. Main tree unchanged until you apply.`
              : "No diff could be computed for this run."}
          </div>
          {(worker.diff?.files ?? []).map((file) => (
            <div key={file.path} className="text-description">
              {file.status} {file.path}
              {file.binary ? " (binary)" : ""}
              {file.additions !== undefined
                ? ` +${file.additions} -${file.deletions ?? 0}`
                : ""}
              {file.renamedFrom ? ` (from ${file.renamedFrom})` : ""}
            </div>
          ))}
          {worker.isolation && (
            <div data-testid="worker-isolation">
              Isolation: {worker.isolation.description} Test execution:{" "}
              {worker.isolation.testExecution === "host-approved"
                ? "host-approved, not sandboxed"
                : "blocked"}
              .
            </div>
          )}
          {worker.diff?.patchPreview && (
            <details>
              <summary className="cursor-pointer text-description">
                View diff
              </summary>
              <pre className="max-h-64 overflow-auto whitespace-pre-wrap text-[11px] text-description">
                {worker.diff.patchPreview}
              </pre>
            </details>
          )}
          {worker.checks && worker.checks.length > 0 && (
            <div data-testid="worker-diff-verification">
              Verification: {worker.verificationOutcome ?? "NOT RUN"}
              {worker.checks.map((check) => (
                <div key={check.id} className="text-description">
                  {check.id}: {check.outcome} ({check.evidenceKind})
                  {check.reason ? `. ${check.reason}` : ""}
                </div>
              ))}
            </div>
          )}
          {applyBlockedReason &&
            (applyState === "pending" || applyState === "conflict") && (
              <div
                className="text-yellow-500"
                role="alert"
                data-testid="worker-apply-blocked"
              >
                {applyBlockedReason}
              </div>
            )}
          {applyError && (
            <div className="text-red-500" role="alert">
              {applyError}
            </div>
          )}
          {applyState === "pending" ||
          applyState === "conflict" ||
          (worker.status === "interrupted" && !applyState) ? (
            <div className="flex flex-row gap-2">
              <button
                type="button"
                data-testid="worker-diff-apply"
                className="rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
                disabled={busy || applyBlockedReason !== undefined}
                title={applyBlockedReason}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await ideMessenger.request(
                      "subagents/applyWorkerDiff",
                      { runId },
                    );
                    if (result.status === "success" && result.content.applied) {
                      setApplyState("applied");
                      setApplyError(result.content.cleanupWarning);
                    } else if (result.status === "success") {
                      const message = result.content.error ?? "Apply failed.";
                      // Conflicts need user resolution in the main
                      // tree; other failures keep the pending diff
                      // available for retry.
                      setApplyState(
                        message.startsWith("Conflict:")
                          ? "conflict"
                          : "pending",
                      );
                      setApplyError(message);
                    } else {
                      setApplyState("pending");
                      setApplyError(
                        "Apply could not reach the backend. The diff is still pending; check the connection and retry.",
                      );
                    }
                  } catch {
                    setApplyState("pending");
                    setApplyError(
                      "Apply could not reach the backend. The diff is still pending; check the connection and retry.",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Apply to main tree
              </button>
              <button
                type="button"
                data-testid="worker-diff-reject"
                className="rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await ideMessenger.request(
                      "subagents/rejectWorkerDiff",
                      { runId },
                    );
                    if (
                      result.status === "success" &&
                      result.content.rejected
                    ) {
                      setApplyState("rejected");
                      setApplyError(undefined);
                    } else if (result.status === "success") {
                      setApplyState("pending");
                      setApplyError(
                        result.content.error ??
                          "Reject failed. The diff is still pending; retry.",
                      );
                    } else {
                      setApplyState("pending");
                      setApplyError(
                        "Reject could not reach the backend. The diff is still pending; check the connection and retry.",
                      );
                    }
                  } catch {
                    setApplyState("pending");
                    setApplyError(
                      "Reject could not reach the backend. The diff is still pending; check the connection and retry.",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Reject
              </button>
              <button
                type="button"
                data-testid="worker-diff-abandon"
                className="rounded border border-border bg-transparent px-2 py-0.5 text-[12px] text-foreground disabled:opacity-50"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await ideMessenger.request(
                      "subagents/abandonWorkerRun",
                      { runId },
                    );
                    if (
                      result.status === "success" &&
                      result.content.abandoned
                    ) {
                      setApplyState("abandoned");
                      setApplyError(undefined);
                    } else if (result.status === "success") {
                      setApplyState("pending");
                      setApplyError(
                        result.content.error ??
                          "Abandon failed. The run still holds the writer slot; retry.",
                      );
                    } else {
                      setApplyState("pending");
                      setApplyError(
                        "Abandon could not reach the backend. The run still holds the writer slot; check the connection and retry.",
                      );
                    }
                  } catch {
                    setApplyState("pending");
                    setApplyError(
                      "Abandon could not reach the backend. The run still holds the writer slot; check the connection and retry.",
                    );
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Abandon
              </button>
            </div>
          ) : (
            <div className="text-description" data-testid="worker-diff-state">
              {applyState === "applied"
                ? "Applied to main tree."
                : applyState === "rejected"
                  ? "Rejected. Worktree discarded."
                  : applyState === "abandoned"
                    ? "Abandoned. Worktree discarded, writer slot freed."
                    : "No changes to apply."}
            </div>
          )}
        </div>
      )}
      {open && (
        <div className="mt-2 flex flex-col gap-1 text-[12px] text-description">
          <div>Context: {worker.contextTokens} tokens</div>
          <div>Tools allowed: {worker.toolsAllowed.join(", ")}</div>
          <div>
            Tools called:{" "}
            {worker.toolsCalled.length
              ? worker.toolsCalled.join(", ")
              : "none yet"}
          </div>
          {worker.validationFailures > 0 && (
            <div>Result validation failures: {worker.validationFailures}</div>
          )}
          {worker.result && (
            <div className="flex flex-col gap-1 text-foreground">
              {worker.result.findings.map((finding, index) => (
                <div key={index}>
                  <div>{finding.claim}</div>
                  {finding.evidence.map((evidence, evidenceIndex) => (
                    <div key={evidenceIndex} className="pl-3 text-description">
                      {evidence.path}
                      {evidence.line ? `:${evidence.line}` : ""}:{" "}
                      {evidence.observation}
                    </div>
                  ))}
                </div>
              ))}
              {worker.result.truncated && (
                <div className="text-description">
                  Result truncated to fit the context cap.
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkerRows({
  toolCallState,
}: {
  toolCallState: ToolCallState;
}) {
  const snapshot = useMemo(() => {
    for (const item of toolCallState.output ?? []) {
      const parsed = parseWorkerRunSnapshot(item.content);
      if (parsed) {
        return parsed;
      }
    }
    return undefined;
  }, [toolCallState.output]);

  const planArgs = toolCallState.parsedArgs?.plan as
    | {
        objective?: string;
        subtasks?: Array<{
          id?: string;
          objective?: string;
          dependencies?: string[];
        }>;
      }
    | undefined;
  const planSubtasks = Array.isArray(planArgs?.subtasks)
    ? planArgs.subtasks
    : [];
  const tasks = Array.isArray(toolCallState.parsedArgs?.tasks)
    ? toolCallState.parsedArgs.tasks
    : planSubtasks.map((subtask) => ({
        title: subtask.objective ?? "Plan subtask",
        objective: planArgs?.objective,
        waitingReason: subtask.dependencies?.length
          ? `Waiting for dependency ${subtask.dependencies.join(", ")}.`
          : undefined,
      }));

  const ideMessenger = useContext(IdeMessengerContext);
  const redux = useContext(ReactReduxContext);
  const coordinator = redux?.store
    ? selectSelectedChatModel(redux.store.getState() as never)
    : undefined;
  const [dismissedApprovals, setDismissedApprovals] = useState<string[]>([]);
  const [retryingApproval, setRetryingApproval] = useState(false);
  const [recovered, setRecovered] = useState<WorkerSnapshot[]>();
  const isWrite = toolCallState.toolCall.function?.name === "delegate_write";
  const terminalWithoutSnapshot =
    !snapshot &&
    isWrite &&
    (toolCallState.status === "canceled" ||
      toolCallState.status === "errored" ||
      toolCallState.status === "done");
  useEffect(() => {
    if (!terminalWithoutSnapshot) {
      return;
    }
    let cancelled = false;
    ideMessenger
      .request("subagents/recoveredWriteRuns", {})
      .then((result) => {
        if (cancelled || result.status !== "success") {
          return;
        }
        setRecovered(
          result.content.runs.map((run) => ({
            workerId: run.runId,
            title: run.title,
            status:
              run.state === "pending_approval"
                ? ("completed" as const)
                : ("interrupted" as const),
            modelTitle: "Recovered run",
            modelLocation: run.state,
            elapsedMs: 0,
            tokensUsed: 0,
            contextTokens: 0,
            toolsAllowed: [],
            toolsCalled: [],
            validationFailures: 0,
            error: run.lastError,
            mode: "write" as const,
            diff: run.diff,
            checks: run.checks,
            verificationOutcome: run.verificationOutcome,
            applyBlockedReason: run.applyApplicable
              ? undefined
              : (run.applyBlockedReason ??
                "Apply unavailable: verification did not pass for this exact diff."),
            applyState: "pending" as const,
          })),
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [terminalWithoutSnapshot, ideMessenger]);

  if (!snapshot && recovered && recovered.length > 0) {
    return (
      <div className="flex flex-col gap-2" data-testid="worker-rows-recovered">
        {recovered.map((worker) => (
          <WorkerRow
            key={worker.workerId}
            recovered
            runId={worker.workerId}
            worker={worker}
          />
        ))}
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="flex flex-col gap-2" data-testid="worker-rows-pending">
        {(tasks.length
          ? tasks
          : [
              {
                title:
                  toolCallState.toolCall.function?.name === "delegate_write"
                    ? "Write worker"
                    : "Research worker",
              },
            ]
        ).map(
          (
            task: {
              title?: string;
              objective?: string;
              waitingReason?: string;
            },
            index: number,
          ) => (
            <div
              key={index}
              className="rounded-md border border-border px-3 py-2 text-[13px] text-description"
              data-testid="worker-row-pending"
            >
              {task.title ?? `Worker ${index + 1}`} ·{" "}
              {toolCallState.status === "generated"
                ? "Waiting for approval"
                : toolCallState.status === "canceled"
                  ? "Canceled"
                  : "Queued"}
              {task.objective ? ` · Objective: ${task.objective}` : ""}
              {task.waitingReason ? ` · ${task.waitingReason}` : ""}
            </div>
          ),
        )}
      </div>
    );
  }

  const showFleet =
    snapshot.workers.length > 1 || snapshot.workers.some(hasFleetIdentity);
  const originCounts = snapshot.workers.reduce<Record<string, number>>(
    (counts, worker) => {
      const origin = workerOrigin(worker);
      const label =
        origin === "local" ? "Local" : origin === "ssh" ? "SSH" : "Other";
      counts[label] = (counts[label] ?? 0) + 1;
      return counts;
    },
    {},
  );

  return (
    <div className="flex flex-col gap-2" data-testid="worker-rows">
      {showFleet && (
      <div
        className="rounded-md border border-border px-3 py-2 text-[12px]"
        data-testid="fleet-coordinator"
      >
        <div className="font-medium text-foreground">
          ◉ Coordinator: {coordinator?.title ?? coordinator?.model ?? "selected chat model"}
          {coordinator?.originName
            ? ` · ${coordinator.originName}`
            : coordinator?.origin
              ? ` · ${coordinator.origin}`
              : ""}
        </div>
        <div className="text-description">
          Decomposes the request, assigns local and remote workers, judges
          their evidence, and synthesizes the final answer.
        </div>
        <div className="text-description">
          Collective:{" "}
          {["Local", "SSH", "Other"]
            .filter((label) => originCounts[label])
            .map((label) => `${label}: ${originCounts[label]}`)
            .join(" · ")}
        </div>
        <div className="text-description">
          Workers by machine:{" "}
          {Object.entries(
            snapshot.workers.reduce<Record<string, number>>((counts, worker) => {
              const machine =
                worker.fleet?.machine ?? worker.machineLabel ?? worker.modelLocation;
              counts[machine] = (counts[machine] ?? 0) + 1;
              return counts;
            }, {}),
          )
            .map(([machine, count]) => `${machine}: ${count}`)
            .join(" · ")}
        </div>
      </div>
      )}
      {snapshot.repairReplan && (
        <div
          className="rounded-md border border-border px-3 py-2 text-[12px]"
          data-testid="worker-repair-replan"
        >
          <div className="font-medium text-foreground">
            Repair attempts: {snapshot.repairReplan.repairAttempts} of 2 per
            task · Replans: {snapshot.repairReplan.replanCount}
            {snapshot.repairReplan.planVersion
              ? ` · Plan version ${snapshot.repairReplan.planVersion}`
              : ""}
          </div>
          {snapshot.repairReplan.decisionReason && (
            <div className="text-description">
              {snapshot.repairReplan.decisionReason}
            </div>
          )}
          {snapshot.repairReplan.approval && (
            <div
              className="text-description"
              data-testid="worker-approval-state"
              data-status={snapshot.repairReplan.approval.status}
            >
              Approval: {snapshot.repairReplan.approval.status}
              {snapshot.repairReplan.approval.reasons.length
                ? ` (${snapshot.repairReplan.approval.reasons.join(", ")})`
                : ""}
              {snapshot.repairReplan.approval.nextAction
                ? `. ${snapshot.repairReplan.approval.nextAction}`
                : ""}
            </div>
          )}
          {snapshot.repairReplan.blocked && (
            <div className="text-yellow-500" data-testid="worker-blocked-state">
              BLOCKED. Evidence:{" "}
              {snapshot.repairReplan.blocked.evidenceCheckIds.join(", ") ||
                "none"}
              . Next action: {snapshot.repairReplan.blocked.nextAction}
            </div>
          )}
          {snapshot.repairReplan.history.map((entry) => (
            <div
              key={entry.id}
              className="text-description"
              data-testid={`worker-repair-history-${entry.id}`}
            >
              Repair {entry.repairAttempt} for {entry.subtaskId ?? "task"}:{" "}
              {entry.failureCategory}, {entry.outcome}, {entry.tokens} tokens,{" "}
              {entry.latencyMs}ms
              {entry.modelId ? `, model ${entry.modelId}` : ""}
              {entry.costUsd !== undefined
                ? `, cost ${entry.costUsd}`
                : ", cost unknown"}
            </div>
          ))}
        </div>
      )}
      {snapshot.checks && snapshot.checks.length > 0 && (
        <div
          className="rounded-md border border-border px-3 py-2 text-[12px]"
          data-testid="worker-checks"
        >
          <div className="font-medium text-foreground">
            Verification: {snapshot.verificationOutcome ?? "NOT RUN"}
          </div>
          {snapshot.checks.map((check) => (
            <div
              key={check.id}
              className="text-description"
              data-testid={`worker-check-${check.id}`}
              data-outcome={check.outcome}
            >
              {check.id}: {check.outcome} ({check.evidenceKind})
              {check.exitStatus !== null ? `, exit ${check.exitStatus}` : ""}
              {check.critic
                ? `, critic ${check.critic.modelId}` +
                  (check.critic.costUsd !== undefined
                    ? `, cost ${check.critic.costUsd}`
                    : ", cost unknown")
                : ""}
              {check.reason ? `. ${check.reason}` : ""}
            </div>
          ))}
        </div>
      )}
      {snapshot.capacity && (
        <div
          className="rounded-md border border-border px-3 py-2 text-[12px]"
          data-testid="worker-capacity-reason"
          role="status"
          aria-live="polite"
        >
          <div className="font-medium text-foreground">
            {snapshot.capacity.status === "trusted"
              ? `Run capacity: ${snapshot.capacity.capacity} effective lane(s) · trusted`
              : `Run capacity: unknown (${snapshot.capacity.status}), serial fallback ${snapshot.capacity.capacity} lane`}
          </div>
          <div className="text-description">
            {snapshot.capacity.explanation}
          </div>
        </div>
      )}
      {snapshot.workers.map((worker) => (
        <WorkerRow
          key={worker.workerId}
          fleet={showFleet}
          objective={
            planSubtasks.find(
              (subtask) =>
                subtask.id === worker.subtaskId ||
                subtask.id === worker.workerId,
            )?.objective ?? planArgs?.objective
          }
          persistence={snapshot.persistence}
          runId={worker.runId ?? snapshot.runId}
          worker={worker}
        />
      ))}
      {(() => {
        const now = Date.now();
        const snapshotBlocker = (snapshot.blockers ?? []).find(
          (blocker) =>
            blocker.expiresAt > now &&
            validatedTailscaleApprovalUrl(blocker.approvalUrl) &&
            !dismissedApprovals.includes(fleetBlockerKey(blocker)),
        );
        if (snapshotBlocker) {
          const url = validatedTailscaleApprovalUrl(
            snapshotBlocker.approvalUrl,
          )!;
          const bridge = (
            window as unknown as {
              desktopSshMachines?: {
                list(): Promise<Array<{ id: string; label: string }>>;
                setConnected(id: string, connected: boolean): Promise<unknown>;
              };
            }
          ).desktopSshMachines;
          return (
            <TailscaleApprovalModal
              machineLabel={snapshotBlocker.machine}
              approvalUrl={url}
              detail={`${snapshotBlocker.user ? `${snapshotBlocker.user}@` : ""}${snapshotBlocker.machine} SSH port ${snapshotBlocker.sshPort}, remote port ${snapshotBlocker.remotePort}`}
              expiresAt={snapshotBlocker.expiresAt}
              retrying={retryingApproval}
              onDismiss={() =>
                setDismissedApprovals((keys) => [
                  ...keys,
                  fleetBlockerKey(snapshotBlocker),
                ])
              }
              onRetry={
                bridge
                  ? () => {
                      setRetryingApproval(true);
                      void bridge
                        .list()
                        .then((rows) => {
                          const machine = rows.find(
                            (row) =>
                              row.label === snapshotBlocker.machine ||
                              row.id === snapshotBlocker.machine,
                          );
                          return machine
                            ? bridge.setConnected(machine.id, true)
                            : undefined;
                        })
                        .catch(() => undefined)
                        .finally(() => setRetryingApproval(false));
                    }
                  : undefined
              }
            />
          );
        }
        const blocked = snapshot.workers.find((worker) =>
          validatedTailscaleApprovalUrl(
            worker.tailscaleApproval?.approvalUrl ??
              worker.error ??
              worker.result?.blockers.join(" "),
          ),
        );
        const url = blocked
          ? validatedTailscaleApprovalUrl(
              blocked.tailscaleApproval?.approvalUrl ??
                blocked.error ??
                blocked.result?.blockers.join(" "),
            )
          : undefined;
        if (!blocked || !url || dismissedApprovals.includes(url)) {
          return null;
        }
        const machineLabel =
          blocked.fleet?.machine ??
          blocked.tailscaleApproval?.machineLabel ??
          blocked.machineLabel ??
          blocked.endpointId ??
          blocked.modelLocation;
        const bridge = (
          window as unknown as {
            desktopSshMachines?: {
              list(): Promise<Array<{ id: string; label: string }>>;
              setConnected(id: string, connected: boolean): Promise<unknown>;
            };
          }
        ).desktopSshMachines;
        return (
          <TailscaleApprovalModal
            machineLabel={machineLabel}
            approvalUrl={url}
            retrying={retryingApproval}
            onDismiss={() =>
              setDismissedApprovals((keys) => [...keys, url])
            }
            onRetry={
              bridge
                ? () => {
                    setRetryingApproval(true);
                    void bridge
                      .list()
                      .then((rows) => {
                        const machine = rows.find(
                          (row) =>
                            row.label === machineLabel ||
                            row.id ===
                              (blocked.tailscaleApproval?.machineId ??
                                blocked.machineId),
                        );
                        return machine
                          ? bridge.setConnected(machine.id, true)
                          : undefined;
                      })
                      .catch(() => undefined)
                      .finally(() => setRetryingApproval(false));
                  }
                : undefined
            }
          />
        );
      })()}
    </div>
  );
}
