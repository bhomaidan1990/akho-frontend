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

it("shows response metrics with throughput basis and token counts", async () => {
  await renderWithProviders(
    <StepContainer
      index={0}
      isLast={false}
      item={
        {
          message: {
            role: "assistant",
            content: "Done.",
            usage: { promptTokens: 100, completionTokens: 50 },
            metrics: {
              inputTokens: 100,
              outputTokens: 50,
              durationMs: 1200,
              decodeMs: 1000,
              throughputTokensPerSecond: 50,
              throughputBasis: "decode",
            },
          },
          contextItems: [],
        } as any
      }
    />,
  );
  const chip = screen.getByTestId("response-metrics");
  expect(chip.textContent).toContain("50.0 tok/s");
  expect(chip.textContent).not.toContain("decode");
  expect(screen.getByLabelText("50.0 tokens per second, decode basis")).toBeInTheDocument();
  expect(screen.getByLabelText("100 input tokens")).toHaveTextContent("100");
  expect(screen.getByLabelText("50 output tokens")).toHaveTextContent("50");
  expect(chip.textContent).toContain("1.2s");
});

it("shows interrupted metrics from the prompt log when the message has none", async () => {
  await renderWithProviders(
    <StepContainer
      index={0}
      isLast={true}
      item={
        {
          message: { role: "assistant", content: "Partial" },
          contextItems: [],
          promptLogs: [
            {
              prompt: "hi",
              completion: "Partial",
              modelProvider: "ollama",
              modelTitle: "m",
              usage: { promptTokens: 10, completionTokens: 5 },
              metrics: {
                inputTokens: 10,
                outputTokens: 5,
                durationMs: 500,
                throughputTokensPerSecond: 10,
                throughputBasis: "total",
              },
            },
          ],
        } as any
      }
    />,
  );
  expect(screen.getByTestId("response-metrics").textContent).toContain(
    "10.0 tok/s",
  );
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
    "42.0 tok/s",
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
  expect(screen.queryByTestId("response-metrics")).toBeNull();
});
