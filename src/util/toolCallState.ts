import { ChatHistoryItem, ToolCallDelta, ToolCallState } from "@akho/contracts";
import { BuiltInToolNames } from "@akho/contracts/tools/builtIn";
import { incrementalParseJson } from "@akho/contracts/util/incrementalParseJson";

// Merge streamed tool calls
// See example of data coming in here:
// https://platform.openai.com/docs/guides/function-calling?api-mode=chat#streaming
export function addToolCallDeltaToState(
  toolCallDelta: ToolCallDelta,
  currentState: ToolCallState | undefined,
): ToolCallState {
  const currentCall = currentState?.toolCall;

  // If we have a current state and the delta has a different ID, ignore the delta
  if (
    currentState &&
    toolCallDelta.id &&
    currentCall?.id !== toolCallDelta.id
  ) {
    return currentState;
  }

  // These will/should not be partially streamed
  const callType = toolCallDelta.type ?? "function";
  const callId = currentCall?.id || toolCallDelta.id || "";

  // These may be streamed in chunks
  const currentName = currentCall?.function.name ?? "";
  const currentArgs = currentCall?.function.arguments ?? "";

  const nameDelta = toolCallDelta.function?.name ?? "";
  const argsDelta = toolCallDelta.function?.arguments ?? "";

  let mergedName = currentName;
  if (nameDelta.startsWith(currentName)) {
    // Case where model progresssively streams name but full name each time e.g. "readFi" -> "readFil" -> "readFile"
    mergedName = nameDelta;
  } else if (!currentName.startsWith(nameDelta)) {
    mergedName = currentName + nameDelta;
  }

  // Similar logic for args, with an extra JSON check
  let mergedArgs = currentArgs;
  try {
    // If args is JSON parseable, it is complete, don't add to it
    JSON.parse(currentArgs);
  } catch (e) {
    // Model streams in args in parts e.g. "{"file": "file1"" -> ", "line": 1}"
    mergedArgs = currentArgs + argsDelta;

    // Note, removed case where model progresssively streams args but full args each time e.g. "{"file": "file1"}" -> "{"file": "file1", "line": 1}"
    // Because no apis do this and difficult to detect reliably
  }

  const [_, parsedArgs] = incrementalParseJson(mergedArgs || "{}");

  return {
    status: "generating",
    toolCall: {
      id: callId,
      type: callType,
      function: {
        name: mergedName,
        arguments: mergedArgs,
      },
    },
    toolCallId: callId,
    parsedArgs,
  };
}

const editToolNames: string[] = [
  BuiltInToolNames.EditExistingFile,
  BuiltInToolNames.SingleFindAndReplace,
  BuiltInToolNames.MultiEdit,
];
export function isEditTool(toolName: string) {
  return editToolNames.includes(toolName);
}

export function getTerminalCommand(call: ToolCallState): string | undefined {
  switch (call.toolCall.function.name) {
    case BuiltInToolNames.RunTerminalCommand:
      return call.parsedArgs?.command ?? "";
    case BuiltInToolNames.UpdatePlan:
      return call.processedArgs?.command;
    default:
      return undefined;
  }
}

/** Normalized failure identity for loop stopping. Inactive or disabled
 * tools fail the same way regardless of arguments, and a delegate
 * validation notice is the same failure even when ids or budgets in
 * the text differ, so those normalize to name plus failure kind. */
export function toolFailureSignature(state: ToolCallState): string | undefined {
  const text = (state.output ?? [])
    .map((item) => item.modelContent ?? item.content)
    .join("\n")
    .trim();
  if (!text) return undefined;
  const name = state.toolCall.function.name;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && parsed.workersStarted === 0) {
      const notice = String(
        parsed.notice ?? parsed.message ?? parsed.error ?? "",
      )
        .toLowerCase()
        .replace(/\d+/g, "#")
        .slice(0, 240);
      return `${name}:workersStarted0:${notice}`;
    }
  } catch {}
  if (/not active|unavailable|disabled by|is disabled/i.test(text)) {
    return `${name}:inactive`;
  }
  const first = text
    .replace(/^.*?failed with the message:\s*/s, "")
    .split("\n")[0]
    .toLowerCase()
    .replace(/\d+/g, "#")
    .slice(0, 240);
  return state.status === "errored" ? `${name}:${first}` : undefined;
}

export function countIdenticalToolFailures(
  history: ChatHistoryItem[],
  signature: string,
  excludeToolCallId?: string,
): number {
  const turn = history.slice(
    history.findLastIndex((item) => item.message.role === "user") + 1,
  );
  return turn
    .flatMap((item) => item.toolCallStates ?? [])
    .filter(
      (call) =>
        call.toolCallId !== excludeToolCallId &&
        toolFailureSignature(call) === signature,
    ).length;
}
