import { fireEvent, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProvider } from "../context/Auth";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { createMockStore } from "../util/test/mockStore";
import { AddModelForm } from "./AddModelForm";

function renderForm() {
  const { mockIdeMessenger: _messenger, ...store } = createMockStore({});
  const ideMessenger = {
    post: vi.fn(),
    respond: vi.fn(),
    request: vi.fn(async () => ({ status: "error", error: "none" })),
    streamRequest: vi.fn(),
    llmStreamChat: vi.fn(),
    ide: {},
  } as any;
  render(
    <Provider store={store}>
      <IdeMessengerContext.Provider value={ideMessenger}>
        <AuthProvider>
          <AddModelForm onDone={() => {}} />
        </AuthProvider>
      </IdeMessengerContext.Provider>
    </Provider>,
  );
}

describe("AddModelForm legacy provider gating", () => {
  beforeEach(() => window.localStorage.clear());

  it("hides Ollama by default and shows it only after explicit legacy toggle", () => {
    renderForm();
    expect(screen.getByText("LlamaRack / llama.cpp")).toBeInTheDocument();
    const providerButton = screen.getAllByRole("button")[0];
    fireEvent.click(providerButton);
    expect(
      screen.queryByText("Ollama (legacy, deprecated)"),
    ).not.toBeInTheDocument();
    fireEvent.click(providerButton);
    fireEvent.click(
      screen.getByRole("switch", { name: "Show legacy Ollama models" }),
    );
    fireEvent.click(providerButton);
    expect(screen.getByText("Ollama (legacy, deprecated)")).toBeInTheDocument();
  });
});
