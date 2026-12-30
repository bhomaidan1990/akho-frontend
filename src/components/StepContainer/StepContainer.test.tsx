import { screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithProviders } from "../../util/test/render";
import StepContainer from "./StepContainer";

vi.mock("../StyledMarkdownPreview", () => ({
  default: ({ source }: { source: string }) => <div>{source}</div>,
}));
vi.mock("../mainInput/belowMainInput/ThinkingBlockPeek", () => ({
  default: ({ content }: { content: string }) => <div>{content}</div>,
}));

it("never renders a leaked tool marker in text or reasoning", async () => {
  await renderWithProviders(
    <StepContainer
      index={0}
      isLast={false}
      item={{
        message: {
          role: "assistant",
          content: "Done.[TOOL_CALLS]tool] banana",
        },
        contextItems: [],
        reasoning: {
          text: "Thinking.[TOOL_CALLS]tool]",
          active: false,
          startAt: 1,
        },
      }}
    />,
  );
  expect(screen.getByText("Done. banana")).toBeInTheDocument();
  expect(screen.getByText("Thinking.")).toBeInTheDocument();
  expect(document.body.textContent).not.toContain("[TOOL_CALLS]");
  expect(document.body.textContent).not.toContain("tool]");
});

it("shows throughput chip only when final metrics are present", async () => {
  const view = await renderWithProviders(
    <StepContainer
      index={0}
      isLast={false}
      item={{
        message: {
          role: "assistant",
          content: "Done.",
          metrics: {
            durationMs: 2000,
            outputTokens: 84,
            throughputTokensPerSecond: 42,
            throughputBasis: "decode",
          },
        },
        contextItems: [],
      }}
    />,
  );
  expect(screen.getByTestId("throughput-chip")).toHaveTextContent(
    "42.0 tok/s (decode)",
  );
  view.unmount();
  await renderWithProviders(
    <StepContainer
      index={0}
      isLast={false}
      item={{
        message: { role: "assistant", content: "Done." },
        contextItems: [],
      }}
    />,
  );
  expect(screen.queryByTestId("throughput-chip")).toBeNull();
});
