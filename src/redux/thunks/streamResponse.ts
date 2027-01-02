import { createAsyncThunk, unwrapResult } from "@reduxjs/toolkit";
import { modelSelectionKey } from "@akho/contracts/llm/modelSelection";
import { JSONContent } from "@tiptap/core";
import { InputModifiers } from "@akho/contracts";
import { BuiltInToolNames } from "@akho/contracts/tools/builtIn";
import type { InternalToolCallOptions } from "@akho/contracts";

import { v4 as uuidv4 } from "uuid";
import { resolveEditorContent } from "../../components/mainInput/TipTapEditor/utils/resolveEditorContent";
import { selectSelectedChatModel } from "../slices/configSlice";
import {
  beginPlanAssessment,
  clearPlanAssessment,
  offerPlanAssessment,
  resetNextCodeBlockToApplyIndex,
  routePlanAssessment,
  setInactive,
  setMode,
  setPlan,
  setRunModelKey,
  setUserNotice,
  submitEditorAndInitAtIndex,
  updateHistoryItemAtIndex,
} from "../slices/sessionSlice";
import {
  applyDeterministicComplexityOverride,
  assessmentPrompt,
  autoPlanOutline,
  autoPlanSynthesisExecution,
  fallbackComplexityAssessment,
  freshPromptReplacesPlan,
  hasDoNotEditInstruction,
  isPlanOnlyRequest,
  parseComplexityAssessment,
  planDecisionGate,
  planOffered,
  shouldAutoExecutePlanRequest,
} from "../../util/planAssessment";
import { buildPlanDocument } from "../../util/clientTools/planImpl";
import { writePlanMarkdown } from "../../util/planMarkdownFile";
import { resolvePlanSwitchPreference } from "../../util/planSuggestion";
import { pinnedThunk } from "../sessionScope";
import { ThunkApiType } from "../store";
import {
  compactCurrentHistory,
  isCompactCommand,
  shouldAutoCompactBeforeSend,
} from "./compactBeforeSend";
import { streamNormalInput } from "./streamNormalInput";
import { streamThunkWrapper } from "./streamThunkWrapper";
import { updateFileSymbolsFromFiles } from "./updateFileSymbols";

export const streamResponseThunk = pinnedThunk(
  createAsyncThunk<
    void,
    {
      editorState: JSONContent;
      modifiers: InputModifiers;
      index?: number;
      hiddenFromDisplay?: boolean;
      /** Force one application-selected tool call through normal tool policy and approval. */
      directToolCall?: {
        name: BuiltInToolNames;
        arguments: string;
        internalOptions?: InternalToolCallOptions;
      };
      /** Internal task dispatch may consume its result without a parent-model continuation. */
      suppressToolContinuation?: boolean;
    },
    ThunkApiType
  >(
    "chat/streamResponse",
    async (
      {
        editorState,
        modifiers,
        index,
        hiddenFromDisplay,
        directToolCall,
        suppressToolContinuation,
      },
      { dispatch, extra, getState },
    ) => {
      await dispatch(
        streamThunkWrapper(async () => {
          const state = getState();
          const selectedChatModel = selectSelectedChatModel(state);
          const inputIndex = index ?? state.session.history.length; // Either given index or concat to end

          if (!selectedChatModel) {
            throw new Error("No chat model selected");
          }

          // Built-in /compact and auto-compaction run before the new message
          // is appended, so the summary covers the previous conversation and
          // the new message continues from it. Only for fresh sends, not
          // edit/regenerate at an index.
          if (index === undefined) {
            const userSlashNames = (
              state.config.config.slashCommands ?? []
            ).map((cmd) => cmd.name);
            if (isCompactCommand(editorState, userSlashNames)) {
              await compactCurrentHistory({
                dispatch,
                ideMessenger: extra.ideMessenger,
                getState,
                trigger: "slash",
              });
              return;
            }
            if (shouldAutoCompactBeforeSend(state)) {
              // Failure is non-fatal: sending continues with pruning fallback.
              await compactCurrentHistory({
                dispatch,
                ideMessenger: extra.ideMessenger,
                getState,
                trigger: "auto",
              });
              if (getState().session.id !== state.session.id) return;
            }
          }

          dispatch(setRunModelKey(modelSelectionKey(selectedChatModel)));
          dispatch(
            submitEditorAndInitAtIndex({
              index: index ?? getState().session.history.length,
              editorState,
            }),
          );

          dispatch(resetNextCodeBlockToApplyIndex());

          const { selectedContextItems, selectedCode, content } =
            await resolveEditorContent({
              editorState,
              ideMessenger: extra.ideMessenger,
              availableSlashCommands: state.config.config.slashCommands,
            });

          // symbols for both context items AND selected codeblocks
          const filesForSymbols = [
            ...selectedContextItems
              .filter((item) => item.uri?.type === "file" && item?.uri?.value)
              .map((item) => item.uri!.value),
            ...selectedCode.map((rif) => rif.filepath),
          ];
          void dispatch(updateFileSymbolsFromFiles(filesForSymbols));

          dispatch(
            updateHistoryItemAtIndex({
              index: inputIndex,
              updates: {
                message: {
                  role: "user",
                  content,
                  id: uuidv4(),
                },
                contextItems: selectedContextItems,
                ...(hiddenFromDisplay !== undefined
                  ? { hiddenFromDisplay }
                  : {}),
              },
            }),
          );

          // After-send Plan assessment: prompt is in chat, execution
          // held before streamNormalInput, so zero tools run before
          // the decision. Explicit Plan/Edit mode is respected.
          const streamAborter = state.session.streamAborter;
          const assessState = getState();
          const preference = resolvePlanSwitchPreference(
            assessState.config.config.ui,
          );
          const promptText =
            typeof content === "string" ? content : JSON.stringify(content);
          const deterministicPlan =
            assessState.session.mode === "plan" && !directToolCall
              ? fallbackComplexityAssessment(promptText)
              : undefined;
          if (
            index === undefined &&
            !hiddenFromDisplay &&
            !directToolCall &&
            ((assessState.session.mode === "agent" &&
              preference !== "never") ||
              deterministicPlan) &&
            freshPromptReplacesPlan(assessState.session.plan)
          ) {
            const turnId = uuidv4();
            let synthesizedPlan = false;
            dispatch(beginPlanAssessment({ turnId }));
            try {
              let assessment =
                deterministicPlan ??
                (shouldAutoExecutePlanRequest(promptText)
                  ? fallbackComplexityAssessment(promptText)
                  : undefined);
              let lastReply = "";
              try {
                for (let attempt = 0; attempt < 2 && !assessment; attempt++) {
                  const result = await extra.ideMessenger.request(
                    "llm/complete",
                    {
                      prompt:
                        assessmentPrompt(promptText) +
                        (attempt
                          ? `\nPrevious reply was not valid schema JSON: ${lastReply.slice(0, 500)}\nReply with the JSON object only, all keys present, no markdown, no explanation.`
                          : ""),
                      completionOptions: { maxTokens: 400, temperature: 0 },
                      title: selectedChatModel.title,
                    },
                    streamAborter.signal,
                  );
                  if (result.status === "success") {
                    lastReply = result.content;
                    assessment = parseComplexityAssessment(result.content);
                  } else {
                    lastReply = result.error ?? "assessment request failed";
                  }
                }
              } catch {
                if (streamAborter.signal.aborted) return;
              }
              if (streamAborter.signal.aborted) return;
              assessment ??= fallbackComplexityAssessment(promptText);
              if (assessment) {
                assessment = applyDeterministicComplexityOverride(
                  assessment,
                  promptText,
                );
              }
              if (assessment && planOffered(assessment)) {
                let decision: "plan" | "agent" = "plan";
                const planOnly = isPlanOnlyRequest(promptText);
                if (
                  assessState.session.mode !== "plan" &&
                  preference !== "always" &&
                  !shouldAutoExecutePlanRequest(promptText) &&
                  !planOnly
                ) {
                  dispatch(
                    offerPlanAssessment({
                      turnId,
                      rationale: assessment.rationale,
                      estimatedSteps: assessment.estimatedSteps,
                      subtaskOutline: assessment.subtaskOutline,
                    }),
                  );
                  decision = await Promise.race([
                    planDecisionGate.wait(turnId, 10_000, "plan"),
                    new Promise<"plan">((resolve) =>
                      streamAborter.signal.addEventListener(
                        "abort",
                        () => resolve("plan"),
                        { once: true },
                      ),
                    ),
                  ]);
                  if (streamAborter.signal.aborted) return;
                }
                dispatch(routePlanAssessment({ turnId, decision }));
                if (decision !== "plan") {
                  dispatch(
                    setUserNotice({
                      level: "info",
                      message:
                        "Continuing in Agent by your explicit Skip. No plan workers were started.",
                    }),
                  );
                } else {
                  const outline = autoPlanOutline(assessment, promptText);
                  const synthesisExecution =
                    autoPlanSynthesisExecution(promptText);
                  const synthesisReadOnly =
                    hasDoNotEditInstruction(promptText);
                  const plan = {
                    ...buildPlanDocument({
                      title: "Coordinator fleet plan",
                      objective:
                        promptText.length <= 600
                          ? promptText
                          : promptText.slice(0, 597) + "...",
                      summary:
                        assessment.rationale ||
                        "Collective decomposition: independent workers gather evidence in parallel, then the coordinator synthesizes and verifies.",
                      tasks: [
                        ...outline.map((title) => ({
                          title,
                          description: `${title}. Investigate only this slice in parallel with the other workers. Cite exact evidence, severity, and a prioritized recommendation. Do not edit files. If a tool fails, do not retry it unchanged and do not stop the whole task: use a narrower read, list the workspace root instead of an invented path, or record this slice as an explicit blocker with the evidence already gathered.`,
                          execution: "research",
                          acceptance_criteria: [
                            "Exact evidence cited or explicit blocker recorded",
                          ],
                        })),
                        {
                          title:
                            "Cross-review, challenge, and synthesize findings",
                          description: synthesisReadOnly
                            ? "Cross-review all worker findings: challenge weak claims, surface disagreements and gaps, credit each agent contribution, then synthesize a prioritized final report from the completed dependency results. Do not edit files and do not delegate this synthesis to a research worker. If a tool fails, recover with a narrower call or an explicit blocker, do not retry it unchanged. Do not invent evidence."
                            : "Cross-review all worker findings, challenge weak claims, then implement the original request using only verified findings. Verify with relevant tests or checks. If a tool fails, recover with a narrower call or an explicit blocker, do not retry it unchanged and do not abandon the task. Credit each worker contribution in the final report and do not invent evidence.",
                          execution: synthesisExecution,
                          dependencies: outline.map((_, i) => i + 1),
                          acceptance_criteria: [
                            "Prioritized report with file evidence",
                          ],
                        },
                      ],
                      risks: [
                        "Worker tool failures are recorded as explicit blockers and synthesis continues with verified evidence.",
                      ],
                      test_strategy: [
                        "Verify each worker result and the synthesis against its acceptance criteria.",
                      ],
                    }),
                    planningSessionId: getState().session.id,
                    originalRequest: promptText,
                  };
                  let markdownPath: string | undefined;
                  try {
                    markdownPath = await writePlanMarkdown(
                      extra.ideMessenger,
                      plan,
                      getState().session.workspaceDirectory,
                    );
                  } catch {
                    markdownPath = undefined;
                  }
                  dispatch(setPlan({ ...plan, markdownPath }));
                  if (markdownPath) {
                    extra.ideMessenger.post("showFile", {
                      filepath: markdownPath,
                    });
                  }
                  dispatch(setMode(planOnly ? "plan" : "agent"));
                  dispatch(setInactive());
                  dispatch(
                    setUserNotice({
                      level: "info",
                      message: planOnly
                        ? "Coordinator created the collective plan first for your review. No workers were started because you asked for plan only."
                        : markdownPath
                          ? "Coordinator created PLAN.md first and assigned independent subtasks to local and SSH workers automatically. Synthesis runs after workers settle."
                          : "Coordinator created the collective plan first and assigned independent subtasks to local and SSH workers automatically. PLAN.md could not be written, so workers run from the session plan and synthesis runs after they settle.",
                    }),
                  );
                  synthesizedPlan = true;
                }
              } else {
                // Single route is silent: invalid assessment already fell
                // back deterministically above, complex to Plan or fleet,
                // otherwise Agent as selected with no notice over the input.
                dispatch(routePlanAssessment({ turnId, decision: "agent" }));
              }
            } catch {
              if (streamAborter.signal.aborted) return;
              dispatch(routePlanAssessment({ turnId, decision: "agent" }));
            } finally {
              dispatch(clearPlanAssessment({ turnId }));
            }
            if (getState().session.id !== state.session.id) return;
            if (synthesizedPlan) return;
          }
          if (streamAborter.signal.aborted) return;

          const paragraph = editorState.content?.[0];
          const input = paragraph?.content?.[0];
          const composerText =
            state.ui.memoryEnabled &&
            modifiers.fromComposer &&
            editorState.content?.length === 1 &&
            paragraph?.type === "paragraph" &&
            paragraph.content?.length === 1 &&
            input?.type === "text" &&
            !input.marks?.length
              ? input.text?.trim()
              : undefined;
          unwrapResult(
            await dispatch(
              streamNormalInput({
                ...(composerText ? { composerText } : {}),
                ...(directToolCall ? { directToolCall } : {}),
                ...(suppressToolContinuation
                  ? { suppressToolContinuation }
                  : {}),
              }),
            ),
          );
        }),
      );
    },
  ),
);
