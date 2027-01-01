import { FolderOpenIcon } from "@heroicons/react/24/outline";
import { ArrowUpIcon, RectangleStackIcon } from "@heroicons/react/24/solid";
import { InputModifiers } from "@akho/contracts";
import { memo } from "react";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { selectToolCallsByStatus } from "../../redux/selectors/selectToolCalls";
import { selectSelectedChatModel } from "../../redux/slices/configSlice";
import { exitEdit } from "../../redux/thunks/edit";
import { hasComposerDraft } from "../../redux/thunks/session";
import { isDesktopShell } from "../../util";
import { ToolTip } from "../gui/Tooltip";
import ModelSelect from "../modelSelection/ModelSelect";
import { ModeSelect } from "../ModeSelect";
import { Button } from "../ui";
import { useFontSize } from "../ui/font";
import { WebReaderCredits } from "../WebReaderCredits";
import ContextStatus, { McpStatus } from "./ContextStatus";
import { ImageAttachControl, VisionSupportNotice } from "./ImageAttachControl";
import {
  imageDescriptionModel,
  canAttachImages,
  visionNotice,
} from "./visionSupport";
import HoverItem from "./InputToolbar/HoverItem";
import { inputToolbarPropsEqual } from "./inputToolbarPropsEqual";

export interface ToolbarOptions {
  hideImageUpload?: boolean;
  enterText?: string;
  hideSelectModel?: boolean;
}

interface InputToolbarProps {
  onEnter?: (modifiers: InputModifiers) => void;
  onClick?: () => void;
  onImageFilesSelected?: (files: File[]) => void;
  hidden?: boolean;
  activeKey: string | null;
  toolbarOptions?: ToolbarOptions;
  disabled?: boolean;
  isMainInput?: boolean;
  queuedCount?: number;
}

export function isAutonomousActive(input: {
  permissionMode: string;
  autonomousOptInSessionId: string | null;
  sessionId: string;
}): boolean {
  return (
    input.permissionMode === "autonomous" &&
    input.autonomousOptInSessionId !== null &&
    input.autonomousOptInSessionId === input.sessionId
  );
}

function InputToolbar(props: InputToolbarProps) {
  const dispatch = useAppDispatch();
  const defaultModel = useAppSelector(selectSelectedChatModel);
  const isInEdit = useAppSelector((store) => store.session.isInEdit);
  const isStreaming = useAppSelector((store) => store.session.isStreaming);
  const hasCallingTools = useAppSelector(
    (store) => selectToolCallsByStatus(store, "calling").length > 0,
  );
  const isRunning = isStreaming || hasCallingTools;
  const desktopMainInput = isDesktopShell() && props.isMainInput && !isInEdit;
  const codeToEdit = useAppSelector((store) => store.editModeState.codeToEdit);
  const hasDraft = useAppSelector((store) =>
    hasComposerDraft(store.session.composerDraft),
  );
  const isEnterDisabled =
    props.disabled || (isInEdit && codeToEdit.length === 0);
  // One submit control for the main composer, always in the same slot:
  // Send when idle, Queue while running. Stop lives above the composer in
  // the activity strip, so it never replaces or crowds this button.
  // props.disabled is set while streaming, which must not block queueing,
  // so the main submit is disabled only by an empty draft.
  const showUnifiedSubmit = props.isMainInput && !isInEdit;
  const submitDisabled = !hasDraft;
  const queuedCount = props.queuedCount ?? 0;
  const autonomousActive = useAppSelector((state) =>
    isAutonomousActive({
      permissionMode: state.ui.permissionMode,
      autonomousOptInSessionId: state.ui.autonomousOptInSessionId,
      sessionId: state.session.id,
    }),
  );

  const chatModels = useAppSelector(
    (state) => state.config.config.modelsByRole.chat,
  );
  const imageDescriptionTitle = useAppSelector(
    (state) => state.config.config.experimental?.modelRoles?.imageDescription,
  );
  const supportsImages = canAttachImages(
    defaultModel,
    imageDescriptionModel(chatModels, imageDescriptionTitle),
  );
  const notice = visionNotice(
    defaultModel,
    imageDescriptionModel(chatModels, imageDescriptionTitle),
  );

  const smallFont = useFontSize(-2);
  const tinyFont = useFontSize(-3);

  return (
    <>
      <div
        onClick={props.onClick}
        className={`find-widget-skip flex min-w-0 max-w-full select-none flex-row flex-nowrap items-center justify-between gap-1 bg-vsc-input-background pt-1 ${props.hidden ? "pointer-events-none h-0 cursor-default opacity-0" : "pointer-events-auto mt-2 cursor-text opacity-100"}`}
        style={{
          fontSize: smallFont,
        }}
      >
        <div className="flex min-w-0 flex-1 flex-row flex-nowrap items-center gap-1">
          {!isInEdit && (
            <ToolTip place="top" content="Select Mode">
              <HoverItem className="!p-0">
                <ModeSelect />
              </HoverItem>
            </ToolTip>
          )}
          {!props.toolbarOptions?.hideSelectModel && <ModelSelect />}
          {props.isMainInput && autonomousActive && (
            <span
              data-testid="autonomous-badge"
              title="Autonomous is active for this session: allowed tools run without approval prompts"
              className="inline-flex h-6 shrink-0 items-center rounded-md border border-solid border-primary/60 bg-success-tint px-2 text-[11px] font-semibold text-foreground"
            >
              <span className="hidden min-[430px]:inline">Autonomous ON</span>
              <span className="min-[430px]:hidden">Auto ON</span>
            </span>
          )}
          <div className="-mb-1 hidden shrink-0 items-center text-description transition-colors duration-200 min-[430px]:flex">
            {!props.toolbarOptions?.hideImageUpload && (
              <ImageAttachControl
                supportsImages={supportsImages}
                notice={notice}
                onImageFilesSelected={props.onImageFilesSelected}
              />
            )}
          </div>
        </div>

        <div
          className="ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap text-description"
          style={{
            fontSize: tinyFont,
          }}
        >
          {!isInEdit && !desktopMainInput && <ContextStatus />}
          {isInEdit && (
            <HoverItem
              className="hidden hover:underline sm:flex"
              onClick={async () => {
                void dispatch(exitEdit({}));
              }}
            >
              <span>
                <i>Esc</i> to exit Edit
              </span>
            </HoverItem>
          )}
          {showUnifiedSubmit ? (
            <ToolTip
              place="top"
              content={isRunning ? "Queue follow-up (Enter)" : "Send (Enter)"}
            >
              <button
                type="button"
                aria-label={isRunning ? "Queue follow-up" : "Send"}
                data-testid="submit-input-button"
                data-mode={isRunning ? "queue" : "send"}
                disabled={submitDisabled}
                onClick={() => props.onEnter?.({})}
                className={`flex h-9 items-center justify-center gap-2 rounded-lg border border-solid px-3 text-xs font-semibold leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${isRunning ? "w-[104px]" : "w-[88px]"} ${
                  submitDisabled
                    ? "cursor-not-allowed border-transparent bg-disabled text-text-soft"
                    : "cursor-pointer border-transparent bg-primary text-white hover:bg-primary-hover"
                }`}
              >
                {isRunning ? (
                  <RectangleStackIcon
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                ) : (
                  <ArrowUpIcon
                    className="h-3.5 w-3.5 shrink-0"
                    aria-hidden="true"
                  />
                )}
                <span className="leading-none">
                  {isRunning ? "Queue" : "Send"}
                </span>
                {isRunning && queuedCount > 0 && (
                  <span
                    data-testid="queue-count-badge"
                    aria-label={`${queuedCount} queued`}
                    className="box-border flex h-6 min-w-6 shrink-0 items-center justify-center rounded-md bg-white p-0 text-[11px] font-bold leading-none text-primary-hover"
                    style={{ lineHeight: 1 }}
                  >
                    <span
                      className="leading-none"
                      style={{ transform: "translateY(1px)" }}
                    >
                      {queuedCount}
                    </span>
                  </span>
                )}
              </button>
            </ToolTip>
          ) : (
            <ToolTip place="top" content="Send (⏎)">
              <Button
                type="button"
                variant={props.isMainInput ? "primary" : "secondary"}
                size="sm"
                data-testid="submit-input-button"
                onClick={async (e) => {
                  if (props.onEnter) {
                    props.onEnter({});
                  }
                }}
                disabled={isEnterDisabled}
              >
                <span className="hidden md:inline">
                  ⏎ {props.toolbarOptions?.enterText ?? "Enter"}
                </span>
                <span className="md:hidden">⏎</span>
              </Button>
            </ToolTip>
          )}
        </div>
      </div>
      {props.isMainInput && !desktopMainInput && !props.hidden && notice && (
        <VisionSupportNotice notice={notice} disabled={!supportsImages} />
      )}
    </>
  );
}

export function ComposerStatusRow() {
  const model = useAppSelector(selectSelectedChatModel);
  const chatModels = useAppSelector(
    (state) => state.config.config.modelsByRole.chat,
  );
  const imageDescriptionTitle = useAppSelector(
    (state) => state.config.config.experimental?.modelRoles?.imageDescription,
  );
  const describer = imageDescriptionModel(
    chatModels,
    imageDescriptionTitle,
  );
  const supportsImages = canAttachImages(model, describer);
  const notice = visionNotice(model, describer);
  const workspaceName =
    (window as { workspacePaths?: string[] }).workspacePaths?.[0]
      ?.replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() ?? "";

  return (
    <div data-testid="composer-status-row" className="mt-1 flex w-full min-w-0 max-w-full flex-nowrap items-center gap-x-2 px-1 text-xs text-description">
      {workspaceName && (
        <span
          data-testid="input-scope"
          className="flex min-w-0 flex-1 items-center gap-1"
          title={`The agent can read the whole workspace folder: ${workspaceName}`}
        >
          <FolderOpenIcon className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{workspaceName}</span>
        </span>
      )}
      {notice && (
        <VisionSupportNotice notice={notice} disabled={!supportsImages} />
      )}
      <div className="ml-auto flex shrink-0 items-center gap-1 whitespace-nowrap">
        <WebReaderCredits />
        <McpStatus />
        <ContextStatus showLabel />
      </div>
    </div>
  );
}

export default memo(InputToolbar, inputToolbarPropsEqual);
