import { configureStore } from "@reduxjs/toolkit";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Provider } from "react-redux";
import { describe, expect, it, vi } from "vitest";
import sessionReducer, {
  newSession,
  pushUserNotice,
  setPlan,
  setUserNotice,
} from "../redux/slices/sessionSlice";
import { IdeMessengerContext } from "../context/IdeMessenger";
import { MockIdeMessenger } from "../context/MockIdeMessenger";
import UserNotice from "./UserNotice";

describe("UserNotice", () => {
  it("shows a calm visible notice with collapsed details and View logs action", () => {
    const store = configureStore({ reducer: { session: sessionReducer } });
    (window as unknown as Record<string, unknown>).desktopShowLogs = vi.fn();
    store.dispatch(
      setUserNotice({
        level: "error",
        message:
          "Could not generate a title. The title fell back to your first message.",
        details:
          "The model hit its output limit before producing any reply (done_reason: length).",
      }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    expect(screen.getByTestId("user-notice")).toBeTruthy();
    expect(screen.getByText(/Could not generate a title/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "View logs" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy details" })).toBeTruthy();
    expect(screen.queryByText(/done_reason: length/)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Expand notification" }),
    );
    expect(screen.getByText(/done_reason: length/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close notification" }));
    expect(screen.queryByTestId("user-notice")).toBeNull();
  });

  it("lets the user copy an error that has no separate details", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(setUserNotice({ level: "error", message: "It broke" }));
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));
    expect(writeText).toHaveBeenCalledWith("It broke");
  });

  it("shows no empty or no-op buttons and a red close", () => {
    delete (window as unknown as Record<string, unknown>).desktopShowLogs;
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      pushUserNotice({
        id: "empty-actions",
        level: "action",
        title: "Choose",
        message: "Pick one.",
        actions: [
          { id: "blank", label: "  " },
          { id: "ok", label: "OK" },
        ],
      }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    expect(
      screen.queryByRole("button", { name: "Expand notification" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "OK" })).toBeTruthy();
    expect(
      screen
        .getAllByRole("button")
        .every((button) => (button.textContent ?? "").trim().length > 0),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "Close notification" }).className,
    ).toContain("text-red-500");
    expect(screen.queryByRole("button", { name: "View logs" })).toBeNull();
  });

  it("offers no copy button for an info notice", () => {
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(setUserNotice({ level: "info", message: "Done" }));
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    expect(screen.queryByRole("button", { name: "Copy details" })).toBeNull();
  });

  it("reports clipboard copy failure instead of rejecting", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
    });
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      setUserNotice({ level: "error", message: "Notice", details: "Details" }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy details" }));
    expect(
      await screen.findByRole("button", { name: "Copy failed" }),
    ).toBeTruthy();
  });

  it("renders gentle plan success card and auto-dismisses, hover pauses", () => {
    (window as unknown as Record<string, unknown>).desktopShowLogs = vi.fn();
    vi.useFakeTimers();
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      setUserNotice({
        kind: "plan-success",
        level: "info",
        title: "Plan completed \u00b7 2 of 2 tasks validated",
        progressDone: 2,
        progressTotal: 2,
        message:
          "Each task ran in a fresh session, final validation passed. Final checkboxes are in PLAN.md.",
      }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    expect(screen.getByTestId("plan-notice-card")).toBeTruthy();
    expect(screen.getByText(/2 of 2 tasks validated/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "View logs" })).toBeTruthy();
    fireEvent.mouseEnter(screen.getByTestId("plan-notice-card"));
    act(() => vi.advanceTimersByTime(10000));
    expect(screen.getByTestId("plan-notice-card")).toBeTruthy();
    fireEvent.mouseLeave(screen.getByTestId("plan-notice-card"));
    act(() => vi.advanceTimersByTime(7000));
    expect(screen.queryByTestId("plan-notice-card")).toBeNull();
    vi.useRealTimers();
  });

  it("renders plan failure card with cause and Resume, no auto-dismiss", () => {
    vi.useFakeTimers();
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      setUserNotice({
        kind: "plan-failure",
        title: "Plan stopped at task 1 of 2",
        progressDone: 0,
        progressTotal: 2,
        message: "Cause: approval timed out.",
      }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    expect(screen.getByText(/approval timed out/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    act(() => vi.advanceTimersByTime(20000));
    expect(screen.getByTestId("plan-notice-card")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Close notification"));
    expect(screen.queryByTestId("plan-notice-card")).toBeNull();
    vi.useRealTimers();
  });

  it("plan failure card fits small viewports, scrolls body, keeps Resume and red close visible", () => {
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      setPlan({
        id: "plan-1",
        title: "Review",
        objective: "Review",
        summary: "Review",
        tasks: [],
        risks: [],
        testStrategy: [],
        status: "in_progress",
        createdAt: 1,
        updatedAt: 1,
        markdownPath: "PLAN.md",
      } as any),
    );
    store.dispatch(
      setUserNotice({
        kind: "plan-failure",
        title: "Plan partially completed \u00b7 3 of 4 tasks completed",
        progressDone: 3,
        progressTotal: 4,
        message:
          "Synthesis completed from verified evidence and disclosed the blocker.",
        details:
          "Review docs: Qwen VRAM allocation failed with 503. " +
          "Long blocker detail. ".repeat(80),
      }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    const card = screen.getByTestId("plan-notice-card");
    expect(card.className).toContain("max-h-[min(40dvh,calc(100dvh-24px))]");
    expect(card.className).toContain("min-h-0");
    const body = screen.getByTestId("plan-notice-body");
    expect(body.className).toContain("overflow-y-auto");
    expect(body.className).toContain("min-h-0");
    const actions = screen.getByTestId("plan-notice-actions");
    expect(actions.className).toContain("shrink-0");
    expect(actions.className).toContain("relative");
    expect(actions.className).toContain("z-10");
    expect(screen.getByRole("button", { name: "Resume" }).className).toContain(
      "h-9",
    );
    expect(
      screen.getByRole("button", { name: "Open PLAN.md" }).className,
    ).toContain("h-9");
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Close notification" }).className,
    ).toContain("text-red-500");
    expect(screen.queryByText(/Long blocker detail/)).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Expand notification" }),
    );
    expect(screen.getByText(/Long blocker detail/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Collapse notification" }),
    );
    expect(screen.queryByText(/Long blocker detail/)).toBeNull();
  });

  it("restored partial Resume disables on click and cannot double dispatch", () => {
    const request = vi.fn(() => new Promise(() => {}));
    const ideMessenger = { request, post: vi.fn() };
    const store = configureStore({
      reducer: { session: sessionReducer },
      middleware: (getDefaultMiddleware) =>
        getDefaultMiddleware({
          serializableCheck: false,
          thunk: { extraArgument: { ideMessenger } },
        }),
    });
    const tasks = [
      {
        id: "task-1",
        title: "Review frontend with file evidence",
        description: "Review frontend.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified frontend.",
      },
      {
        id: "task-2",
        title: "Review backend with file evidence",
        description: "Review backend.",
        files: [],
        status: "completed",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "Verified backend.",
      },
      {
        id: "task-3",
        title: "Review docs with file evidence",
        description: "Review docs.",
        files: [],
        status: "blocked",
        execution: "research",
        attempts: 1,
        dispatchId: "run-old",
        result: "No evidence located",
      },
      {
        id: "task-4",
        title: "Cross-review, challenge, and synthesize findings",
        description: "Synthesize findings.",
        files: [],
        status: "completed",
        execution: "agent",
        dependencies: ["task-1", "task-2", "task-3"],
        result: "Synthesized with docs blocker.",
      },
    ];
    store.dispatch(
      newSession({
        sessionId: "reloaded-session",
        title: "Coordinator fleet plan",
        workspaceDirectory: "/workspace",
        history: [],
        plan: {
          id: "30913c1c",
          title: "Coordinator fleet plan",
          objective: "Review frontend, backend, docs separately, do not edit.",
          summary: "Collective decomposition.",
          originalRequest:
            "Review frontend, backend, docs separately, do not edit.",
          status: "in_progress",
          createdAt: 1,
          updatedAt: 1,
          risks: [],
          testStrategy: [],
          markdownPath: "/workspace/.continue/plans/30913c1c/PLAN.md",
          tasks,
        },
      } as any),
    );
    render(
      <Provider store={store}>
        <IdeMessengerContext.Provider value={ideMessenger as any}>
          <UserNotice />
        </IdeMessengerContext.Provider>
      </Provider>,
    );
    expect(screen.getByText(/Plan partially completed/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    const resuming = screen.getByRole("button", { name: "Resuming" });
    expect((resuming as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("plan-notice-card")).toBeTruthy();
    const callsAfterFirstClick = request.mock.calls.length;
    expect(callsAfterFirstClick).toBeGreaterThan(0);
    fireEvent.click(resuming);
    expect(request.mock.calls.length).toBe(callsAfterFirstClick);
  });

  it("plan failure Resume and Open PLAN.md use paired AA colors", () => {
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      setPlan({
        id: "plan-1",
        title: "Review",
        objective: "Review",
        summary: "Review",
        tasks: [],
        risks: [],
        testStrategy: [],
        status: "in_progress",
        createdAt: 1,
        updatedAt: 1,
        markdownPath: "PLAN.md",
      } as any),
    );
    store.dispatch(
      setUserNotice({
        kind: "plan-failure",
        title: "Plan stopped at task 4 of 4",
        progressDone: 3,
        progressTotal: 4,
        message: "Synthesis blocked.",
      }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    // Solid paired colors, not indigo text on the dark card (axe 4.46:1).
    expect(screen.getByRole("button", { name: "Resume" }).className).toContain(
      "bg-indigo-700",
    );
    expect(screen.getByRole("button", { name: "Resume" }).className).toContain(
      "text-white",
    );
    expect(
      screen.getByRole("button", { name: "Open PLAN.md" }).className,
    ).toContain("bg-indigo-100");
    expect(
      screen.getByRole("button", { name: "Open PLAN.md" }).className,
    ).toContain("text-indigo-800");
  });
});

describe("UserNotice layout and focus", () => {
  it("reserves layout, preserves input focus, and dismiss persists for the session", () => {
    localStorage.clear();
    sessionStorage.clear();
    const store = configureStore({ reducer: { session: sessionReducer } });
    render(
      <Provider store={store}>
        <div>
          <input aria-label="Chat input" />
          <UserNotice />
        </div>
      </Provider>,
    );
    const input = screen.getByLabelText("Chat input");
    input.focus();
    expect(document.activeElement).toBe(input);
    act(() => {
      store.dispatch(
        setUserNotice({
          level: "warning",
          message: "Complexity assessment invalid example.",
        }),
      );
    });
    const center = screen.getByTestId("notification-center");
    expect(center.className).not.toContain("fixed");
    expect(center.className).not.toContain("bottom-24");
    expect(document.activeElement).toBe(input);
    const close = screen.getByRole("button", { name: "Close notification" });
    expect(fireEvent.mouseDown(close)).toBe(false);
    fireEvent.click(close);
    expect(screen.queryByTestId("user-notice")).toBeNull();
    expect(document.activeElement).toBe(input);
    act(() => {
      store.dispatch(
        setUserNotice({
          level: "warning",
          message: "Complexity assessment invalid example.",
        }),
      );
    });
    expect(screen.queryByTestId("user-notice")).toBeNull();
    expect(document.activeElement).toBe(input);
  });
});

describe("UserNotice acknowledgement lifecycle", () => {
  it("auto-dismisses an info notice and persists acknowledgement", () => {
    vi.useFakeTimers();
    localStorage.clear();
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      setUserNotice({ id: "event-1", level: "info", message: "Recovered" }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    expect(screen.getByTestId("user-notice")).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(screen.queryByTestId("user-notice")).toBeNull();
    expect(localStorage.getItem("continue.acknowledgedNoticeIds")).toContain(
      "event-1",
    );
    vi.useRealTimers();
  });

  it("never re-shows an acknowledged notice after relaunch", () => {
    localStorage.setItem(
      "continue.acknowledgedNoticeIds",
      JSON.stringify(["event-1"]),
    );
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      setUserNotice({ id: "event-1", level: "info", message: "Recovered" }),
    );
    render(
      <Provider store={store}>
        <UserNotice />
      </Provider>,
    );
    expect(screen.queryByTestId("user-notice")).toBeNull();
  });
  it("stacks max 3 cards, dedupes repeats, action replies in-app", () => {
    const post = vi.fn();
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      pushUserNotice({
        id: "trust-1",
        level: "action",
        title: "Start GitHub MCP?",
        message: "This workspace defines github. It has not started yet.",
        meta: "api.githubcopilot.com - Remote server",
        dedupeKey: "mcp-trust:github",
        actions: [
          { id: "not-now", label: "Not now" },
          { id: "trust", label: "Trust and start", style: "primary" },
        ],
      }),
    );
    store.dispatch(
      pushUserNotice({
        id: "ok-1",
        level: "success",
        title: "GitHub MCP connected",
        message: "156 tools available.",
        progress: 1,
        dedupeKey: "mcp:github",
      }),
    );
    store.dispatch(
      pushUserNotice({
        id: "ok-2",
        level: "success",
        title: "GitHub MCP connected",
        message: "156 tools available.",
        progress: 1,
        dedupeKey: "mcp:github",
      }),
    );
    for (let i = 0; i < 4; i++) {
      store.dispatch(pushUserNotice({ level: "info", message: `Info ${i}` }));
    }
    render(
      <Provider store={store}>
        <IdeMessengerContext.Provider value={{ post } as never}>
          <UserNotice />
        </IdeMessengerContext.Provider>
      </Provider>,
    );
    expect(screen.getAllByTestId("user-notice")).toHaveLength(3);
    expect(screen.getByText("Start GitHub MCP?")).toBeTruthy();
    screen
      .getAllByRole("button", { name: "Expand notification" })
      .forEach((b) => fireEvent.click(b));
    expect(screen.getByText(/156 tools/)).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Trust and start" }));
    expect(post).toHaveBeenCalledWith("host/noticeAction", {
      noticeId: "trust-1",
      actionId: "trust",
    });
  });

  it("does not auto-dismiss informational action cards by the passive notice timeout", () => {
    const post = vi.fn();
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      pushUserNotice({
        id: "pairing-info",
        level: "info",
        message: "Compare the pairing code.",
        actions: [{ id: "cancel", label: "Cancel pairing" }],
      }),
    );

    vi.useFakeTimers();
    try {
      render(
        <Provider store={store}>
          <IdeMessengerContext.Provider value={{ post } as never}>
            <UserNotice />
          </IdeMessengerContext.Provider>
        </Provider>,
      );

      act(() => vi.advanceTimersByTime(6000));

      expect(screen.getByTestId("user-notice")).toBeTruthy();
      expect(post).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves an informational action card when its auto-dismiss timer expires", () => {
    const post = vi.fn();
    const store = configureStore({ reducer: { session: sessionReducer } });
    store.dispatch(
      pushUserNotice({
        id: "info-action",
        level: "info",
        message: "The operation completed.",
        autoDismissMs: 20,
        actions: [{ id: "ok", label: "OK" }],
      }),
    );

    vi.useFakeTimers();
    try {
      render(
        <Provider store={store}>
          <IdeMessengerContext.Provider value={{ post } as never}>
            <UserNotice />
          </IdeMessengerContext.Provider>
        </Provider>,
      );

      act(() => vi.advanceTimersByTime(20));

      expect(post).toHaveBeenCalledWith("host/noticeAction", {
        noticeId: "info-action",
        actionId: "dismiss",
      });
      expect(screen.queryByTestId("user-notice")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("UserNotice plan delete and open", () => {
  it("partial card shows Delete plan, Open errors inline, confirm deletes and clears session", async () => {
    const messenger = new MockIdeMessenger();
    const removed: string[] = [];
    messenger.responseHandlers["fileExists"] = async () => true;
    messenger.responseHandlers["openFile"] = async () => {
      throw new Error("editor refused");
    };
    messenger.responseHandlers["deleteManagedPlanFile"] = async ({ path }) => {
      removed.push(path);
    };
    messenger.responseHandlers["history/save"] = async () => undefined;
    const store = configureStore({
      reducer: { session: sessionReducer },
      middleware: (getDefaultMiddleware) =>
        getDefaultMiddleware({
          serializableCheck: false,
          thunk: { extraArgument: { ideMessenger: messenger } },
        }),
    });
    store.dispatch(
      newSession({
        sessionId: "partial-session",
        title: "Partial plan",
        workspaceDirectory: "/workspace",
        history: [],
        plan: {
          id: "plan-1",
          title: "Rename port",
          objective: "Rename it",
          summary: "Edit the file",
          status: "partial",
          createdAt: 1,
          updatedAt: 1,
          risks: [],
          testStrategy: [],
          markdownPath: "/workspace/.continue/plans/plan-1/PLAN.md",
          tasks: [
            {
              id: "task-1",
              title: "Docs",
              description: "Docs",
              files: [],
              status: "completed",
            },
            {
              id: "task-2",
              title: "Verify",
              description: "Verify",
              files: [],
              status: "in_progress",
            },
            {
              id: "task-3",
              title: "Synthesize",
              description: "Synthesize",
              files: [],
              status: "blocked",
            },
          ],
        },
      } as any),
    );
    store.dispatch(
      setUserNotice({
        kind: "plan-failure",
        title: "Plan partially completed",
        progressDone: 1,
        progressTotal: 3,
        message:
          "Synthesis completed from verified evidence and disclosed the blocker.",
        details: "Verify blocked.",
      }),
    );
    render(
      <Provider store={store}>
        <IdeMessengerContext.Provider value={messenger as any}>
          <UserNotice />
        </IdeMessengerContext.Provider>
      </Provider>,
    );
    const deleteButton = screen.getByRole("button", {
      name: "Delete plan Rename port",
    });
    expect((deleteButton as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Expand notification" }),
    );
    expect(
      screen.getByRole("button", { name: "Delete plan Rename port" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open PLAN.md" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not open PLAN.md",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("editor refused");
    expect(screen.getByRole("button", { name: "Resume" })).toBeTruthy();
    fireEvent.click(deleteButton);
    expect(removed).toEqual([]);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm delete plan" }),
    );
    await waitFor(() => expect(store.getState().session.plan).toBeUndefined());
    expect(removed).toEqual(["/workspace/.continue/plans/plan-1/PLAN.md"]);
  });
});
