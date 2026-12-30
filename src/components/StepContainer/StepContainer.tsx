import { ChatHistoryItem, ResponseMetrics } from "@akho/contracts";
import {
  renderChatMessage,
  sanitizeAssistantText,
} from "@akho/contracts/util/messageContent";
import { useEffect, useState } from "react";
import { useDispatch } from "react-redux";
import { useAppSelector } from "../../redux/hooks";
import { selectUIConfig } from "../../redux/slices/configSlice";
import { deleteMessage } from "../../redux/slices/sessionSlice";
import { isDesktopShell } from "../../util";
import ThinkingBlockPeek from "../mainInput/belowMainInput/ThinkingBlockPeek";
import { UsedMemories } from "../memory/UsedMemories";
import StyledMarkdownPreview from "../StyledMarkdownPreview";
import ConversationSummary from "./ConversationSummary";
import ResponseActions from "./ResponseActions";
import ThinkingIndicator from "./ThinkingIndicator";

export function describeResponseMetrics(metrics: ResponseMetrics) {
  const parts: string[] = [];
  if (metrics.throughputTokensPerSecond !== undefined) {
    parts.push(
      `${metrics.throughputTokensPerSecond.toFixed(1)} tok/s (${metrics.throughputBasis ?? "total"})`,
    );
  }
  if (metrics.inputTokens !== undefined && metrics.outputTokens !== undefined) {
    parts.push(`${metrics.inputTokens} in / ${metrics.outputTokens} out`);
  }
  if (metrics.durationMs > 0) {
    parts.push(`${(metrics.durationMs / 1000).toFixed(1)}s`);
  }
  return parts.join(" · ");
}

interface StepContainerProps {
  item: ChatHistoryItem;
  index: number;
  isLast: boolean;
  latestSummaryIndex?: number;
}

export default function StepContainer(props: StepContainerProps) {
  const dispatch = useDispatch();
  const [isTruncated, setIsTruncated] = useState(false);
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  const uiConfig = useAppSelector(selectUIConfig);

  // Calculate dimming and indicator state based on latest summary index
  const latestSummaryIndex = props.latestSummaryIndex ?? -1;
  const isBeforeLatestSummary =
    latestSummaryIndex !== -1 && props.index <= latestSummaryIndex;
  const isLatestSummary =
    latestSummaryIndex !== -1 && props.index === latestSummaryIndex;

  const roleAfterThis = useAppSelector(
    (state) => state.session.history[props.index + 1]?.message.role,
  );
  const showResponseActions =
    (props.isLast || roleAfterThis === "user") &&
    !(props.isLast && (isStreaming || props.item.toolCallStates));
  const responseMetrics =
    (props.item.message.role === "assistant"
      ? props.item.message.metrics
      : undefined) ?? props.item.promptLogs?.at(-1)?.metrics;
  const responseMetricsText = responseMetrics
    ? describeResponseMetrics(responseMetrics)
    : "";

  useEffect(() => {
    if (!isStreaming) {
      const content = renderChatMessage(props.item.message).trim();
      const endingPunctuation = [".", "?", "!", "```", ":"];

      // If not ending in punctuation or emoji, we assume the response got truncated
      if (
        content.trim() !== "" &&
        !(
          endingPunctuation.some((p) => content.endsWith(p)) ||
          /\p{Emoji}/u.test(content.slice(-2))
        )
      ) {
        setIsTruncated(true);
      } else {
        setIsTruncated(false);
      }
    }
  }, [props.item.message.content, isStreaming]);

  function onDelete() {
    dispatch(deleteMessage(props.index));
  }

  function onContinueGeneration() {
    window.postMessage(
      {
        messageType: "userInput",
        data: {
          input: "Continue your response exactly where you left off:",
        },
      },
      "*",
    );
  }

  return (
    <div>
      <div
        className={`bg-background p-1 px-1.5 ${isBeforeLatestSummary ? "opacity-35" : ""}`}
      >
        {uiConfig?.displayRawMarkdown ? (
          <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words p-4 text-2xs">
            {renderChatMessage(props.item.message)}
          </pre>
        ) : (
          <>
            {props.item.reasoning?.text?.trim() && (
              <div className="-ml-[7px] -mr-1.5">
                <ThinkingBlockPeek
                  content={sanitizeAssistantText(props.item.reasoning.text)}
                  index={props.index}
                  prevItem={props.index > 0 ? props.item : null}
                  inProgress={!props.item.reasoning?.endAt}
                />
              </div>
            )}

            <StyledMarkdownPreview
              isRenderingInStepContainer
              useParentBackgroundColor={isDesktopShell()}
              source={renderChatMessage(props.item.message)}
              itemIndex={props.index}
            />
          </>
        )}
        {responseMetrics && responseMetricsText && (
          <div
            className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-description"
            data-testid="response-metrics"
          >
            {responseMetrics.throughputTokensPerSecond !== undefined && (
              <span
                data-testid="throughput-chip"
                title={`Final response throughput, ${responseMetrics.throughputBasis ?? "total"} basis${
                  responseMetrics.outputTokens !== undefined
                    ? `, ${responseMetrics.outputTokens} output tokens`
                    : ""
                }, ${(responseMetrics.durationMs / 1000).toFixed(1)}s total`}
                className="inline-flex h-6 items-center rounded-md border border-solid border-primary/50 bg-success-tint px-2 text-[11px] font-semibold tabular-nums text-foreground"
              >
                {responseMetrics.throughputTokensPerSecond.toFixed(1)} tok/s (
                {responseMetrics.throughputBasis ?? "total"})
              </span>
            )}
            <span>
              {[
                responseMetrics.inputTokens !== undefined &&
                responseMetrics.outputTokens !== undefined
                  ? `${responseMetrics.inputTokens} in / ${responseMetrics.outputTokens} out`
                  : undefined,
                responseMetrics.durationMs > 0
                  ? `${(responseMetrics.durationMs / 1000).toFixed(1)}s`
                  : undefined,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        )}
        {props.isLast && <ThinkingIndicator historyItem={props.item} />}
      </div>

      {showResponseActions && <UsedMemories index={props.index} />}
      {showResponseActions && (
        <div
          className={`mt-2 h-7 transition-opacity duration-300 ease-in-out ${isBeforeLatestSummary || isStreaming ? "opacity-35" : ""} ${isStreaming && "pointer-events-none cursor-not-allowed"}`}
        >
          <ResponseActions
            isTruncated={isTruncated}
            onDelete={onDelete}
            onContinueGeneration={onContinueGeneration}
            index={props.index}
            item={props.item}
            isLast={props.isLast}
          />
        </div>
      )}

      {/* Show compaction indicator for the latest summary */}
      {isLatestSummary && (
        <div className="mx-1.5 my-5">
          <div className="flex items-center">
            <div className="flex-1 border-t border-solid border-border"></div>
            <span className="mx-3 text-xs text-description">
              Previous Conversation Compacted
            </span>
            <div className="flex-1 border-t border-solid border-border"></div>
          </div>
        </div>
      )}

      {/* ConversationSummary is outside the dimmed container so it's always at full opacity */}
      <ConversationSummary item={props.item} index={props.index} />
    </div>
  );
}
