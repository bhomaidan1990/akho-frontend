import { useContext, useEffect, useRef, useState } from "react";
import type { DesktopNotice } from "@akho/contracts/protocol/ideWebview";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { useAppDispatch, useAppSelector } from "../redux/hooks";
import { dismissUserNotice, setUserNotice } from "../redux/slices/sessionSlice";
import {
  deleteCurrentPlan,
  startPlanImplementation,
} from "../redux/thunks/startPlanImplementation";
import {
  isManagedPlanMarkdownPath,
  openPlanMarkdown,
} from "../util/planMarkdownFile";
import {
  acknowledgeNotice,
  dismissNoticeForSession,
  isNoticeAcknowledged,
  isNoticeDismissedForSession,
} from "../util/noticeAck";

type Notice = DesktopNotice & { id: string; repeatCount?: number };

const ICONS: Record<Notice["level"], string> = {
  success: "✓",
  warning: "!",
  action: "!",
  error: "×",
  info: "i",
};

const ICON_CLASSES: Record<Notice["level"], string> = {
  success: "bg-green-500/15 text-green-700 dark:text-green-300",
  warning: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  action: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  error: "bg-red-500/15 text-red-700 dark:text-red-300",
  info: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300",
};

function NoticeCard({ notice }: { notice: Notice }) {
  const dispatch = useAppDispatch();
  const singularNotice = useAppSelector((state) => state.session.userNotice);
  const ideMessenger = useContext(IdeMessengerContext);
  const [showDetails, setShowDetails] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const reply = (actionId: string) => {
    acknowledgeNotice(notice.id);
    ideMessenger?.post("host/noticeAction", {
      noticeId: notice.id,
      actionId,
    });
    dispatch(dismissUserNotice(notice.id));
    if (
      singularNotice &&
      !singularNotice.kind &&
      (singularNotice.id === notice.id ||
        singularNotice.message === notice.message)
    ) {
      dispatch(setUserNotice(undefined));
    }
  };

  useEffect(() => {
    const auto =
      notice.autoDismissMs ??
      (!notice.actions?.length &&
      (notice.level === "success" || notice.level === "info")
        ? 6000
        : undefined);
    if (!auto || auto <= 0) return;
    const timer = setTimeout(() => {
      // Informational message-box cards can carry an OK action. A local
      // dismissal alone would leave the main-process promise unresolved.
      if (notice.actions?.length) {
        ideMessenger?.post("host/noticeAction", {
          noticeId: notice.id,
          actionId: "dismiss",
        });
      }
      acknowledgeNotice(notice.id);
      dispatch(dismissUserNotice(notice.id));
    }, auto);
    return () => clearTimeout(timer);
  }, [
    dispatch,
    ideMessenger,
    notice.actions?.length,
    notice.autoDismissMs,
    notice.id,
    notice.level,
  ]);

  const close = () => {
    dismissNoticeForSession(
      notice.dedupeKey ?? `user-notice:${notice.message}`,
    );
    reply("dismiss");
  };

  const onAction = (actionId: string) => {
    if (actionId.startsWith("mcp-retry:")) {
      const id = actionId.slice("mcp-retry:".length);
      void ideMessenger?.request("mcp/reloadServer", { id });
      dispatch(dismissUserNotice(notice.id));
      return;
    }
    reply(actionId);
  };

  const openLogs = (window as { desktopShowLogs?: () => Promise<void> })
    .desktopShowLogs;
  const showLogs = () => {
    if (openLogs) void openLogs();
  };
  const actions = (notice.actions ?? []).filter((action) =>
    action.label.trim(),
  );
  const canExpand = Boolean(
    notice.details || (notice.title && notice.message && !actions.length),
  );
  const hasFooter = canExpand || notice.level === "error" || actions.length > 0;

  return (
    <div
      data-testid="user-notice"
      role={notice.level === "action" ? "alertdialog" : "status"}
      aria-live={notice.level === "action" ? "assertive" : "polite"}
      aria-label={notice.title ?? notice.message}
      className="bg-vsc-input-background/95 pointer-events-auto max-h-[min(40dvh,calc(100dvh-24px))] min-h-0 w-full max-w-full overflow-y-auto rounded-xl border border-solid border-border p-3 text-foreground shadow-lg"
    >
      <div className="sticky top-0 flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold ${ICON_CLASSES[notice.level]}`}
        >
          {ICONS[notice.level]}
        </span>
        <div className="min-w-0 flex-1">
          {notice.title && (
            <p className="m-0 text-[13px] font-semibold leading-tight">
              {notice.title}
              {notice.repeatCount && notice.repeatCount > 1
                ? ` (${notice.repeatCount})`
                : ""}
            </p>
          )}
          {(showDetails || !notice.title || actions.length > 0) && (
            <p className="m-0 mt-0.5 text-xs leading-snug opacity-80 [overflow-wrap:anywhere]">
              {notice.message}
            </p>
          )}
          {notice.meta && (
            <p className="m-0 mt-1.5 truncate text-[11px] opacity-60">
              {notice.meta}
            </p>
          )}
        </div>
        <button
          type="button"
          aria-label="Close notification"
          title="Close"
          className="cursor-pointer border-0 bg-transparent text-base font-bold leading-none text-red-500 hover:text-red-400"
          onMouseDown={(event) => event.preventDefault()}
          onClick={close}
        >
          ×
        </button>
      </div>

      {notice.progress !== undefined && (
        <div
          className="bg-border/60 mt-2.5 h-[3px] overflow-hidden rounded-full"
          role="progressbar"
          aria-label="Connection progress"
        >
          <div
            className="h-full rounded-full bg-green-500 transition-all duration-500"
            style={
              notice.progress === null
                ? {
                    width: "45%",
                    animation:
                      "notice-progress 1.4s ease-in-out infinite alternate",
                  }
                : { width: `${Math.round(notice.progress * 100)}%` }
            }
          />
        </div>
      )}

      {showDetails && notice.details && (
        <code className="mt-2 block max-h-32 overflow-y-auto whitespace-pre-wrap font-mono text-xs opacity-80">
          {notice.details}
        </code>
      )}

      {hasFooter && (
        <div className="sticky bottom-0 mt-2.5 flex shrink-0 flex-wrap items-center justify-end gap-2">
          {canExpand && (
            <button
              type="button"
              aria-label={
                showDetails ? "Collapse notification" : "Expand notification"
              }
              aria-expanded={showDetails}
              className="cursor-pointer border-0 bg-transparent px-1 py-1 text-xs text-foreground hover:underline"
              onClick={() => setShowDetails((value) => !value)}
            >
              {showDetails ? "▾" : "▸"}
            </button>
          )}
          {notice.level === "error" && (
            <>
              <button
                type="button"
                className="cursor-pointer border-0 bg-transparent px-1 py-1 text-xs text-foreground hover:underline"
                onClick={async () => {
                  try {
                    if (!navigator.clipboard?.writeText) {
                      throw new Error("Clipboard unavailable");
                    }
                    await navigator.clipboard.writeText(
                      [notice.title, notice.message, notice.details]
                        .filter(Boolean)
                        .join("\n\n"),
                    );
                    setCopyFailed(false);
                  } catch {
                    setCopyFailed(true);
                  }
                }}
              >
                {copyFailed ? "Copy failed" : "Copy details"}
              </button>
              {openLogs && (
                <button
                  type="button"
                  className="hover:bg-foreground/5 cursor-pointer rounded-md border border-solid border-border bg-transparent px-2 py-1 text-xs"
                  onClick={showLogs}
                >
                  View logs
                </button>
              )}
            </>
          )}
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              className={
                action.style === "primary"
                  ? "cursor-pointer rounded-md border border-solid border-indigo-500/40 bg-indigo-500/15 px-2.5 py-1 text-xs font-medium text-indigo-600 hover:bg-indigo-500/25 dark:text-indigo-300"
                  : action.style === "ghost"
                    ? "cursor-pointer border-0 bg-transparent px-1 py-1 text-xs text-foreground hover:underline"
                    : "hover:bg-foreground/5 cursor-pointer rounded-md border border-solid border-border bg-transparent px-[11px] py-[7px] text-xs"
              }
              onClick={() => onAction(action.id)}
            >
              {action.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Gentle notifications in reserved layout below the composer, never overlay.
export default function UserNotice() {
  const allNotices = useAppSelector((state) => state.session.userNotices);
  const notices = allNotices?.filter(
    (notice) =>
      !isNoticeAcknowledged(notice.id) &&
      !isNoticeDismissedForSession(
        notice.dedupeKey ?? `user-notice:${notice.message}`,
      ),
  );
  if (!notices?.length) return <SingularUserNotice />;
  const rank = (level: Notice["level"]) =>
    level === "action"
      ? 0
      : level === "error"
        ? 1
        : level === "warning"
          ? 2
          : 3;
  const visible = [...notices]
    .sort((a, b) => rank(a.level) - rank(b.level))
    .slice(0, 3);
  return (
    <>
      <SingularUserNotice />
      <div
        data-testid="notification-center"
        role="region"
        aria-label="Notifications"
        className="mx-auto flex max-h-[40vh] w-[min(380px,calc(100vw-24px))] flex-col items-stretch gap-2 overflow-y-auto px-3 py-2"
      >
        <style>
          {`@keyframes notice-progress { from { margin-left: 0; } to { margin-left: 55%; } }`}
        </style>
        {notices.length > visible.length && (
          <div
            role="status"
            className="pointer-events-auto rounded-full bg-black/60 px-2 py-0.5 text-center text-[11px] text-white"
          >
            +{notices.length - visible.length} queued
          </div>
        )}
        {visible.map((notice) => (
          <NoticeCard key={notice.id} notice={notice} />
        ))}
      </div>
    </>
  );
}

/**
 * Calm, visible notice for recoverable failures. Not a red alarm, and
 * never silent: plain message first, raw details collapsed, Logs entry
 * named so the user can open the full log from the left rail.
 */
function SingularUserNotice() {
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const notice = useAppSelector((state) => state.session.userNotice);
  const stackedNotices = useAppSelector((state) => state.session.userNotices);
  const plan = useAppSelector((state) => state.session.plan);
  const workspaceDirectory = useAppSelector(
    (state) => state.session.workspaceDirectory,
  );
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  const autonomous = useAppSelector(
    (state) => state.ui?.permissionMode === "autonomous",
  );
  const planPath =
    plan?.markdownPath ??
    (plan && workspaceDirectory
      ? `${workspaceDirectory.replace(/\/+$/, "")}/.continue/plans/${plan.id}/PLAN.md`
      : undefined);
  const [hovered, setHovered] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [openError, setOpenError] = useState<string | undefined>(undefined);
  const dismissTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const isPlanSuccess = notice?.kind === "plan-success";
  const autoDismiss =
    (isPlanSuccess || notice?.level === "info") &&
    !confirmingDelete &&
    !openError;
  const dismiss = () => {
    acknowledgeNotice(notice?.id);
    if (notice && !notice.kind) {
      dismissNoticeForSession(`user-notice:${notice.message}`);
    }
    dispatch(setUserNotice(undefined));
  };
  useEffect(() => {
    if (
      (notice?.id && isNoticeAcknowledged(notice.id)) ||
      (notice &&
        !notice.kind &&
        isNoticeDismissedForSession(`user-notice:${notice.message}`))
    ) {
      dispatch(setUserNotice(undefined));
      return;
    }
    if (!autoDismiss || hovered) return;
    dismissTimer.current = setTimeout(() => {
      acknowledgeNotice(notice?.id);
      dispatch(setUserNotice(undefined));
    }, 6000);
    return () => clearTimeout(dismissTimer.current);
  }, [autoDismiss, hovered, dispatch, notice]);
  if (!notice) {
    return null;
  }
  if (
    !notice.kind &&
    isNoticeDismissedForSession(`user-notice:${notice.message}`)
  ) {
    return null;
  }
  if (
    !notice.kind &&
    stackedNotices?.some(
      (stacked) =>
        (notice.id && stacked.id === notice.id) ||
        stacked.dedupeKey === `user-notice:${notice.message}` ||
        stacked.message === notice.message,
    )
  ) {
    return null;
  }
  if (notice.kind === "plan-success" || notice.kind === "plan-failure") {
    const success = notice.kind === "plan-success";
    const total = notice.progressTotal ?? 0;
    const done = notice.progressDone ?? 0;
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    return (
      <div
        data-testid="plan-notice-card"
        role="status"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className={`relative m-2 flex max-h-[min(40dvh,calc(100dvh-24px))] min-h-0 flex-col gap-1.5 overflow-hidden rounded-xl border border-solid p-3.5 ${
          success
            ? "border-green-500/40 bg-green-500/10"
            : "border-warning/50 bg-warning/10"
        }`}
      >
        <button
          type="button"
          aria-label="Close notification"
          title="Close"
          className="absolute right-2 top-2 cursor-pointer border-0 bg-transparent text-sm font-bold text-red-500 hover:text-red-400"
          onMouseDown={(event) => event.preventDefault()}
          onClick={dismiss}
        >
          {"\u00d7"}
        </button>
        <div className="flex shrink-0 items-center gap-2 pr-5">
          <span
            aria-hidden
            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${
              success ? "bg-green-500" : "bg-warning"
            }`}
          >
            {success ? "\u2713" : "!"}
          </span>
          <p className="m-0 text-sm font-semibold">{notice.title}</p>
        </div>
        <div
          data-testid="plan-notice-body"
          className="min-h-0 flex-1 overflow-y-auto"
        >
          <p className="m-0 text-xs opacity-80 [overflow-wrap:anywhere]">
            {notice.message}
          </p>
          {showDetails && notice.details && (
            <p className="m-0 mt-1 text-xs opacity-70 [overflow-wrap:anywhere]">
              {notice.details}
            </p>
          )}
        </div>
        <div className="h-[3px] w-full shrink-0 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
          <div
            data-testid="plan-notice-progress"
            className="h-full rounded-full bg-gradient-to-r from-indigo-400 to-green-500"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div
          data-testid="plan-notice-actions"
          className="relative z-10 flex shrink-0 flex-row flex-wrap items-center gap-2"
        >
          {notice.details && (
            <button
              type="button"
              aria-label={
                showDetails ? "Collapse notification" : "Expand notification"
              }
              aria-expanded={showDetails}
              title={showDetails ? "Collapse" : "Expand"}
              className="cursor-pointer border-0 bg-transparent px-1 py-1 text-xs text-foreground hover:underline"
              onClick={() => setShowDetails((value) => !value)}
            >
              {showDetails ? "\u25be" : "\u25b8"}
            </button>
          )}
          {planPath && (
            <button
              type="button"
              className="h-9 cursor-pointer rounded-md border-0 bg-indigo-100 px-3 text-xs font-medium text-indigo-800 shadow-none hover:bg-indigo-200 focus:outline-none focus:ring-2 focus:ring-indigo-700"
              onClick={async () => {
                setOpenError(undefined);
                try {
                  await openPlanMarkdown(ideMessenger, planPath);
                } catch (error) {
                  setOpenError(
                    error instanceof Error ? error.message : String(error),
                  );
                }
              }}
            >
              Open PLAN.md
            </button>
          )}
          {!success && !autonomous && (
            <button
              type="button"
              disabled={resuming}
              className="h-9 min-w-24 cursor-pointer rounded-md border border-solid border-indigo-700 bg-indigo-700 px-3 text-xs font-medium text-white shadow-none hover:bg-indigo-800 focus:outline-none focus:ring-2 focus:ring-indigo-300 disabled:cursor-default disabled:opacity-60"
              onClick={async () => {
                if (resuming) return;
                setResuming(true);
                try {
                  await dispatch(
                    startPlanImplementation({
                      explicitRetry: true,
                      source: "human",
                    }),
                  ).unwrap();
                } catch {
                  // The thunk replaces this notice with the failure cause.
                } finally {
                  setResuming(false);
                }
              }}
            >
              {resuming ? "Resuming" : "Resume"}
            </button>
          )}
          {plan && isManagedPlanMarkdownPath(planPath, plan.id) && (
            <button
              type="button"
              aria-label={`Delete plan ${plan.title}`}
              title={
                isStreaming || resuming
                  ? "Stop the active run before deleting this plan"
                  : "Delete this managed plan"
              }
              disabled={isStreaming || resuming || deleting}
              className="h-9 cursor-pointer rounded-md border-0 bg-red-100 px-3 text-xs font-medium text-red-800 shadow-none hover:bg-red-200 focus:outline-none focus:ring-2 focus:ring-red-700 disabled:cursor-default disabled:opacity-60"
              onClick={() => setConfirmingDelete(true)}
            >
              Delete plan
            </button>
          )}
          {(window as { desktopShowLogs?: () => Promise<void> })
            .desktopShowLogs && (
            <button
              type="button"
              className="cursor-pointer border-0 bg-transparent p-0 text-xs shadow-none hover:underline focus:outline-none focus:ring-1 focus:ring-indigo-400"
              onClick={() => {
                const showLogs = (
                  window as { desktopShowLogs?: () => Promise<void> }
                ).desktopShowLogs;
                if (showLogs) void showLogs();
              }}
            >
              View logs
            </button>
          )}
        </div>
        {openError && (
          <p
            role="alert"
            className="m-0 text-xs text-error [overflow-wrap:anywhere]"
          >
            {openError}
          </p>
        )}
        {confirmingDelete && plan && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <span className="text-xs">Delete this plan permanently?</span>
            <button
              type="button"
              aria-label="Confirm delete plan"
              disabled={deleting || isStreaming || resuming}
              className="h-9 cursor-pointer rounded-md border border-solid border-red-700 bg-red-700 px-3 text-xs font-medium text-white shadow-none hover:bg-red-800 focus:outline-none focus:ring-2 focus:ring-red-300 disabled:cursor-default disabled:opacity-60"
              onClick={async () => {
                if (deleting) return;
                setDeleting(true);
                try {
                  await dispatch(deleteCurrentPlan());
                } finally {
                  setDeleting(false);
                  setConfirmingDelete(false);
                }
              }}
            >
              {deleting ? "Deleting" : "Confirm delete"}
            </button>
            <button
              type="button"
              aria-label="Cancel delete plan"
              disabled={deleting}
              className="h-9 cursor-pointer rounded-md border border-solid border-border bg-transparent px-3 text-xs shadow-none hover:underline focus:outline-none focus:ring-2 focus:ring-indigo-400 disabled:cursor-default disabled:opacity-60"
              onClick={() => setConfirmingDelete(false)}
            >
              Cancel
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <div
      data-testid="notification-center"
      role="region"
      aria-label="Notifications"
      className="mx-auto max-h-[40vh] w-[min(380px,calc(100vw-24px))] overflow-y-auto px-3 py-2"
    >
      <div
        data-testid="user-notice"
        role="status"
        aria-live="polite"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        className="bg-vsc-input-background/95 pointer-events-auto relative max-h-[min(40dvh,calc(100dvh-24px))] min-h-0 overflow-y-auto rounded-xl border border-solid border-border p-3 pr-8 text-foreground shadow-lg"
      >
        <button
          type="button"
          aria-label="Close notification"
          title="Close"
          className="absolute right-2 top-2 cursor-pointer border-0 bg-transparent text-sm font-bold text-red-500 hover:text-red-400"
          onMouseDown={(event) => event.preventDefault()}
          onClick={dismiss}
        >
          {"\u00d7"}
        </button>
        {notice.title && (
          <p className="m-0 text-[13px] font-semibold leading-tight">
            {notice.title}
          </p>
        )}
        <p className="m-0 mt-0.5 text-xs leading-snug opacity-80 [overflow-wrap:anywhere]">
          {notice.message}
        </p>
        {notice.details && (
          <>
            <button
              type="button"
              aria-label={
                showDetails ? "Collapse notification" : "Expand notification"
              }
              aria-expanded={showDetails}
              title={showDetails ? "Collapse" : "Expand"}
              className="cursor-pointer border-0 bg-transparent px-1 py-1 text-xs text-foreground hover:underline"
              onClick={() => setShowDetails((value) => !value)}
            >
              {showDetails ? "\u25be" : "\u25b8"}
            </button>
            {showDetails && (
              <p className="m-0 mt-1 text-xs opacity-70 [overflow-wrap:anywhere]">
                {notice.details}
              </p>
            )}
          </>
        )}
      </div>
    </div>
  );
}
