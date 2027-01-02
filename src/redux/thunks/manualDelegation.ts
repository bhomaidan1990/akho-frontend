import { createAsyncThunk } from "@reduxjs/toolkit";
import { ToolCallState } from "@akho/contracts";
import { applyToolOverrides } from "@akho/contracts/tools/applyToolOverrides";
import { BuiltInToolNames } from "@akho/contracts/tools/builtIn";
import { sanitizePermissionMode } from "@akho/contracts/tools/permissions/permissionModes";
import { v4 as uuidv4 } from "uuid";
import { asTerminalCall } from "../../util/clientTools/planCheck";
import { selectActiveTools } from "../selectors/selectActiveTools";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  appendManualDelegationTurn,
  setToolGenerated,
} from "../slices/sessionSlice";
import { pinnedThunk } from "../sessionScope";
import { ThunkApiType } from "../store";
import {
  mcpModelCapabilityForModels,
  modelKindForModel,
} from "../util/mcpModelCapability";
import { evaluateToolPolicies } from "./evaluateToolPolicies";
import { executeAutoApprovedToolCalls } from "./executeAutoApprovedToolCalls";
import { preprocessToolCalls } from "./preprocessToolCallArgs";

export type ManualDelegationKind = "research" | "write";

export interface ManualDelegationInput {
  kind: ManualDelegationKind;
  objective: string;
  instructions: string;
  files: string[];
  acceptanceCriteria: string;
}

export const MANUAL_DELEGATION_LIMITS = {
  objectiveMin: 3,
  objectiveMax: 200,
  instructionsMin: 10,
  instructionsMax: 4000,
  acceptanceMin: 3,
  acceptanceMax: 1000,
  filesMax: 20,
  fileMax: 300,
} as const;

export function normalizeManualClaimedPaths(files: string[]): string[] {
  const normalized: string[] = [];
  for (const file of files) {
    const path = file
      .trim()
      .replace(/\\/g, "/")
      .replace(/^(\.\/)+/, "")
      .replace(/\/+$/, "");
    if (path && !normalized.includes(path)) {
      normalized.push(path);
    }
  }
  return normalized;
}

export function validateManualDelegation(
  input: ManualDelegationInput,
): string[] {
  const errors: string[] = [];
  const objective = input.objective.trim();
  const instructions = input.instructions.trim();
  const acceptance = input.acceptanceCriteria.trim();
  const files = input.files.map((file) => file.trim()).filter(Boolean);
  if (input.kind === "write" && files.length === 0) {
    errors.push(
      "Write workers require at least one claimed file path. The backend blocks edits outside the claim.",
    );
  }
  if (
    objective.length < MANUAL_DELEGATION_LIMITS.objectiveMin ||
    objective.length > MANUAL_DELEGATION_LIMITS.objectiveMax
  ) {
    errors.push(
      `Objective must be ${MANUAL_DELEGATION_LIMITS.objectiveMin} to ${MANUAL_DELEGATION_LIMITS.objectiveMax} characters.`,
    );
  }
  if (
    instructions.length < MANUAL_DELEGATION_LIMITS.instructionsMin ||
    instructions.length > MANUAL_DELEGATION_LIMITS.instructionsMax
  ) {
    errors.push(
      `Task instructions must be ${MANUAL_DELEGATION_LIMITS.instructionsMin} to ${MANUAL_DELEGATION_LIMITS.instructionsMax} characters.`,
    );
  }
  if (
    acceptance.length < MANUAL_DELEGATION_LIMITS.acceptanceMin ||
    acceptance.length > MANUAL_DELEGATION_LIMITS.acceptanceMax
  ) {
    errors.push(
      `Acceptance criteria must be ${MANUAL_DELEGATION_LIMITS.acceptanceMin} to ${MANUAL_DELEGATION_LIMITS.acceptanceMax} characters.`,
    );
  }
  if (files.length > MANUAL_DELEGATION_LIMITS.filesMax) {
    errors.push(
      `At most ${MANUAL_DELEGATION_LIMITS.filesMax} files may be listed.`,
    );
  }
  for (const file of files) {
    const normalized = normalizeManualClaimedPaths([file])[0] ?? "";
    if (
      file.length > MANUAL_DELEGATION_LIMITS.fileMax ||
      file.startsWith("/") ||
      file.startsWith("~") ||
      /^[a-zA-Z]:[\\/]/.test(file) ||
      file.includes("\0") ||
      !normalized ||
      normalized
        .split("/")
        .some(
          (segment) => segment === "" || segment === "." || segment === "..",
        )
    ) {
      errors.push(`File must be a bounded workspace relative path: ${file}`);
    }
  }
  return errors;
}

export function buildManualDelegationArgs(input: ManualDelegationInput) {
  const objective = input.objective.trim();
  const files = normalizeManualClaimedPaths(input.files);
  const scope =
    input.kind === "research"
      ? "Scope: read-only research only. Return evidence with file and line references."
      : "Scope: one isolated write worker only. The selected files are sent as structured claimed paths and the backend blocks edits outside that claim. The main tree stays untouched and the returned diff needs explicit human Apply or Reject. Delegation approval is not Apply approval.";
  const prompt = [
    `Objective: ${objective}`,
    `Task instructions:\n${input.instructions.trim()}`,
    `Files:\n${files.length ? files.map((file) => `- ${file}`).join("\n") : "- None specified. Stay within the objective."}`,
    `Acceptance criteria:\n${input.acceptanceCriteria.trim()}`,
    scope,
  ].join("\n\n");
  return {
    tasks: [
      {
        title: objective.slice(0, 80),
        prompt,
        ...(input.kind === "write" ? { paths: files } : {}),
      },
    ],
  };
}

export interface ManualDelegationResult {
  status: "launched" | "awaitingApproval" | "denied" | "rejected";
  toolCallId?: string;
  errors: string[];
}

export const launchManualDelegation = pinnedThunk(
  createAsyncThunk<ManualDelegationResult, ManualDelegationInput, ThunkApiType>(
    "chat/launchManualDelegation",
    async (input, { dispatch, extra, getState }) => {
      const errors = validateManualDelegation(input);
      if (errors.length) {
        return { status: "rejected", errors };
      }
      const state = getState();
      const toolName =
        input.kind === "research"
          ? BuiltInToolNames.DelegateResearch
          : BuiltInToolNames.DelegateWrite;
      const busy = state.session.history.some((item) =>
        item.toolCallStates?.some(
          (call) => call.status === "generated" || call.status === "calling",
        ),
      );
      if (state.session.isStreaming || busy) {
        return {
          status: "rejected",
          errors: [
            "Wait for the current run or pending tool approval to finish before launching a worker.",
          ],
        };
      }
      const selectedChatModel = selectSelectedChatModel(state);
      if (!selectedChatModel) {
        return {
          status: "rejected",
          errors: ["Select a chat model before launching a worker."],
        };
      }
      let activeTools = selectActiveTools(state);
      if (selectedChatModel.toolOverrides?.length) {
        activeTools = applyToolOverrides(
          activeTools,
          selectedChatModel.toolOverrides,
        ).tools;
      }
      if (!activeTools.some((tool) => tool.function.name === toolName)) {
        return {
          status: "rejected",
          errors: [
            `${toolName} is not active. Enable subagents in Settings and check the tool policy and session mode.`,
          ],
        };
      }

      const args = buildManualDelegationArgs(input);
      const toolCallId = `manual-${uuidv4()}`;
      const toolCallState: ToolCallState = {
        toolCallId,
        toolCall: {
          id: toolCallId,
          type: "function",
          function: { name: toolName, arguments: JSON.stringify(args) },
        },
        status: "generating",
        parsedArgs: args,
        manual: true,
      };
      dispatch(
        appendManualDelegationTurn({
          userText: `Manual ${input.kind} delegation: ${input.objective.trim()}`,
          toolCallState,
        }),
      );
      dispatch(
        setToolGenerated({
          toolCallId,
          tools: getState().config.config.tools,
        }),
      );
      const generated = getState()
        .session.history.at(-1)
        ?.toolCallStates?.find((call) => call.toolCallId === toolCallId);
      if (!generated) {
        return {
          status: "rejected",
          toolCallId,
          errors: ["Manual delegation could not be added to the chat."],
        };
      }
      await preprocessToolCalls(
        dispatch,
        extra.ideMessenger,
        [generated],
        getState().config.config.experimental?.toolOutputCompression
          ?.enabled !== false,
      );
      const prepared = getState()
        .session.history.flatMap((item) => item.toolCallStates ?? [])
        .find((call) => call.toolCallId === toolCallId);
      if (!prepared || prepared.status !== "generated") {
        return {
          status: "denied",
          toolCallId,
          errors: [`${toolName} could not be prepared. See the worker row.`],
        };
      }

      const current = getState();
      const policies = await evaluateToolPolicies(
        dispatch,
        extra.ideMessenger,
        activeTools,
        [asTerminalCall(prepared, activeTools)],
        current.ui.toolSettings,
        current.config.config.tools,
        current.ui.toolGroupSettings,
        current.session.mode ?? "agent",
        current.ui.approvedToolDefinitions,
        {
          mode: sanitizePermissionMode(current.ui.permissionMode),
          rules: current.ui.permissionRules ?? [],
          autonomousOptedIn:
            current.ui.autonomousOptInSessionId !== null &&
            current.ui.autonomousOptInSessionId === current.session.id,
          sessionId: current.session.id,
          modelCapability: mcpModelCapabilityForModels(
            selectedChatModel,
            current.config.config.modelsByRole?.chat,
            current.config.config.experimental?.modelRoles?.imageDescription,
          ),
          mcpServerStatuses: current.config.config.mcpServerStatuses,
          modelKind: modelKindForModel(
            selectedChatModel,
            current.config.config.experimental?.onlyUseSystemMessageTools,
          ),
        },
        current.config.config.experimental?.toolOutputCompression?.enabled !==
          false,
      );
      const [policy] = policies;
      if (!policy || policy.policy === "disabled") {
        return {
          status: "denied",
          toolCallId,
          errors: [
            `${toolName} was denied by the permission policy and was not run.`,
          ],
        };
      }
      if (policy.policy === "allowedWithPermission") {
        return { status: "awaitingApproval", toolCallId, errors: [] };
      }
      await executeAutoApprovedToolCalls([policy], {
        dispatch,
        getState,
        suppressToolContinuation: true,
      });
      return { status: "launched", toolCallId, errors: [] };
    },
  ),
);
