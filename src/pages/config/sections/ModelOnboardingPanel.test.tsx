import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ModelOnboardingPanel } from "./ModelOnboardingPanel";
import { canStartDownload, detailsLines, inspectWarning } from "./modelOnboarding";

vi.mock("../../../config", () => ({
  loadRuntimeConfig: async () => ({ backendUrl: "http://backend" }),
}));

const unsupported = {
  supported: false,
  fileName: "lfm3.gguf",
  warnings: [],
  error: {
    code: "unsupported_runtime_build",
    message: "This model requires llama.cpp b11960+ but the target runtime is b10853.",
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
    expect(canStartDownload({ supported: true, fileName: "m.gguf", warnings: [] })).toBe(true);
    expect(canStartDownload({ supported: true, fileName: "m.gguf", warnings: [] }, false)).toBe(false);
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
      error: { code: "x", message: "checksum mismatch", recovery: "Retry resumes" },
    });
    expect(lines.join("\n")).toMatch(/lfm3-vl-2b/);
    expect(lines.join("\n")).toMatch(/checksum mismatch/);
    expect(lines.join("\n")).toMatch(/Retry resumes/);
  });
});

describe("ModelOnboardingPanel", () => {
  it("inspect shows warning and keeps Download disabled, inputs preserved for retry", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => unsupported }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ModelOnboardingPanel />);
    await userEvent.type(screen.getByLabelText("Hugging Face repo"), "LiquidAI/LFM3-VL-2B-GGUF");
    await userEvent.type(screen.getByLabelText("Hugging Face file"), "LFM3-VL-2B-Q4_0.gguf");
    await userEvent.click(screen.getByRole("button", { name: "Inspect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Unsupported before download/);
    expect(screen.getByRole("button", { name: "Download" })).toBeDisabled();
    expect(screen.getByLabelText("Hugging Face repo")).toHaveValue("LiquidAI/LFM3-VL-2B-GGUF");
  });
});
