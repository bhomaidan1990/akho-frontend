import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { updateConfig } from "../../../redux/slices/configSlice";
import { MockIdeMessenger } from "../../../context/MockIdeMessenger";
import { renderWithProviders } from "../../../util/test/render";
import { UserSettingsSection } from "./UserSettingsSection";
import type { OrchestrationAvailability } from "@akho/contracts/subagents/orchestrationAvailability";

function backendAvailability(
  overrides: Partial<OrchestrationAvailability> = {},
): OrchestrationAvailability {
  const off = (explanation: string) => ({
    active: false,
    status: "disabled" as const,
    explanation,
  });
  return {
    researchWorkers: off("Backend: research workers off."),
    writeWorkers: off("Backend: write workers off."),
    researchPlanDecomposition: off("Backend: research decomposition off."),
    writePlanDecomposition: off("Backend: write decomposition off."),
    parallelResearchPlanSubtasks: off("Backend: parallel research off."),
    researchBatchWorkers: off("Backend: research batches off."),
    asynchronousResearchLaunch: off("Backend: async launch off."),
    runTrackingAndControl: off("Backend: run tracking off."),
    parallelWriters: off("Backend: parallel writers off."),
    hostTestExecution: off("Backend: host tests off."),
    fleet: off("Backend: fleet off."),
    researchWorkerLimit: 3,
    writerLimit: 2,
    ...overrides,
  };
}

it("exposes decomposition and parallel research settings and persists them", async () => {
  const { user, store, ideMessenger } = await renderWithProviders(
    <UserSettingsSection />,
  );
  const request = vi.spyOn(ideMessenger, "request");

  const decomposition = screen.getByRole("switch", {
    name: "Enable task decomposition",
  });
  const parallelResearch = screen.getByRole("switch", {
    name: "Run independent research-plan subtasks in parallel",
  });
  expect(decomposition).toHaveAttribute("aria-checked", "false");
  expect(parallelResearch).toHaveAttribute("aria-checked", "false");

  await user.click(decomposition);
  expect(
    store.getState().config.config.experimental?.enableDecompositionPlanning,
  ).toBe(true);
  expect(request).toHaveBeenCalledWith("config/updateSharedConfig", {
    enableDecompositionPlanning: true,
  });

  await user.click(parallelResearch);
  expect(
    store.getState().config.config.experimental?.enableParallelReadOnlyWorkers,
  ).toBe(true);
  expect(request).toHaveBeenCalledWith("config/updateSharedConfig", {
    enableParallelReadOnlyWorkers: true,
  });
  expect(decomposition).toHaveAttribute(
    "aria-describedby",
    expect.stringContaining("orchestration-status-write-plan-decomposition"),
  );
  expect(parallelResearch).toHaveAttribute(
    "aria-describedby",
    expect.stringContaining(
      "orchestration-status-parallel-plan-research orchestration-runtime-research-capacity",
    ),
  );

  await user.click(parallelResearch);
  expect(
    store.getState().config.config.experimental?.enableParallelReadOnlyWorkers,
  ).toBe(false);
  expect(request).toHaveBeenCalledWith("config/updateSharedConfig", {
    enableParallelReadOnlyWorkers: false,
  });
  await user.click(decomposition);
  expect(
    store.getState().config.config.experimental?.enableDecompositionPlanning,
  ).toBe(false);
  expect(request).toHaveBeenCalledWith("config/updateSharedConfig", {
    enableDecompositionPlanning: false,
  });
});

it("explains unavailable orchestration capabilities when prerequisites are off", async () => {
  await renderWithProviders(<UserSettingsSection />);
  expect(
    (await screen.findAllByText(/Task decomposition is off/))[0],
  ).toBeInTheDocument();
  const status = screen.getByRole("region", {
    name: "Effective orchestration state",
  });

  expect(status).toHaveTextContent("Research-plan decomposition");
  expect(status).toHaveTextContent("Task decomposition is off");
  expect(status).toHaveTextContent("Parallel research-plan subtasks");
  expect(status).toHaveTextContent("Parallel research-plan subtasks require");
  expect(status).toHaveTextContent("Parallel write scheduling");
  expect(status).toHaveTextContent("Parallel writing is off");
});

it("shows write-plan decomposition as available for a write-only configuration", async () => {
  const mockIdeMessenger = new MockIdeMessenger();
  mockIdeMessenger.responses["subagents/getOrchestrationState"] = {
    availability: backendAvailability({
      writeWorkers: {
        active: true,
        status: "enabled",
        explanation: "Backend: write workers on.",
      },
      researchPlanDecomposition: {
        active: false,
        status: "requires",
        explanation:
          "Research-plan decomposition requires read-only research workers.",
      },
      writePlanDecomposition: {
        active: true,
        status: "enabled",
        explanation:
          "Validated write plans can use isolated worktrees and the existing human Apply/Reject gate.",
      },
      researchBatchWorkers: {
        active: false,
        status: "disabled",
        explanation:
          "Regular multi-task research batches cannot start because read-only research workers are off.",
      },
    }),
    selectedModel: null,
    research: null,
    writes: null,
    unavailableReason: "No chat model is selected.",
  };
  const { store } = await renderWithProviders(<UserSettingsSection />, {
    mockIdeMessenger,
  });
  await act(async () => {
    const config = store.getState().config.config;
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseB: true,
          enableDecompositionPlanning: true,
        },
      }),
    );
  });
  expect(
    await screen.findByText(/Validated write plans can use isolated/),
  ).toBeInTheDocument();
  const status = screen.getByRole("region", {
    name: "Effective orchestration state",
  });
  const writePlan = screen.getByText("Write-plan decomposition").closest("li");
  const researchPlan = screen
    .getByText("Research-plan decomposition")
    .closest("li");

  if (!writePlan || !researchPlan) {
    throw new Error("Expected both write-plan and research-plan status rows");
  }
  expect(writePlan).toHaveTextContent("Available");
  expect(writePlan).toHaveTextContent(
    "Validated write plans can use isolated worktrees",
  );
  expect(researchPlan).toHaveTextContent("Needs prerequisite");
  expect(researchPlan).toHaveTextContent("requires read-only research workers");
  expect(status).toHaveTextContent("Host test execution");
  expect(status).toHaveTextContent("Parallel write scheduling");
  expect(
    screen.getByText(
      /Parallel write batches are capped at 2 concurrent writer/,
    ),
  ).toBeInTheDocument();
  expect(
    screen.getByText(
      /Regular multi-task research batches cannot start because read-only research workers are off/,
    ),
  ).toBeInTheDocument();
});

it("announces each effective capability independently and distinguishes serial execution from off", async () => {
  const mockIdeMessenger = new MockIdeMessenger();
  mockIdeMessenger.responses["subagents/getOrchestrationState"] = {
    availability: backendAvailability({
      parallelResearchPlanSubtasks: {
        active: false,
        status: "serial",
        explanation:
          "Parallel research-plan subtasks are off; eligible independent subtasks still run serially.",
      },
      parallelWriters: {
        active: true,
        status: "serial",
        explanation:
          "Parallel writing is enabled but the configured writer cap is 1, so each batch remains serial.",
      },
      writerLimit: 1,
    }),
    selectedModel: null,
    research: null,
    writes: null,
    unavailableReason: "No chat model is selected.",
  };
  const { store } = await renderWithProviders(<UserSettingsSection />, {
    mockIdeMessenger,
  });
  await act(async () => {
    const config = store.getState().config.config;
    store.dispatch(
      updateConfig({
        ...config,
        experimental: {
          ...config.experimental,
          enableSubagentsPhaseA: true,
          enableDecompositionPlanning: true,
          enableParallelReadOnlyWorkers: false,
          enableSubagentsPhaseB: true,
          enableSubagentsPhaseC: true,
          enableSubagentsPhaseBTestExecution: true,
          subagentsMaxWriters: 1,
        },
      }),
    );
  });
  expect(await screen.findByText(/still run serially/)).toBeInTheDocument();
  const statusList = screen.getByRole("list", {
    name: "Orchestration capability states",
  });
  const rows = statusList.querySelectorAll("li[id^=orchestration-status-]");
  expect(rows).toHaveLength(11);
  expect(screen.getByText("Fleet of agents")).toBeTruthy();
  for (const row of Array.from(rows)) {
    expect(row).not.toHaveAttribute("role");
  }

  const parallelResearch = screen
    .getByText("Parallel research-plan subtasks")
    .closest("li");
  const parallelWriters = screen
    .getByText("Parallel write scheduling")
    .closest("li");
  expect(parallelResearch).toHaveTextContent("Serial");
  expect(parallelResearch).toHaveTextContent(
    "eligible independent subtasks still run serially",
  );
  expect(parallelWriters).toHaveTextContent("Serial");
  expect(parallelWriters).toHaveTextContent("writer cap is 1");

  expect(
    screen.getByRole("switch", { name: "Enable isolated write workers" }),
  ).toHaveAttribute(
    "aria-describedby",
    expect.stringContaining(
      "orchestration-status-write-workers orchestration-status-write-plan-decomposition",
    ),
  );
  expect(
    screen.getByRole("switch", {
      name: "Allow write workers to run tests (host execution)",
    }),
  ).toHaveAttribute("aria-describedby", "orchestration-status-host-tests");
  expect(
    screen.getByRole("switch", {
      name: "Enable async research, run tracking, and parallel writers",
    }),
  ).toHaveAttribute(
    "aria-describedby",
    expect.stringContaining(
      "orchestration-status-async-research orchestration-status-run-tracking",
    ),
  );
});

it("keeps web search out of the user settings page", async () => {
  await renderWithProviders(<UserSettingsSection />);
  expect(screen.getByText("Show Session Tabs")).toBeInTheDocument();
  expect(screen.queryByText(/Web Search/i)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("option", { name: /DDGS/ }),
  ).not.toBeInTheDocument();
});

it("tool output compression is on by default and saves turning it off and on", async () => {
  const { user, store, ideMessenger } = await renderWithProviders(
    <UserSettingsSection />,
  );
  const post = vi.spyOn(ideMessenger, "post");
  const toggle = screen.getByRole("switch", { name: "Compress Tool Outputs" });
  expect(toggle).toHaveAttribute("aria-checked", "true");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(
    store.getState().config.config.experimental?.toolOutputCompression,
  ).toEqual({ enabled: false });
  expect(post).toHaveBeenLastCalledWith("config/updateSharedConfig", {
    enableToolOutputCompression: false,
  });
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(post).toHaveBeenLastCalledWith("config/updateSharedConfig", {
    enableToolOutputCompression: true,
  });
});

it("keeps the skill catalog off until the user turns it on", async () => {
  const { user, store, ideMessenger } = await renderWithProviders(
    <UserSettingsSection />,
  );
  const post = vi.spyOn(ideMessenger, "post");
  const toggle = screen.getByRole("switch", { name: "Search Skill Catalog" });
  expect(toggle).toHaveAttribute("aria-checked", "false");
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-checked", "true");
  expect(store.getState().config.config.experimental?.enableSkillCatalog).toBe(
    true,
  );
  expect(post).toHaveBeenLastCalledWith("config/updateSharedConfig", {
    enableSkillCatalog: true,
  });
});

it("turns auto-compact off and changes when it runs", async () => {
  const { user, ideMessenger } = await renderWithProviders(
    <UserSettingsSection />,
  );
  const post = vi.spyOn(ideMessenger, "post");
  await user.click(screen.getByRole("button", { name: "80%" }));
  await user.click(await screen.findByRole("option", { name: "90%" }));
  expect(post).toHaveBeenLastCalledWith("config/updateSharedConfig", {
    autoCompactThresholdPercent: 90,
  });
  await user.click(screen.getByRole("switch", { name: "Auto-compact" }));
  expect(post).toHaveBeenLastCalledWith("config/updateSharedConfig", {
    autoCompactEnabled: false,
  });
  expect(screen.getByRole("button", { name: "90%" })).toBeDisabled();
});

it("complex requests preference saves globally, legacy off defaults to Ask", async () => {
  const { user, store, ideMessenger } = await renderWithProviders(
    <UserSettingsSection />,
  );
  const post = vi.spyOn(ideMessenger, "post");
  await act(async () => {
    const config = store.getState().config.config;
    store.dispatch(
      updateConfig({ ...config, ui: { ...config.ui, suggestPlan: false } }),
    );
  });
  await user.click(screen.getByText("Show Experimental Settings"));
  await user.click(screen.getByRole("button", { name: "Ask" }));
  await user.click(await screen.findByRole("option", { name: "Always" }));
  expect(post).toHaveBeenLastCalledWith("config/updateSharedConfig", {
    planSwitchPreference: "always",
    suggestPlan: true,
  });
  expect(store.getState().config.config.ui?.planSwitchPreference).toBe(
    "always",
  );
});

it("displays selected-model origin and effective capacities returned by dispatch policy", async () => {
  const mockIdeMessenger = new MockIdeMessenger();
  const remoteCapacity = {
    schemaVersion: 1 as const,
    kind: "model-host" as const,
    poolKey: "model-host:ssh:remote-host",
    origin: "ssh" as const,
    providerId: "self-hosted",
    capacity: 2,
    status: "trusted" as const,
    reasons: ["Capacity from fresh provider or host limits."],
    source: "provider-api",
    explanation:
      "Capacity 2 for model-host:ssh:remote-host (trusted, source provider-api): Capacity from fresh provider or host limits.",
  };
  mockIdeMessenger.responses["subagents/getOrchestrationState"] = {
    availability: backendAvailability(),
    selectedModel: {
      title: "Remote Ollama",
      origin: "ssh",
    },
    research: {
      configuredLimit: 3,
      effectiveConcurrency: 2,
      capacity: remoteCapacity,
      explanation:
        "Effective research concurrency: 2 of 3. " + remoteCapacity.explanation,
    },
    writes: {
      configuredLimit: 2,
      effectiveConcurrency: 2,
      capacity: remoteCapacity,
      explanation:
        "Effective write concurrency: 2 of 2. " + remoteCapacity.explanation,
    },
  };

  await renderWithProviders(<UserSettingsSection />, {
    mockIdeMessenger,
  });

  expect(
    await screen.findByText("Remote Ollama · origin ssh"),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Effective research concurrency: 2 of 3/),
  ).toBeInTheDocument();
  expect(
    screen.getByText(/Effective write concurrency: 2 of 2/),
  ).toBeInTheDocument();
  expect(screen.getAllByText(/model-host:ssh:remote-host/).length).toBe(2);
  expect(
    screen.getByRole("switch", { name: "Enable read-only research workers" }),
  ).toHaveAttribute(
    "aria-describedby",
    expect.stringContaining("orchestration-runtime-research-capacity"),
  );
});

it("shows Subagents without Experimental, renders backend state, saves caps, and refreshes", async () => {
  const mockIdeMessenger = new MockIdeMessenger();
  mockIdeMessenger.responses["subagents/getOrchestrationState"] = {
    availability: backendAvailability({
      researchWorkers: {
        active: true,
        status: "enabled",
        explanation: "Backend sentinel: research ready.",
      },
    }),
    selectedModel: null,
    research: null,
    writes: null,
    unavailableReason: "No chat model is selected.",
  };
  const { user, store, ideMessenger } = await renderWithProviders(
    <UserSettingsSection />,
    { mockIdeMessenger },
  );

  expect(screen.getByText("Subagents")).toBeInTheDocument();
  expect(
    screen.getByRole("switch", { name: "Enable read-only research workers" }),
  ).toHaveAttribute("aria-checked", "false");
  expect(
    screen.getByRole("switch", {
      name: "Allow write workers to run tests (host execution)",
    }),
  ).toHaveAttribute("aria-checked", "false");
  const researchRow = (await screen.findByText(/Backend sentinel/)).closest(
    "li",
  );
  expect(researchRow).toHaveTextContent("Available");

  const request = vi.spyOn(ideMessenger, "request");
  const workersRoot = screen
    .getByText("Maximum research workers")
    .closest("div")?.parentElement;
  if (!workersRoot) {
    throw new Error("Expected maximum research workers setting");
  }
  await user.click(within(workersRoot).getByRole("button"));
  await user.click(await screen.findByRole("option", { name: "2" }));
  expect(store.getState().config.config.experimental?.subagentsMaxWorkers).toBe(
    2,
  );
  expect(request).toHaveBeenCalledWith("config/updateSharedConfig", {
    subagentsMaxWorkers: 2,
  });
  await waitFor(() =>
    expect(request).toHaveBeenCalledWith(
      "subagents/getOrchestrationState",
      undefined,
    ),
  );

  const writersRoot = screen
    .getByText("Maximum write workers")
    .closest("div")?.parentElement;
  if (!writersRoot) {
    throw new Error("Expected maximum write workers setting");
  }
  await user.click(within(writersRoot).getByRole("button"));
  await user.click(await screen.findByRole("option", { name: "3" }));
  expect(store.getState().config.config.experimental?.subagentsMaxWriters).toBe(
    3,
  );
  expect(request).toHaveBeenCalledWith("config/updateSharedConfig", {
    subagentsMaxWriters: 3,
  });
});

it("keeps autocomplete execution settings in the editor, not frontend", async () => {
  await renderWithProviders(<UserSettingsSection />);
  expect(
    screen.queryByText("Multiline Autocompletions"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Autocomplete Timeout (ms)"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Autocomplete Debounce (ms)"),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByText("Disable autocomplete in files"),
  ).not.toBeInTheDocument();
});
