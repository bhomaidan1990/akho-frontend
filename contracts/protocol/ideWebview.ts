import type { ToIdeFromWebviewOrCoreProtocol } from "./ide";
import type { ToWebviewFromIdeOrCoreProtocol } from "./webview";
import type { PlanPanelState, ReviewState } from "../editor";

import type {
  AcceptOrRejectDiffPayload,
  ApplyState,
  ApplyToFilePayload,
  HighlightedCodePayload,
  MessageContent,
  RangeInFileWithContents,
  SetCodeToEditPayload,
  ShowFilePayload,
} from "../index";

export interface DesktopNoticeAction {
  id: string;
  label: string;
  style?: "primary" | "default" | "ghost" | "danger";
}

/**
 * One gentle in-app notification card. Rendered inside Continue only,
 * bottom right, stacked, non-modal. Actions reply through
 * host/noticeAction; dismissing always resolves to the safe choice.
 */
export interface DesktopNotice {
  id?: string;
  level: "info" | "success" | "warning" | "error" | "action";
  title?: string;
  message: string;
  meta?: string;
  details?: string;
  actions?: DesktopNoticeAction[];
  /** 0 to 1, or null for indeterminate connecting progress. */
  progress?: number | null;
  dedupeKey?: string;
  autoDismissMs?: number;
}

export type ToIdeFromWebviewProtocol = ToIdeFromWebviewOrCoreProtocol & {
  "host/noticeAction": [{ noticeId: string; actionId: string }, void];
  openUrl: [string, void];
  applyToFile: [ApplyToFilePayload, void];
  showFile: [ShowFilePayload, void];
  toggleDevTools: [undefined, void];
  "host/reviewState": [ReviewState, void];
  "host/planState": [PlanPanelState, void];
  "host/modeState": [{ mode: string }, void];
  "host/modelState": [
    {
      roles: Record<
        string,
        {
          models: {
            title: string;
            provider: string;
            apiBase?: string;
            origin?: "ssh" | "local";
            originName?: string;
          }[];
          selected: string | null;
        }
      >;
      autoCompact: { enabled: boolean; thresholdPercent: number };
      profiles: { id: string; title: string }[];
      selectedProfileId: string | null;
      save?: "saving" | "saved" | "failed";
    },
    void,
  ];
  insertAtCursor: [{ text: string }, void];
  copyText: [{ text: string }, void];
  acceptDiff: [AcceptOrRejectDiffPayload, void];
  rejectDiff: [AcceptOrRejectDiffPayload, void];
  "editTx/review": [{ txId: string; content: string }, void];
  "edit/sendPrompt": [
    {
      prompt: MessageContent;
      range: RangeInFileWithContents;
      sessionId: string;
    },
    void,
  ];
};

export type ToWebviewFromIdeProtocol = ToWebviewFromIdeOrCoreProtocol & {
  userInput: [{ input: string }, void];
  focusContinueInput: [undefined, void];
  "host/settleReview": [
    { sessionId: string; txId: string; workspaceId: string; accept: boolean },
    void,
  ];
  "host/selectModel": [{ role: string; title: string }, void];
  "host/planAction": [
    {
      sessionId: string;
      action: "start" | "acceptReview" | "delete";
      taskId?: string;
      snapshot?: string;
    },
    void,
  ];
  "host/selectProfile": [{ id: string }, void];
  "host/setMode": [{ mode: string }, void];
  "host/updateSharedConfig": [Record<string, unknown>, void];
  "host/newConfig": [undefined, void];
  "host/notice": [DesktopNotice, void];
  "host/requestContextGrowth": [
    {
      chatId: string;
      request: {
        apiBase: string;
        model: string;
        current: number;
        proposed: number;
        required: number;
      };
      expiresAt: number;
    },
    boolean,
  ];
  focusContinueInputWithoutClear: [undefined, void];
  highlightedCode: [HighlightedCodePayload, void];
  setCodeToEdit: [SetCodeToEditPayload, void];
  navigateTo: [{ path: string; toggle?: boolean }, void];

  focusContinueSessionId: [{ sessionId: string | undefined }, void];
  newSession: [undefined, void];
  updateApplyState: [ApplyState, void];
  exitEditMode: [undefined, void];
  focusEdit: [undefined, void];
};
