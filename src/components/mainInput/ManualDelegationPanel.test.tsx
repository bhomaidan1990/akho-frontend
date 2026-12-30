import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { serializeTool } from "@akho/contracts/tools";
import {
  delegateResearchTool,
  delegateWriteTool,
} from "@akho/contracts/tools/definitions";
import { Provider } from "react-redux";
import { describe, expect, it, vi } from "vitest";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import { RootState } from "../../redux/store";
import { ManualDelegationControl } from "./ManualDelegationPanel";

function renderControl() {
  const empty = getEmptyRootState();
  const state: RootState = {
    ...empty,
    config: {
      ...empty.config,
      config: {
        ...empty.config.config,
        tools: [
          serializeTool(delegateResearchTool),
          serializeTool(delegateWriteTool),
        ],
        selectedModelByRole: {
          ...empty.config.config.selectedModelByRole,
          chat: {
            title: "Test model",
            model: "test",
            provider: "ollama",
            underlyingProviderName: "ollama",
          } as RootState["config"]["config"]["selectedModelByRole"]["chat"],
        },
      },
    },
  };
  const store = createMockStore(state);
  const request = vi.spyOn(store.mockIdeMessenger, "request");
  const parentClick = vi.fn();
  render(
    <Provider store={store as never}>
      <div onClick={parentClick}>
        <ManualDelegationControl />
      </div>
    </Provider>,
  );
  return { store, request, parentClick };
}

describe("ManualDelegationControl", () => {
  it("opens from the composer entry point and validates before dispatch", async () => {
    const { request, parentClick } = renderControl();
    fireEvent.click(screen.getByTestId("manual-delegation-button"));
    expect(screen.getByTestId("manual-delegation-panel")).toBeTruthy();
    expect(parentClick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("manual-delegation-launch"));
    expect(
      await screen.findByTestId("manual-delegation-errors"),
    ).toHaveTextContent("Objective must be");
    expect(request.mock.calls.map(([type]) => type)).not.toContain(
      "tools/call",
    );
  });

  it("launches a research worker from the form", async () => {
    const { store, request } = renderControl();
    fireEvent.click(screen.getByTestId("manual-delegation-button"));
    fireEvent.change(screen.getByTestId("manual-delegation-objective"), {
      target: { value: "Trace launch path" },
    });
    fireEvent.change(screen.getByTestId("manual-delegation-instructions"), {
      target: { value: "Find the launch path with evidence." },
    });
    fireEvent.change(screen.getByTestId("manual-delegation-files"), {
      target: { value: "src/components/mainInput/InputToolbar.tsx" },
    });
    fireEvent.change(screen.getByTestId("manual-delegation-acceptance"), {
      target: { value: "Path is cited." },
    });
    fireEvent.click(screen.getByTestId("manual-delegation-launch"));
    await waitFor(() =>
      expect(screen.queryByTestId("manual-delegation-panel")).toBeNull(),
    );
    const call = (store.getState() as RootState).session.history
      .at(-1)
      ?.toolCallStates?.at(0);
    expect(call?.toolCall.function.name).toBe("delegate_research");
    expect(call?.status).toBe("done");
    expect(request.mock.calls.map(([type]) => type)).toContain("tools/call");
  });
});
