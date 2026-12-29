import { render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import registry from "../../../design/registry.json";
import { AuthProvider } from "../../context/Auth";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import InputToolbar from "./InputToolbar";

const entry = registry.entries.find(
  (e) => e.designId === "chat.composer.submit.running",
)!;

function setup(running: boolean, draft: string, queuedCount = 0) {
  const empty = getEmptyRootState();
  const { mockIdeMessenger: _messenger, ...store } = createMockStore({
    session: {
      ...empty.session,
      isStreaming: running,
      composerDraft: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: draft ? [{ type: "text", text: draft }] : [],
          },
        ],
      } as any,
    },
  });
  render(
    <MemoryRouter>
      <Provider store={store}>
        <AuthProvider>
        <InputToolbar
          activeKey={null}
          isMainInput
          queuedCount={queuedCount}
          onEnter={() => {}}
        />
        </AuthProvider>
      </Provider>
    </MemoryRouter>,
  );
  return screen.getByTestId("submit-input-button");
}

describe("chat.composer.submit.running design conformance", () => {
  it("registry maps the slice to the Penpot board and this component", () => {
    expect(entry.classification).toBe("as-built/reference");
    expect(entry.penpot.boardName).toContain("C02");
    expect(entry.component).toBe(
      "src/components/mainInput/InputToolbar.tsx",
    );
    expect(entry.geometry.submitPill.height).toBe(32);
    expect(entry.tokens.primary).toBe("#159a72");
  });

  it("running state shows Queue with count badge, matching C02", () => {
    const button = setup(true, "follow up", 2);
    expect(button).toHaveAttribute("aria-label", "Queue follow-up");
    expect(button).toHaveAttribute("data-mode", "queue");
    expect(button).toHaveTextContent("Queue");
    expect(screen.getByTestId("queue-count-badge")).toHaveTextContent("2");
    expect(button.className).toContain("h-8");
    expect(button.className).toContain("min-w-[92px]");
    expect(button.className).toContain("rounded-full");
    expect(button.className).toContain("bg-[#159a72]");
    expect(button).not.toBeDisabled();
  });

  it("idle state shows Send, empty draft disables submit", () => {
    const button = setup(false, "");
    expect(button).toHaveAttribute("aria-label", "Send");
    expect(button).toHaveAttribute("data-mode", "send");
    expect(button).toHaveTextContent("Send");
    expect(button).toBeDisabled();
  });
});
