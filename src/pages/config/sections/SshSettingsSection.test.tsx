import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SshSettingsSection,
  sshInferenceSecretName,
} from "./SshSettingsSection";

vi.mock("../../../config", () => ({
  loadRuntimeConfig: async () => ({}),
}));

const hosts = [
  {
    host: "ai-pc",
    user: "ai-pc",
    sshPort: 22,
    remotePort: 8888,
    provider: "llamarack",
    connected: true,
    source: "saved",
  },
  {
    host: "gpu.box-1",
    sshPort: 22,
    remotePort: 8080,
    provider: "llama.cpp",
    connected: false,
    source: "saved",
  },
  {
    host: "legacy-box",
    sshPort: 22,
    remotePort: 11434,
    provider: "ollama",
    connected: false,
    source: "saved",
  },
];

function mockBackend(names: string[]) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    if (url.endsWith("/api/ssh/status")) {
      return { ok: true, json: async () => ({ hosts }) };
    }
    if (url.endsWith("/api/secrets") && (!init || init.method === "GET")) {
      return { ok: true, json: async () => ({ names }) };
    }
    if (url.endsWith("/api/secrets") && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      return {
        ok: true,
        json: async () => ({ ok: true, names: [...names, body.name] }),
      };
    }
    if (url.endsWith("/api/secrets") && init?.method === "DELETE") {
      const body = JSON.parse(String(init.body));
      return {
        ok: true,
        json: async () => ({
          ok: true,
          names: names.filter((name) => name !== body.name),
        }),
      };
    }
    throw new Error(`unexpected fetch ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sshInferenceSecretName", () => {
  it("mirrors the backend secret-name contract", () => {
    expect(sshInferenceSecretName("ai-pc", "llamarack")).toBe(
      "LLAMARACK_INFERENCE_API_KEY_AI_PC",
    );
    expect(sshInferenceSecretName("gpu.box-1", "llama.cpp")).toBe(
      "LLAMA_CPP_INFERENCE_API_KEY_GPU_BOX_1",
    );
    expect(sshInferenceSecretName("legacy-box", "ollama")).toBeUndefined();
  });
});

describe("SshSettingsSection", () => {
  it("lists machines generically, saves a write-only key, and clears the input", async () => {
    const calls = mockBackend(["LLAMARACK_INFERENCE_API_KEY_AI_PC"]);
    const user = userEvent.setup();
    render(<SshSettingsSection />);

    expect(await screen.findByText("SSH Settings")).toBeInTheDocument();
    expect(screen.getByText("ai-pc@ai-pc")).toBeInTheDocument();
    expect(screen.getByText("Key saved")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(
      "LLAMARACK_INFERENCE_API_KEY",
    );
    expect(document.body.textContent).toContain(
      "Connect obtains the key automatically over SSH",
    );
    expect(screen.getByText("No key saved")).toBeInTheDocument();
    expect(
      screen.getByText("No API key is used for legacy Ollama machines."),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/legacy-box .* API key/),
    ).not.toBeInTheDocument();

    const input = screen.getByLabelText("gpu.box-1 llama.cpp API key");
    expect(input).toHaveAttribute("type", "password");
    await user.type(input, "test-key-value");
    await user.click(
      screen.getByRole("button", {
        name: "Save API key for gpu.box-1",
      }),
    );

    expect(
      await screen.findByText(/API key saved for gpu\.box-1/),
    ).toBeInTheDocument();
    expect(input).toHaveValue("");
    expect(document.body.textContent).not.toContain("test-key-value");
    const post = calls.find((call) => call.init?.method === "POST");
    expect(post?.url).toBe("/api/secrets");
    expect(JSON.parse(String(post?.init?.body))).toEqual({
      name: "LLAMA_CPP_INFERENCE_API_KEY_GPU_BOX_1",
      value: "test-key-value",
    });
  });

  it("rotates and removes a saved key by secret name only", async () => {
    const calls = mockBackend(["LLAMARACK_INFERENCE_API_KEY_AI_PC"]);
    const user = userEvent.setup();
    render(<SshSettingsSection />);

    const input = await screen.findByLabelText("ai-pc@ai-pc LlamaRack API key");
    await user.type(input, "rotated-value");
    await user.click(
      screen.getByRole("button", {
        name: "Rotate API key for ai-pc@ai-pc",
      }),
    );
    expect(
      await screen.findByText(/API key saved for ai-pc@ai-pc/),
    ).toBeInTheDocument();
    expect(input).toHaveValue("");

    await user.click(
      screen.getByRole("button", {
        name: "Remove API key for ai-pc@ai-pc",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Confirm remove API key for ai-pc@ai-pc",
      }),
    );
    expect(
      await screen.findByText(/API key removed for ai-pc@ai-pc/),
    ).toBeInTheDocument();
    const del = calls.find((call) => call.init?.method === "DELETE");
    expect(JSON.parse(String(del?.init?.body))).toEqual({
      name: "LLAMARACK_INFERENCE_API_KEY_AI_PC",
    });
    expect(document.body.textContent).not.toContain("rotated-value");
  });

  it("reports load failure instead of claiming no machines", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, json: async () => ({}) })),
    );
    render(<SshSettingsSection />);
    expect(
      await screen.findByText(
        "Could not load SSH machines or saved key status.",
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/No SSH machines are known yet/),
    ).not.toBeInTheDocument();
  });
});
