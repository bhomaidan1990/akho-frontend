import {
  LEGACY_OLLAMA_ONBOARDING_PROVIDER_TITLE,
  LOCAL_ONBOARDING_PROVIDER_TITLE,
} from "@akho/contracts/config/onboarding";
import { OnboardingModes } from "@akho/contracts/protocol/core";
import { useContext, useEffect, useState } from "react";
import { Button } from "../..";
import { useAuth } from "../../../context/Auth";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { useAppDispatch } from "../../../redux/hooks";
import { setDialogMessage, setShowDialog } from "../../../redux/slices/uiSlice";
import { updateSelectedModelByRole } from "../../../redux/thunks/updateSelectedModelByRole";
import { useSubmitOnboarding } from "../hooks/useSubmitOnboarding";
import { LegacyOllamaToggle } from "../../modelSelection/LegacyOllamaToggle";
import { useLegacyOllamaEnabled } from "../../modelSelection/providerPriority";
import { OllamaStatus } from "./OllamaStatus";

const LOCAL_CHECK_INTERVAL_MS = 3000;

interface OnboardingLocalTabProps {
  isDialog?: boolean;
}

/**
 * Local onboarding uses only discovered model names from the local
 * server. The user selects which discovered model fills each role;
 * no model name is a hardcoded default or preference.
 */
export function OnboardingLocalTab({ isDialog }: OnboardingLocalTabProps) {
  const dispatch = useAppDispatch();
  const ideMessenger = useContext(IdeMessengerContext);
  const { submitOnboarding } = useSubmitOnboarding(
    OnboardingModes.LOCAL,
    isDialog,
  );
  const [preferredModels, setPreferredModels] = useState<string[]>([]);
  const [legacyModels, setLegacyModels] = useState<string[]>([]);
  const [chatModel, setChatModel] = useState("");
  const [autocompleteModel, setAutocompleteModel] = useState("");
  const [embedModel, setEmbedModel] = useState("");
  const { selectedProfile } = useAuth();
  const [isOllamaConnected, setIsOllamaConnected] = useState(false);
  const [legacyEnabled] = useLegacyOllamaEnabled();

  const provider =
    preferredModels.length > 0 || !legacyEnabled ? "llamarack" : "ollama";
  const discoveredModels =
    provider === "llamarack" ? preferredModels : legacyModels;

  useEffect(() => {
    const fetchModels = async (title: string) => {
      const result = await ideMessenger.request("llm/listModels", { title });
      return result.status === "success" ? (result.content ?? []) : [];
    };
    const fetchDiscoveredModels = async () => {
      try {
        const preferred = await fetchModels(LOCAL_ONBOARDING_PROVIDER_TITLE);
        setPreferredModels(preferred);
        if (preferred.length > 0) {
          setChatModel((current) =>
            preferred.includes(current) ? current : preferred[0],
          );
          return;
        }
        if (!legacyEnabled) {
          setLegacyModels([]);
          setIsOllamaConnected(false);
          setChatModel("");
          return;
        }
        const legacy = await fetchModels(
          LEGACY_OLLAMA_ONBOARDING_PROVIDER_TITLE,
        );
        setLegacyModels(legacy);
        setIsOllamaConnected(legacy.length > 0);
        setChatModel((current) =>
          legacy.includes(current) ? current : (legacy[0] ?? ""),
        );
      } catch (error) {
        console.error("Error fetching models:", error);
        setIsOllamaConnected(false);
      }
    };
    const intervalId = setInterval(
      fetchDiscoveredModels,
      LOCAL_CHECK_INTERVAL_MS,
    );
    void fetchDiscoveredModels();
    return () => clearInterval(intervalId);
  }, [ideMessenger, legacyEnabled]);

  const onClickSubmitOnboarding = () => {
    submitOnboarding(undefined, undefined, {
      provider,
      legacyOllamaEnabled: provider === "ollama",
      chat: chatModel || undefined,
      autocomplete: autocompleteModel || undefined,
      embed: embedModel || undefined,
    });
    if (isDialog) {
      dispatch(setDialogMessage(undefined));
      dispatch(setShowDialog(false));
    }
    if (chatModel) {
      void dispatch(
        updateSelectedModelByRole({
          selectedProfile,
          role: "chat",
          modelTitle: chatModel,
        }),
      );
    }
  };

  const onClickSkip = () => {
    submitOnboarding();
    ideMessenger.post("config/openProfile", { profileId: undefined });
    if (isDialog) {
      dispatch(setDialogMessage(undefined));
      dispatch(setShowDialog(false));
    }
  };

  const roleSelect = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    optional: boolean,
  ) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-semibold">{label}</span>
      <select id={`onboarding-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} name={`onboarding-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`} autoComplete="off"
        className="rounded border border-border bg-background px-2 py-1"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {optional && <option value="">None</option>}
        {discoveredModels.map((model) => (
          <option key={model} value={model}>
            {model}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="flex h-full w-full items-center justify-center">
      <div className="w-full max-w-md">
        <div className="mt-3 flex flex-col gap-3 px-2">
          <div className="flex flex-col">
            <p className="mb-1 text-sm font-semibold leading-tight text-foreground">
              LlamaRack / llama.cpp
            </p>
            <p className="text-sm text-description-muted">
              Preferred local provider. Connect a machine or add a
              LlamaRack / llama.cpp server in Models. Ollama is legacy and
              deprecated, and is only used when you explicitly enable it
              below.
            </p>
            <div className="mt-3 rounded-md border border-solid border-border px-2 py-2">
              <LegacyOllamaToggle />
            </div>
            {legacyEnabled && (
              <div className="mt-3">
                <p className="mb-1 text-sm font-semibold leading-tight text-foreground">
                  Ollama (legacy, deprecated)
                </p>
                <OllamaStatus isOllamaConnected={isOllamaConnected} />
              </div>
            )}
          </div>

          {discoveredModels.length === 0 && !legacyEnabled ? (
            <p className="text-sm text-description-muted">
              No LlamaRack / llama.cpp models discovered yet. Connect
              LlamaRack, skip and configure manually, or enable legacy
              Ollama above.
            </p>
          ) : discoveredModels.length === 0 ? (
            <p className="text-sm text-description-muted">
              No legacy Ollama models discovered yet. Pull any model in
              Ollama, then this list will show the discovered names for you
              to assign to each role.
            </p>
          ) : (
            <>
              {roleSelect("Chat model", chatModel, setChatModel, false)}
              {roleSelect(
                "Autocomplete model (optional)",
                autocompleteModel,
                setAutocompleteModel,
                true,
              )}
              {roleSelect(
                "Embeddings model (optional)",
                embedModel,
                setEmbedModel,
                true,
              )}
            </>
          )}

          <div className="mt-4 w-full">
            <Button
              onClick={onClickSubmitOnboarding}
              className="w-full cursor-pointer hover:opacity-90"
              disabled={!chatModel}
            >
              Connect
            </Button>
            <div className="w-full text-center">
              <span
                className="cursor-pointer text-description-muted underline"
                onClick={onClickSkip}
              >
                Skip and configure manually
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
