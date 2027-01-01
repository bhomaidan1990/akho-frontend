import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { IdeMessengerContext } from "../../../context/IdeMessenger";
import { CustomProviderSection } from "./CustomProviderSection";

describe("CustomProviderSection", () => {
  it("does not default the API base to legacy Ollama", async () => {
    const messenger = {
      request: vi.fn(async () => ({ status: "success", content: [] })),
    };
    render(
      <IdeMessengerContext.Provider value={messenger as never}>
        <CustomProviderSection />
      </IdeMessengerContext.Provider>,
    );
    const input = await screen.findByLabelText(/API base URL/);
    expect(input).toHaveValue("");
    expect(input.getAttribute("placeholder")).not.toContain("11434");
  });
});
