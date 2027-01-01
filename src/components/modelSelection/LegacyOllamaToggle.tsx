import { useId } from "react";
import { useLegacyOllamaEnabled } from "./providerPriority";

export function LegacyOllamaToggle({
  legacyCount,
  className = "",
}: {
  legacyCount?: number;
  className?: string;
}) {
  const [enabled, setEnabled] = useLegacyOllamaEnabled();
  const id = useId();
  return (
    <label
      className={`flex cursor-pointer items-center justify-between gap-3 text-xs text-description ${className}`}
      onMouseDown={(event) => event.stopPropagation()}
    >
      <span>
        <span className="font-medium text-foreground">
          Legacy providers (deprecated)
        </span>
        <span className="block text-[11px]">
          Show Ollama models
          {legacyCount !== undefined ? ` (${legacyCount})` : ""}. LlamaRack /
          llama.cpp stays the default.
        </span>
      </span>
      <input
        id={id}
        name="legacy-ollama-enabled"
        autoComplete="off"
        type="checkbox"
        role="switch"
        aria-label="Show legacy Ollama models"
        checked={enabled}
        onChange={(event) => setEnabled(event.target.checked)}
        onClick={(event) => event.stopPropagation()}
        className="h-4 w-4 shrink-0"
      />
    </label>
  );
}
