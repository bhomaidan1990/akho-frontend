import { ChatHistoryItem, ToolCallState } from "@akho/contracts";
import {
  ClockIcon,
  HandRaisedIcon,
  PauseCircleIcon,
  SparklesIcon,
} from "@heroicons/react/24/outline";
import { StopIcon } from "@heroicons/react/24/solid";
import { useEffect, useState } from "react";
import { useAppSelector } from "../redux/hooks";
import { requestStop } from "../util/followUpQueue";
import { buildRunActivity, intentSentence } from "../util/runActivity";

const activeStatuses: ToolCallState["status"][] = [
  "generating",
  "generated",
  "calling",
];

export function describeActivity(
  history: ChatHistoryItem[],
  toolTitles: Map<string, string>,
) {
  const turnStart = history.findLastIndex(
    (item) => item.message.role === "user",
  );
  const turn = history.slice(turnStart + 1);
  const toolCalls = turn.flatMap((item) => item.toolCallStates ?? []);
  const finished = toolCalls.filter((call) => call.status === "done").length;
  const total = toolCalls.length;
  const active = toolCalls.findLast((call) =>
    activeStatuses.includes(call.status),
  );
  const last = turn[turn.length - 1];

  if (active) {
    const name = active.toolCall.function?.name ?? "tool";
    const title = toolTitles.get(name) ?? name.replaceAll("_", " ");
    if (active.status === "generated") {
      return {
        label: `Waiting for your approval: ${title}`,
        finished,
        total,
        needsUser: true,
      };
    }
    const arg =
      typeof active.parsedArgs?.command === "string"
        ? active.parsedArgs.command
        : typeof active.parsedArgs?.query === "string"
          ? active.parsedArgs.query
          : typeof active.parsedArgs?.filepath === "string"
            ? active.parsedArgs.filepath
            : "";
    const what = arg || title.toLowerCase();
    return {
      label:
        active.status === "calling" ? `running ${what}` : `preparing ${what}`,
      finished,
      total,
      needsUser: false,
    };
  }
  if (!last || last.isGatheringContext) {
    return { label: "Gathering context", finished, total, needsUser: false };
  }
  if (last.message.role === "thinking") {
    return { label: "Thinking", finished, total, needsUser: false };
  }
  return { label: "Writing", finished, total, needsUser: false };
}

function formatElapsed(ms: number) {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function AgentActivityBar({
  waitingForModel,
  onCancelWaiting,
}: {
  waitingForModel: boolean;
  onCancelWaiting?: () => void;
}) {
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  const queuedFor = useAppSelector((state) => state.session.queuedFor);
  const history = useAppSelector((state) => state.session.history);
  const tools = useAppSelector((state) => state.config.config.tools);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [pausedTotal, setPausedTotal] = useState(0);
  const [pausedSince, setPausedSince] = useState<number | null>(null);

  const hasActiveTool = history.some((item) =>
    item.toolCallStates?.some((call) => activeStatuses.includes(call.status)),
  );
  const active = isStreaming || hasActiveTool;
  const toolTitles = new Map(
    tools.map((tool) => [
      tool.function.name,
      tool.displayTitle ?? tool.function.name,
    ]),
  );
  const activity = describeActivity(history, toolTitles);
  const needsUser = active && activity.needsUser;

  useEffect(() => {
    setStartedAt((prev) => (active ? (prev ?? Date.now()) : null));
    if (!active) {
      setPausedTotal(0);
      setPausedSince(null);
    }
  }, [active]);

  useEffect(() => {
    if (needsUser && pausedSince === null) {
      const pausedAt = Date.now();
      setPausedSince(pausedAt);
      setNow(pausedAt);
    } else if (!needsUser && pausedSince !== null) {
      const resumedAt = Date.now();
      setPausedTotal((total) => total + resumedAt - pausedSince);
      setPausedSince(null);
      setNow(resumedAt);
    }
  }, [needsUser, pausedSince]);

  useEffect(() => {
    if (!startedAt || needsUser) {
      return;
    }
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt, needsUser]);

  if (waitingForModel) {
    return (
      <div className="agent-activity-bar" data-testid="agent-activity-bar">
        <span className="agent-activity-pulse" />
        <span className="agent-activity-label">
          Waiting for a model, your message will be sent when one is ready
        </span>
        <button type="button" onClick={onCancelWaiting}>
          Cancel
        </button>
      </div>
    );
  }

  if (!active || !startedAt) {
    // Reserve the status row while idle so the composer below never shifts
    // when a run starts and Stop appears here.
    return (
      <div
        className="agent-activity-bar agent-activity-reserved"
        aria-hidden="true"
      />
    );
  }

  const intent = queuedFor
    ? undefined
    : intentSentence(buildRunActivity(history, isStreaming));
  const { finished, total } = activity;
  const label = queuedFor ? `Waiting for the ${queuedFor}` : activity.label;
  const step = Math.min(finished + 1, total);
  const progress = total > 0 ? Math.round((finished / total) * 100) : 0;
  const elapsedMs = Math.max(
    0,
    now - startedAt - pausedTotal - (pausedSince ? now - pausedSince : 0),
  );

  return (
    <div
      className={
        needsUser ? "agent-activity-bar needs-user" : "agent-activity-bar"
      }
      data-testid="agent-activity-bar"
    >
      {needsUser ? (
        <HandRaisedIcon
          className="h-4 w-4 shrink-0 text-amber-500"
          aria-hidden="true"
        />
      ) : (
        <SparklesIcon
          className="h-4 w-4 shrink-0 animate-pulse text-violet-500"
          aria-hidden="true"
        />
      )}
      <span
        className="agent-activity-track"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={finished}
        aria-label={label}
      >
        <span
          className="agent-activity-fill"
          style={{ width: `${progress}%` }}
        />
      </span>
      <span className="agent-activity-label">
        {total > 0 ? `Step ${step} of ${total} · ${label}` : label}
      </span>
      {intent && (
        <span
          data-testid="activity-intent"
          className="min-w-0 truncate text-xs text-description"
          title={intent}
        >
          {intent}
        </span>
      )}
      <span
        className={`agent-activity-meta inline-flex items-center gap-1 tabular-nums ${
          needsUser ? "font-semibold text-[#e8b34b]" : ""
        }`}
        data-testid="prompt-timer"
        data-paused={needsUser}
        title={
          needsUser
            ? "Paused, waiting for your approval. Approval time is excluded."
            : "Prompt elapsed time, excluding approval waits"
        }
        aria-label={
          needsUser
            ? `Paused at ${formatElapsed(elapsedMs)}, waiting for your approval`
            : `Prompt elapsed ${formatElapsed(elapsedMs)}`
        }
      >
        {needsUser ? (
          <PauseCircleIcon aria-hidden="true" className="h-4 w-4" />
        ) : (
          <ClockIcon aria-hidden="true" className="h-4 w-4" />
        )}
        {formatElapsed(elapsedMs)}
      </span>
      <button
        type="button"
        aria-label="Stop"
        data-testid="stop-input-button"
        onClick={() => requestStop()}
        className="agent-activity-stop"
      >
        <StopIcon className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="leading-none">Stop</span>
      </button>
    </div>
  );
}
