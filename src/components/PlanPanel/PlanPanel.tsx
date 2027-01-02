import { PlanDocument, PlanTask, PlanTaskStatus } from "@akho/contracts";
import type { PlanPanelState } from "@akho/contracts/editor";
import { useContext, useState } from "react";
import { IdeMessengerContext } from "../../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { setPlan, setUserNotice } from "../../redux/slices/sessionSlice";
import { setDialogMessage, setShowDialog } from "../../redux/slices/uiSlice";
import {
  approveChangedPlan,
  deleteCurrentPlan,
  isStaleSynthesisTask,
  startPlanImplementation,
} from "../../redux/thunks/startPlanImplementation";
import { needsPlanApproval } from "../../util/clientTools/planCheck";
import {
  isManagedPlanMarkdownPath,
  openPlanMarkdown as openManagedPlanMarkdown,
} from "../../util/planMarkdownFile";
import ConfirmationDialog from "../dialogs/ConfirmationDialog";

/**
 * Compact plan card. On desktop it lives in the bottom panel Plan tab
 * beside Terminal and Logs; the full plan lives in the protected
 * PLAN.md preview in the center. Non-desktop surfaces keep the same
 * card in chat. Editing, clearing, run reports, packets, and thoughts
 * are not clutter here: plan content is edited in PLAN.md, reports
 * live in Diagnostics, and a new session clears the plan.
 */

const STATUS_LABELS: Record<PlanTaskStatus, string> = {
  pending: "Pending",
  in_progress: "Running",
  completed: "Done",
  blocked: "Blocked",
};

const STATUS_TEXT_CLASS: Record<PlanTaskStatus, string> = {
  pending: "text-faint",
  in_progress: "text-accent",
  completed: "text-success",
  blocked: "text-warning",
};

const STATUS_DOT_CLASS: Record<PlanTaskStatus, string> = {
  pending: "border-faint bg-faint",
  in_progress: "border-accent bg-accent",
  completed: "border-success bg-success",
  blocked: "border-warning bg-warning",
};

function checkLabel({ check, checkResult }: PlanTask): string {
  if (checkResult?.review) {
    return checkResult.review.diff
      ? "passed, but its check was changed"
      : "passed, but changes to its check could not be compared";
  }
  if (checkResult?.passed) return "check passed";
  if (checkResult) return `check failed (${checkResult.failedAttempts})`;
  if (check?.exitCode) return `not verified, expects exit ${check.exitCode}`;
  return "not verified";
}

export function taskHasVerifiedEvidence(task: PlanTask): boolean {
  return !!task.researchResult?.findings.some((finding) =>
    finding.evidence.some((evidence) => evidence.verified === true),
  );
}

export function effectiveTaskStatus(task: PlanTask): PlanTaskStatus {
  if (
    task.status === "completed" &&
    task.researchResult &&
    !taskHasVerifiedEvidence(task)
  ) {
    return "blocked";
  }
  return task.status;
}

export function buildActHandoff(plan: PlanDocument) {
  const verified: string[] = [];
  const blocked: string[] = [];
  const truncated: string[] = [];
  for (const task of plan.tasks) {
    const result = task.researchResult;
    for (const finding of result?.findings ?? []) {
      for (const evidence of finding.evidence) {
        if (evidence.verified === true) {
          verified.push(
            `${task.title}: ${evidence.path}${evidence.line ? `:${evidence.line}` : ""} ${evidence.observation}`,
          );
        }
      }
    }
    if (effectiveTaskStatus(task) === "blocked") {
      const reasons = [
        ...(result?.blockers ?? []),
        ...(task.status === "completed" &&
        result &&
        !taskHasVerifiedEvidence(task)
          ? [
              "completed claim has no verified evidence, tools/files/evidence provenance is empty or unverified",
            ]
          : []),
        ...(!result && task.result ? [task.result] : []),
      ];
      blocked.push(
        `${task.title}: ${reasons.join("; ") || "blocked, no evidence retained"}`,
      );
    }
    if (result?.truncated) {
      truncated.push(
        `${task.title}: worker result truncated by shared result budget`,
      );
    }
    for (const section of task.contextBudget?.truncatedSections ?? []) {
      truncated.push(`${task.title}: context section truncated: ${section}`);
    }
  }
  return { verified, blocked, truncated };
}

export function buildPlanPanelState(
  sessionId: string,
  plan: PlanDocument | undefined,
  isStreaming: boolean,
  isStarting = false,
  autonomous = false,
): PlanPanelState {
  if (!plan) {
    return {
      sessionId,
      completed: 0,
      total: 0,
      tasks: [],
      showAction: false,
      running: isStreaming,
    };
  }
  const waitsForApproval = needsPlanApproval(plan, sessionId);
  const canStartImplementation =
    !isStreaming &&
    !isStarting &&
    plan.tasks.length > 0 &&
    !!plan.title.trim() &&
    !!plan.objective.trim() &&
    !!plan.summary.trim() &&
    plan.tasks.every((task) => task.title.trim() && task.description.trim());
  const resumable =
    plan.status === "approved"
      ? plan.tasks.some((task) => task.status !== "completed")
      : (plan.status === "in_progress" || plan.status === "partial") &&
        !isStreaming &&
        plan.tasks.some((task) => task.status !== "completed") &&
        plan.tasks.every(
          (task) =>
            task.status !== "in_progress" || isStaleSynthesisTask(plan, task),
        );
  const showAction =
    !autonomous &&
    (waitsForApproval || plan.status === "draft" || resumable) &&
    !isStreaming &&
    !isStarting;
  return {
    sessionId,
    completed: plan.tasks.filter(
      (task) => effectiveTaskStatus(task) === "completed",
    ).length,
    total: plan.tasks.length,
    tasks: plan.tasks.map((task) => ({
      id: task.id,
      title: task.title,
      status: task.status,
      ...(task.checkResult?.review
        ? {
            checkLabel: checkLabel(task),
            reviewDiff: task.checkResult.review.diff,
            reviewSnapshot: task.checkResult.review.snapshot,
            acceptDisabled: isStreaming,
          }
        : {}),
    })),
    markdownPath: plan.markdownPath,
    canDeletePlan:
      isManagedPlanMarkdownPath(plan.markdownPath, plan.id) && !isStreaming,
    showAction,
    running:
      isStreaming || plan.tasks.some((task) => task.status === "in_progress"),
    actionLabel: waitsForApproval
      ? "Continue"
      : plan.status === "in_progress" ||
          plan.status === "partial" ||
          plan.tasks.some((task) => task.status === "blocked")
        ? "Resume"
        : "Start",
    actionDisabled: waitsForApproval
      ? isStreaming || isStarting
      : !canStartImplementation,
    ...(!isStreaming && !isStarting && !canStartImplementation && showAction
      ? {
          error:
            "Plan needs a title, objective, summary and task details in PLAN.md.",
        }
      : {}),
  };
}

export function acceptPlanReview(
  plan: PlanDocument,
  taskId: string,
  snapshot?: string,
): PlanDocument {
  const tasks = plan.tasks.map((task): PlanTask =>
    task.id === taskId
      ? {
          ...task,
          status: "completed",
          checkResult: { passed: true, failedAttempts: 0 },
        }
      : task,
  );
  return {
    ...plan,
    tasks,
    status: tasks.every((task) => task.status === "completed")
      ? "completed"
      : plan.status,
    checkBaseline: snapshot ?? plan.checkBaseline,
    updatedAt: Date.now(),
  };
}

export function PlanPanel() {
  const dispatch = useAppDispatch();
  const plan = useAppSelector((state) => state.session.plan);
  const sessionId = useAppSelector((state) => state.session.id);
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  const autonomous = useAppSelector(
    (state) => state.ui?.permissionMode === "autonomous",
  );
  const ideMessenger = useContext(IdeMessengerContext);
  const [isStarting, setIsStarting] = useState(false);
  const [openError, setOpenError] = useState<string | undefined>(undefined);

  if (!plan) {
    return null;
  }

  const completedTasks = plan.tasks.filter(
    (task) => effectiveTaskStatus(task) === "completed",
  ).length;
  const handoff = buildActHandoff(plan);
  const waitsForApproval = needsPlanApproval(plan, sessionId);
  const canStartImplementation =
    !isStreaming &&
    !isStarting &&
    plan.tasks.length > 0 &&
    !!plan.title.trim() &&
    !!plan.objective.trim() &&
    !!plan.summary.trim() &&
    plan.tasks.every((task) => task.title.trim() && task.description.trim());
  const resumable =
    plan.status === "approved"
      ? plan.tasks.some((task) => task.status !== "completed")
      : (plan.status === "in_progress" || plan.status === "partial") &&
        !isStreaming &&
        plan.tasks.some((task) => task.status !== "completed") &&
        plan.tasks.every(
          (task) =>
            task.status !== "in_progress" || isStaleSynthesisTask(plan, task),
        );
  const showAction =
    !autonomous &&
    !isStreaming &&
    (waitsForApproval || plan.status === "draft" || resumable);
  const actionLabel = waitsForApproval
    ? "Continue"
    : plan.status === "in_progress" ||
        plan.status === "partial" ||
        plan.tasks.some((task) => task.status === "blocked")
      ? "Resume"
      : "Start";

  const run = async (start: () => Promise<void>) => {
    setIsStarting(true);
    try {
      await start();
    } catch (error) {
      console.error("Failed to start the plan implementation", error);
      dispatch(
        setUserNotice({
          message: "Could not start the implementation.",
          details: error instanceof Error ? error.message : String(error),
        }),
      );
    } finally {
      setIsStarting(false);
    }
  };

  const canDeletePlan =
    isManagedPlanMarkdownPath(plan.markdownPath, plan.id) && !isStreaming;
  const confirmDeletePlan = () => {
    dispatch(
      setDialogMessage(
        <ConfirmationDialog
          title="Delete plan?"
          text={`Permanently delete ${plan.markdownPath}? The plan is cleared from this session. Other plans are not touched. This cannot be undone.`}
          confirmText="Delete plan"
          onConfirm={() => {
            void dispatch(deleteCurrentPlan());
          }}
        />,
      ),
    );
    dispatch(setShowDialog(true));
  };

  const openPlanMarkdown = async () => {
    if (!plan.markdownPath) return;
    setOpenError(undefined);
    try {
      await openManagedPlanMarkdown(ideMessenger, plan.markdownPath);
    } catch (error) {
      setOpenError(error instanceof Error ? error.message : String(error));
    }
  };

  const acceptReview = (taskId: string, snapshot?: string) => {
    dispatch(setPlan(acceptPlanReview(plan, taskId, snapshot)));
  };

  return (
    <section
      className="mx-4 mb-3 rounded-xl border border-solid border-border bg-card p-4"
      aria-label="Plan"
      data-testid="plan-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">
          Plan {completedTasks} of {plan.tasks.length} done
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {plan.markdownPath && (
            <button
              type="button"
              className="cursor-pointer rounded-md border-none bg-indigo-100 px-2 py-1 text-xs font-medium text-indigo-800 [font-family:inherit] hover:bg-indigo-200"
              onClick={() => void openPlanMarkdown()}
            >
              Open PLAN.md
            </button>
          )}
          {isManagedPlanMarkdownPath(plan.markdownPath, plan.id) && (
            <button
              type="button"
              aria-label={`Delete plan ${plan.title}`}
              title={
                canDeletePlan
                  ? "Delete this managed plan"
                  : "Stop the active run before deleting this plan"
              }
              disabled={!canDeletePlan}
              className="cursor-pointer rounded-md border-none bg-transparent px-2 py-1 text-xs font-medium text-error [font-family:inherit] hover:bg-red-100 disabled:cursor-default disabled:opacity-50"
              onClick={confirmDeletePlan}
            >
              Delete plan
            </button>
          )}
        </span>
      </div>
      {openError && (
        <p role="alert" className="m-0 mt-2 text-2xs text-error">
          {openError}
        </p>
      )}
      <div
        className="mt-3 h-1.5 w-full overflow-hidden rounded-[3px] bg-border"
        role="progressbar"
        aria-label="Plan progress"
        aria-valuemax={plan.tasks.length}
        aria-valuenow={completedTasks}
      >
        <div
          className="h-full"
          style={{
            width: `${(100 * completedTasks) / (plan.tasks.length || 1)}%`,
            background: "linear-gradient(90deg, var(--accent), var(--success))",
          }}
        />
      </div>
      <ul className="m-0 mt-1 list-none p-0">
        {plan.tasks.map((task, index) => (
          <li key={task.id} className="py-2">
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className={`h-2.5 w-2.5 flex-none rounded-full border-2 border-solid ${STATUS_DOT_CLASS[effectiveTaskStatus(task)]}`}
              />
              <span className="min-w-0 flex-1 text-xs text-foreground [overflow-wrap:anywhere]">
                {task.title}
              </span>
              <span
                className={`flex-none text-2xs font-semibold ${STATUS_TEXT_CLASS[effectiveTaskStatus(task)]}`}
              >
                {STATUS_LABELS[effectiveTaskStatus(task)]}
              </span>
            </div>
            {task.checkResult?.review && (
              <div className="ml-4 mt-1 flex flex-col items-start gap-1.5">
                <span className="text-2xs text-description">
                  {checkLabel(task)}
                </span>
                {task.checkResult.review.diff && (
                  <details className="w-full text-2xs text-description">
                    <summary className="cursor-pointer">
                      Changes to the check
                    </summary>
                    <pre className="max-h-60 overflow-auto whitespace-pre text-2xs">
                      {task.checkResult.review.diff}
                    </pre>
                  </details>
                )}
                <button
                  type="button"
                  className="h-9 rounded-lg border border-solid border-border bg-raised px-3 text-xs text-foreground"
                  onClick={() =>
                    acceptReview(task.id, task.checkResult?.review?.snapshot)
                  }
                  disabled={isStreaming}
                >
                  Accept and complete task {index + 1}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
      {(handoff.verified.length > 0 ||
        handoff.blocked.length > 0 ||
        handoff.truncated.length > 0) && (
        <details
          className="mt-2 text-2xs text-description"
          data-testid="act-handoff"
        >
          <summary className="cursor-pointer">
            Act handoff: {handoff.verified.length} verified,{" "}
            {handoff.blocked.length} blocked
            {handoff.truncated.length
              ? `, ${handoff.truncated.length} truncated`
              : ""}
          </summary>
          {handoff.verified.map((line) => (
            <div key={line} className="ml-3 mt-1">
              Verified: {line}
            </div>
          ))}
          {handoff.blocked.map((line) => (
            <div key={line} className="ml-3 mt-1 text-warning">
              Blocked: {line}
            </div>
          ))}
          {handoff.truncated.map((line) => (
            <div key={line} className="ml-3 mt-1 text-warning">
              Truncated: {line}
            </div>
          ))}
        </details>
      )}
      {!isStreaming && !isStarting && !canStartImplementation && showAction && (
        <p className="m-0 mt-1 text-2xs text-error">
          Plan needs a title, objective, summary and task details in PLAN.md.
        </p>
      )}
      {showAction && (
        <button
          type="button"
          className="mt-3 h-9 w-full cursor-pointer rounded-lg border-none bg-indigo-700 px-3 text-xs font-semibold text-white hover:enabled:bg-indigo-800 disabled:bg-disabled"
          onClick={() =>
            void run(() =>
              waitsForApproval
                ? dispatch(approveChangedPlan())
                : dispatch(
                    startPlanImplementation({
                      explicitRetry: true,
                      source: "human",
                    }),
                  ).unwrap(),
            )
          }
          disabled={
            waitsForApproval
              ? isStreaming || isStarting
              : !canStartImplementation
          }
          data-testid="start-plan-implementation"
        >
          {actionLabel}
        </button>
      )}
    </section>
  );
}
