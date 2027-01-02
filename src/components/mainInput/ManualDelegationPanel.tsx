import { BuiltInToolNames } from "@akho/contracts/tools/builtIn";
import { useState } from "react";
import { useAppDispatch, useAppSelector } from "../../redux/hooks";
import { selectActiveTools } from "../../redux/selectors/selectActiveTools";
import {
  launchManualDelegation,
  MANUAL_DELEGATION_LIMITS,
  ManualDelegationKind,
  validateManualDelegation,
} from "../../redux/thunks/manualDelegation";

const fieldClass =
  "w-full rounded border border-border bg-input px-2 py-1 text-[13px] text-foreground";
const labelClass =
  "flex flex-col gap-1 text-[12px] font-medium text-foreground";

export function ManualDelegationControl() {
  const dispatch = useAppDispatch();
  const activeTools = useAppSelector(selectActiveTools);
  const isStreaming = useAppSelector((state) => state.session.isStreaming);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<ManualDelegationKind>("research");
  const [objective, setObjective] = useState("");
  const [instructions, setInstructions] = useState("");
  const [filesText, setFilesText] = useState("");
  const [acceptanceCriteria, setAcceptanceCriteria] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const researchActive = activeTools.some(
    (tool) => tool.function.name === BuiltInToolNames.DelegateResearch,
  );
  const writeActive = activeTools.some(
    (tool) => tool.function.name === BuiltInToolNames.DelegateWrite,
  );
  const kindActive = kind === "research" ? researchActive : writeActive;

  const submit = async () => {
    const input = {
      kind,
      objective,
      instructions,
      files: filesText.split("\n"),
      acceptanceCriteria,
    };
    const validation = validateManualDelegation(input);
    if (validation.length) {
      setErrors(validation);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      const result = await dispatch(launchManualDelegation(input)).unwrap();
      if (
        result.status === "launched" ||
        result.status === "awaitingApproval"
      ) {
        setObjective("");
        setInstructions("");
        setFilesText("");
        setAcceptanceCriteria("");
        setOpen(false);
      } else {
        setErrors(result.errors);
      }
    } catch {
      setErrors(["Manual delegation failed to launch. See the worker row."]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <span
      className="relative shrink-0 max-[429px]:hidden"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        data-testid="manual-delegation-button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="whitespace-nowrap rounded-full border border-border bg-transparent px-2.5 py-1 text-[12px] text-foreground hover:brightness-125"
      >
        Delegate<span className="hidden min-[430px]:inline"> worker</span>
      </button>
      {open && (
        <span
          data-testid="manual-delegation-panel"
          className="absolute bottom-full left-0 z-50 mb-2 flex w-[min(520px,90vw)] flex-col gap-2 rounded-md border border-border bg-background p-3 shadow-lg"
        >
          <span className="text-[13px] font-semibold text-foreground">
            Launch a worker manually
          </span>
          <span className="text-[12px] text-description">
            No LLM prompt is sent. The worker runs through the normal tool
            permission pipeline and appears as a worker row in this chat.
            {kind === "write"
              ? " Write workers use an isolated worktree. Delegation approval never applies the diff; Apply or Reject stays explicit."
              : " Research workers are read-only."}
          </span>
          <label className={labelClass}>
            Worker type
            <select
              id="manual-delegation-kind"
              name="manual-delegation-kind"
              autoComplete="off"
              data-testid="manual-delegation-kind"
              className={fieldClass}
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as ManualDelegationKind)
              }
            >
              <option value="research" disabled={!researchActive}>
                Research (read-only){researchActive ? "" : " - not active"}
              </option>
              <option value="write" disabled={!writeActive}>
                Write (isolated worktree){writeActive ? "" : " - not active"}
              </option>
            </select>
          </label>
          {!researchActive && !writeActive && (
            <span className="text-[12px] text-description" role="status">
              No delegation tool is active. Enable subagents in Settings and
              check the tool policy and session mode.
            </span>
          )}
          <label className={labelClass}>
            Objective
            <input
              id="manual-delegation-objective"
              name="manual-delegation-objective"
              autoComplete="off"
              data-testid="manual-delegation-objective"
              className={fieldClass}
              value={objective}
              maxLength={MANUAL_DELEGATION_LIMITS.objectiveMax}
              onChange={(event) => setObjective(event.target.value)}
              placeholder="Bounded objective, a few words to one sentence"
            />
          </label>
          <label className={labelClass}>
            Task instructions
            <textarea
              id="manual-delegation-instructions"
              name="manual-delegation-instructions"
              autoComplete="off"
              data-testid="manual-delegation-instructions"
              className={fieldClass}
              rows={4}
              value={instructions}
              maxLength={MANUAL_DELEGATION_LIMITS.instructionsMax}
              onChange={(event) => setInstructions(event.target.value)}
              placeholder="Self-contained instructions for the worker"
            />
          </label>
          <label className={labelClass}>
            {kind === "write"
              ? "Claimed files (required, one workspace relative path per line, backend blocks edits outside this claim)"
              : "Files (one workspace relative path per line, optional)"}
            <textarea
              id="manual-delegation-files"
              name="manual-delegation-files"
              autoComplete="off"
              data-testid="manual-delegation-files"
              className={fieldClass}
              rows={2}
              value={filesText}
              onChange={(event) => setFilesText(event.target.value)}
              placeholder={"src/example.ts\nsrc/example.test.ts"}
            />
          </label>
          <label className={labelClass}>
            Acceptance criteria
            <textarea
              id="manual-delegation-acceptance"
              name="manual-delegation-acceptance"
              autoComplete="off"
              data-testid="manual-delegation-acceptance"
              className={fieldClass}
              rows={2}
              value={acceptanceCriteria}
              maxLength={MANUAL_DELEGATION_LIMITS.acceptanceMax}
              onChange={(event) => setAcceptanceCriteria(event.target.value)}
              placeholder="How completion is judged"
            />
          </label>
          {errors.length > 0 && (
            <span
              data-testid="manual-delegation-errors"
              role="alert"
              className="flex flex-col gap-0.5 text-[12px] text-red-500"
            >
              {errors.map((error) => (
                <span key={error}>{error}</span>
              ))}
            </span>
          )}
          <span className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded border border-border bg-transparent px-3 py-1 text-[12px] text-foreground"
            >
              Cancel
            </button>
            <button
              type="button"
              data-testid="manual-delegation-launch"
              disabled={busy || isStreaming || !kindActive}
              onClick={() => void submit()}
              className="h-9 rounded-lg border border-transparent bg-primary px-3 text-[12px] font-semibold text-white hover:enabled:bg-primary-hover disabled:cursor-not-allowed disabled:bg-disabled"
            >
              {busy ? "Launching" : "Launch worker"}
            </button>
          </span>
        </span>
      )}
    </span>
  );
}
