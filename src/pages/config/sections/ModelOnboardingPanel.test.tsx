import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ModelOnboardingPanel } from "./ModelOnboardingPanel";
import {
  canStartDownload,
  detailsLines,
  inspectWarning,
} from "./modelOnboarding";

vi.mock("../../../config", () => ({
  loadRuntimeConfig: async () => ({ backendUrl: "http://backend" }),
}));

const unsupported = {
  supported: false,
  fileName: "lfm3.gguf",
  warnings: [],
  error: {
    code: "unsupported_runtime_build",
    message:
      "This model requires llama.cpp b11960+ but the target runtime is b10853.",
    recovery: "Update the target runtime, then inspect again.",
    requiredLlamaCppBuild: 11960,
    currentLlamaCppBuild: 10853,
  },
};

describe("model onboarding panel logic", () => {
  it("warns unsupported before download and blocks start", () => {
    expect(inspectWarning(unsupported)).toMatch(/Unsupported before download/);
    expect(inspectWarning(unsupported)).toMatch(/b11960/);
    expect(inspectWarning(unsupported)).toMatch(/b10853/);
    expect(canStartDownload(unsupported)).toBe(false);
    expect(
      canStartDownload({ supported: true, fileName: "m.gguf", warnings: [] }),
    ).toBe(true);
    expect(
      canStartDownload(
        { supported: true, fileName: "m.gguf", warnings: [] },
        false,
      ),
    ).toBe(false);
  });

  it("details lines carry failed reason and recovery", () => {
    const lines = detailsLines({
      id: "1",
      slug: "lfm3-vl-2b",
      endpointId: "local",
      state: "failed",
      downloadedBytes: 10,
      totalBytes: 100,
      resumeOffset: 10,
      error: {
        code: "x",
        message: "checksum mismatch",
        recovery: "Retry resumes",
      },
    });
    expect(lines.join("\n")).toMatch(/lfm3-vl-2b/);
    expect(lines.join("\n")).toMatch(/checksum mismatch/);
    expect(lines.join("\n")).toMatch(/Retry resumes/);
  });
});

describe("ModelOnboardingPanel", () => {
  it("inspect shows warning and keeps Download disabled, inputs preserved for retry", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/api/ssh/status")
        ? { ok: true, json: async () => ({ hosts: [] }) }
        : { ok: true, json: async () => unsupported },
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<ModelOnboardingPanel />);
    await userEvent.type(
      screen.getByLabelText("Hugging Face repo"),
      "LiquidAI/LFM3-VL-2B-GGUF",
    );
    await userEvent.type(
      screen.getByLabelText("Hugging Face file"),
      "LFM3-VL-2B-Q4_0.gguf",
    );
    await userEvent.click(screen.getByRole("button", { name: "Inspect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Unsupported before download/,
    );
    expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
    expect(screen.getByLabelText("Hugging Face repo")).toHaveValue(
      "LiquidAI/LFM3-VL-2B-GGUF",
    );
  });
});

describe("ModelOnboardingPanel SSH target and job polling", () => {
  it("lists SSH hosts from status, disconnected host blocks download, no self-attested checkbox", async () => {
    const supported = {
      supported: true,
      fileName: "m.gguf",
      warnings: [],
      gguf: { architecture: "lfm3", quant: "Q4_0", vision: true },
      effectiveContextTokens: 32768,
      parallelSlots: 1,
    };
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/api/ssh/status")
        ? {
            ok: true,
            json: async () => ({
              hosts: [{ host: "gpu-box", label: "gpu-box", connected: false }],
            }),
          }
        : { ok: true, json: async () => supported },
    );
    vi.stubGlobal("fetch", fetchMock);
    render(<ModelOnboardingPanel />);
    expect(
      await screen.findByRole("option", { name: /gpu-box \(disconnected\)/ }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/SSH target connected/)).toBeNull();
    await userEvent.selectOptions(
      screen.getByLabelText("Target machine"),
      "ssh:gpu-box",
    );
    expect(screen.getByText(/SSH target disconnected/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Hugging Face repo"), "o/r");
    await userEvent.type(screen.getByLabelText("Hugging Face file"), "m.gguf");
    await userEvent.click(screen.getByRole("button", { name: "Inspect" }));
    expect(await screen.findByText(/architecture lfm3/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
  });

  it("polls job progress to ready and fetches Details by slug and endpoint", async () => {
    const supported = {
      supported: true,
      fileName: "m.gguf",
      warnings: [],
      effectiveContextTokens: 32768,
      parallelSlots: 1,
    };
    const downloading = {
      id: "job-1",
      slug: "m-model",
      endpointId: "local",
      state: "downloading",
      downloadedBytes: 50,
      totalBytes: 100,
      resumeOffset: 50,
    };
    const ready = {
      ...downloading,
      state: "ready",
      downloadedBytes: 100,
      resumeOffset: 100,
      targetPath: "/models/m-model/m.gguf",
      discoveredModelId: "m-model",
    };
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/api/ssh/status")) {
        return { ok: true, json: async () => ({ hosts: [] }) };
      }
      if (url.endsWith("/inspect")) {
        return { ok: true, json: async () => supported };
      }
      if (url.endsWith("/jobs")) {
        return { ok: true, json: async () => downloading };
      }
      if (url.includes("/instances/m-model/details")) {
        expect(url).toContain("endpointId=local");
        return { ok: true, json: async () => ({ job: ready }) };
      }
      return { ok: true, json: async () => ready };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ModelOnboardingPanel />);
    await userEvent.type(screen.getByLabelText("Hugging Face repo"), "o/r");
    await userEvent.type(screen.getByLabelText("Hugging Face file"), "m.gguf");
    await userEvent.click(screen.getByRole("button", { name: "Inspect" }));
    await userEvent.click(
      await screen.findByRole("button", { name: "Download" }),
    );
    expect(await screen.findByText(/downloading: 50/)).toBeInTheDocument();
    expect(
      await screen.findByText(/ready: 100/, {}, { timeout: 3000 }),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(
      await screen.findByText(/Target path: \/models\/m-model\/m.gguf/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Discovered model: m-model/)).toBeInTheDocument();
  });
});
