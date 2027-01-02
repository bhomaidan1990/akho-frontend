import { act, render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { afterEach, expect, it, vi } from "vitest";
import { newSession } from "../redux/slices/sessionSlice";
import { createMockStore } from "../util/test/mockStore";
import { AgentActivityBar } from "./AgentActivityBar";

const history = (status: string) =>
  [
    { message: { role: "user", content: "Run it" }, contextItems: [] },
    {
      message: { role: "assistant", content: "" },
      contextItems: [],
      toolCallStates: [
        {
          toolCallId: "call",
          toolCall: {
            id: "call",
            type: "function",
            function: { name: "run_terminal_command", arguments: "{}" },
          },
          status,
          parsedArgs: { command: "pwd" },
        },
      ],
    },
  ] as any;

afterEach(() => vi.useRealTimers());

it("pauses the prompt timer while waiting for approval and resumes after", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-30T14:00:00Z"));
  const store = createMockStore();
  const dispatch = store.dispatch as any;
  dispatch(
    newSession({
      sessionId: "a",
      title: "Chat",
      workspaceDirectory: "",
      history: history("calling"),
      mode: "agent",
    } as any),
  );
  render(
    <Provider store={store}>
      <AgentActivityBar waitingForModel={false} />
    </Provider>,
  );
  act(() => vi.advanceTimersByTime(5000));
  expect(screen.getByTestId("prompt-timer")).toHaveTextContent("0:05");

  act(() => {
    dispatch(
      newSession({
        sessionId: "a",
        title: "Chat",
        workspaceDirectory: "",
        history: history("generated"),
        mode: "agent",
      } as any),
    );
  });
  const paused = screen.getByTestId("prompt-timer");
  expect(paused).toHaveAttribute("data-paused", "true");
  expect(paused.className).toContain("text-[#e8b34b]");
  expect(paused.getAttribute("title")).toContain(
    "Paused, waiting for your approval",
  );
  act(() => vi.advanceTimersByTime(30000));
  expect(screen.getByTestId("prompt-timer")).toHaveTextContent("0:05");

  act(() => {
    dispatch(
      newSession({
        sessionId: "a",
        title: "Chat",
        workspaceDirectory: "",
        history: history("calling"),
        mode: "agent",
      } as any),
    );
  });
  act(() => vi.advanceTimersByTime(2000));
  expect(screen.getByTestId("prompt-timer")).toHaveTextContent("0:07");
  expect(screen.getByTestId("prompt-timer")).toHaveAttribute(
    "data-paused",
    "false",
  );
});
