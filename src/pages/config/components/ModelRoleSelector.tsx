import { CheckIcon, ChevronUpDownIcon } from "@heroicons/react/24/outline";
import { ModelDescription } from "@akho/contracts";
import {
  instanceIdentityKey,
  modelDisplayName,
  resolveModelSelection,
} from "@akho/contracts/llm/modelSelection";
import { LLMConfigurationStatuses } from "@akho/contracts/llm/constants";
import { MouseEvent, ReactNode, useContext } from "react";
import { defaultBorderRadius } from "../../../components";
import InfoHover from "../../../components/InfoHover";
import { LegacyOllamaToggle } from "../../../components/modelSelection/LegacyOllamaToggle";
import { ModelLocationBadge } from "../../../components/modelSelection/ModelLocationBadge";
import {
  isLegacyOllamaProvider,
  partitionLegacyModels,
  providerDisplayLabel,
  useLegacyOllamaEnabled,
} from "../../../components/modelSelection/providerPriority";
import {
  Listbox,
  ListboxButton,
  ListboxOption,
  ListboxOptions,
} from "../../../components/ui/Listbox";
import { Transition } from "../../../components/ui/Transition";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { fontSize } from "../../../util";

interface ModelRoleSelectorProps {
  models: ModelDescription[];
  selectedModel: ModelDescription | null;
  onSelect: (model: ModelDescription | null) => void;
  displayName: string;
  description: string | ReactNode;
  setupURL: string;
  hideTitle?: boolean;
}

const ModelRoleSelector = ({
  models,
  selectedModel,
  onSelect,
  displayName,
  description,
  setupURL,
  hideTitle = false,
}: ModelRoleSelectorProps) => {
  const ideMessenger = useContext(IdeMessengerContext);
  const [legacyEnabled] = useLegacyOllamaEnabled();
  const { visible: visibleModels, legacy: legacyModels } =
    partitionLegacyModels(models, legacyEnabled);

  const noConfiguredModels = visibleModels.every(
    (model) => model.configurationStatus !== LLMConfigurationStatuses.VALID,
  );

  function handleSelect(value: string | null) {
    const index = value?.match(/#(\d+)$/)?.[1];
    onSelect(
      (index !== undefined ? models[Number(index)] : undefined) ??
        resolveModelSelection(models, value) ??
        null,
    );
  }
  const selectedIndex = selectedModel
    ? models.findIndex(
        (m) =>
          m === selectedModel ||
          (instanceIdentityKey(selectedModel) !== undefined &&
            instanceIdentityKey(m) === instanceIdentityKey(selectedModel)) ||
          (m.model === selectedModel.model &&
            m.origin === selectedModel.origin &&
            m.originName === selectedModel.originName &&
            m.title === selectedModel.title),
      )
    : -1;

  function handleOptionClick(
    showMissingApiKeyMsg: boolean,
    e: MouseEvent<HTMLLIElement>,
  ) {
    if (showMissingApiKeyMsg) {
      e.preventDefault();
      e.stopPropagation();
    }
  }

  return (
    <>
      {!hideTitle && (
        <div className="mt-2 flex flex-row items-center gap-1 sm:mt-0">
          <span style={{ fontSize: fontSize(-1) }}>{displayName}</span>
          <InfoHover size="3" id={displayName} msg={description} />
        </div>
      )}

      <Listbox
        value={selectedIndex >= 0 ? `model#${selectedIndex}` : null}
        onChange={handleSelect}
      >
        <div className="relative">
          {models.length === 0 ? (
            <ListboxButton
              onClick={() => ideMessenger.post("openUrl", setupURL)}
              className="h-9 w-full justify-between rounded-lg border border-solid border-border bg-raised px-3 text-description underline hover:bg-list-active hover:text-list-active-foreground hover:underline"
            >
              <span className="line-clamp-1" style={{ fontSize: fontSize(-1) }}>
                Setup {displayName} model
              </span>
            </ListboxButton>
          ) : (
            <>
              <ListboxButton
                disabled={models.length === 0}
                className="h-9 w-full justify-between rounded-lg border border-solid border-border bg-raised px-3 hover:bg-list-active hover:text-list-active-foreground"
              >
                {models.length === 0 || noConfiguredModels ? (
                  <span className="line-clamp-1 italic text-lightgray">
                    {`No ${models.length === 0 ? "" : "valid "}${displayName} models${
                      ["Chat", "Apply", "Edit"].includes(displayName)
                        ? ". Using Chat model"
                        : ""
                    }`}
                  </span>
                ) : (
                  <span
                    className="line-clamp-1"
                    style={{ fontSize: fontSize(-1) }}
                  >
                    {selectedModel
                      ? `${modelDisplayName(selectedModel, { peers: models, includeOrigin: true })}${isLegacyOllamaProvider(selectedModel) ? " (legacy, deprecated)" : ""}`
                      : `Select ${displayName} model`}
                  </span>
                )}

                {models.length > 0 && (
                  <div className="pointer-events-none flex items-center">
                    <ChevronUpDownIcon className="h-3 w-3" aria-hidden="true" />
                  </div>
                )}
              </ListboxButton>
              <Transition>
                <ListboxOptions
                  style={{ borderRadius: defaultBorderRadius }}
                  className="min-w-40"
                >
                  {visibleModels.map((option, idx) => {
                    const isConfigInvalid =
                      option.configurationStatus !==
                      LLMConfigurationStatuses.VALID;
                    let invalidMessage = "(Invalid config)";
                    if (
                      option.configurationStatus ===
                      LLMConfigurationStatuses.MISSING_ENV_SECRET
                    ) {
                      invalidMessage = "(Missing env secret)";
                    }
                    if (
                      option.configurationStatus ===
                      LLMConfigurationStatuses.MISSING_API_KEY
                    ) {
                      invalidMessage = "(Missing API Key)";
                    }

                    return (
                      <ListboxOption
                        key={idx}
                        value={`model#${models.indexOf(option)}`}
                        disabled={isConfigInvalid}
                        onClick={(e: any) =>
                          handleOptionClick(isConfigInvalid, e)
                        }
                        className=""
                      >
                        <div className="flex w-full items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <ModelLocationBadge
                              provider={option.provider}
                              apiBase={option.apiBase}
                              modelTitle={modelDisplayName(option, {
                                peers: models,
                              })}
                              origin={option.origin}
                              originName={option.originName}
                            />
                            <span
                              className="line-clamp-1 truncate"
                              style={{ fontSize: fontSize(-1) }}
                            >
                              {modelDisplayName(option, { peers: models })}
                              {providerDisplayLabel(option) && (
                                <span className="ml-2 text-[10px] text-description">
                                  {providerDisplayLabel(option)}
                                </span>
                              )}
                              {isConfigInvalid && (
                                <span className="ml-2 text-[10px] italic">
                                  {invalidMessage}
                                </span>
                              )}
                            </span>
                          </div>

                          <div className="flex-shrink-0">
                            {models.indexOf(option) === selectedIndex && (
                              <CheckIcon className="h-3 w-3" />
                            )}
                          </div>
                        </div>
                      </ListboxOption>
                    );
                  })}
                </ListboxOptions>
              </Transition>
            </>
          )}
        </div>
      </Listbox>
      {legacyModels.length > 0 && (
        <div className="mt-2 rounded-md border border-solid border-border px-2 py-2">
          <LegacyOllamaToggle legacyCount={legacyModels.length} />
        </div>
      )}
    </>
  );
};

export default ModelRoleSelector;
