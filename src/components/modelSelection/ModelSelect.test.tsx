import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TailscaleApprovalModal } from "../TailscaleApprovalModal";
import {
  approvalUrlFrom,
  createHttpSshMachineBridge,
  createSshMachineBridge,
  preserveConnectingRow,
  DeviceRow,
  SshMachineRows,
} from "./ModelSelect";

describe("SshMachineRows", () => {
  it("renders disconnected machine as Connect action, not a model", () => {
    const onToggle = vi.fn();
    render(
      <SshMachineRows
        machines={[{ id: "m1", label: "Machine A", state: "disconnected" }]}
        onToggle={onToggle}
      />,
    );
    expect(screen.getByTestId("ssh-machine-m1")).toBeInTheDocument();
    expect(screen.getByText(/SSH disconnected, no models/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Connect Machine A" }));
    expect(onToggle).toHaveBeenCalledWith(
      expect.objectContaining({ id: "m1" }),
    );
  });

  it("shows connecting and failure detail, connected offers Disconnect", () => {
    render(
      <SshMachineRows
        machines={[
          { id: "m1", label: "Machine A", state: "connecting" },
          { id: "m2", label: "Machine B", state: "connected" },
          {
            id: "m3",
            label: "Machine C",
            state: "failed",
            detail: "SSH failed",
          },
        ]}
        error="Could not connect Machine C: SSH failed"
        onToggle={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Connect Machine A" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Disconnect Machine B" }),
    ).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent("SSH failed");
  });
  it("renders a prominent Tailscale approval link and keeps mousedown inside the picker", () => {
    const url = "https://login.tailscale.com/a/abc123";
    expect(approvalUrlFrom(`approval needed: ${url} Approve it`)).toBe(url);
    expect(approvalUrlFrom("no link")).toBeUndefined();
    render(
      <SshMachineRows
        machines={[
          {
            id: "m1",
            label: "Machine A",
            state: "failed",
            detail: `Tailscale check approval needed: ${url}`,
          },
        ]}
        onToggle={vi.fn()}
      />,
    );
    const link = screen.getByRole("link", { name: "Approve in Tailscale" });
    expect(link).toHaveAttribute("href", url);
    expect(link).toHaveAttribute("target", "_blank");
    expect(
      fireEvent.mouseDown(
        screen.getByRole("button", { name: "Connect Machine A" }),
      ),
    ).toBe(false);
  });
});

describe("SshMachineRows approval state", () => {
  it("does not show stale approval for a connected machine", () => {
    render(
      <SshMachineRows
        machines={[
          {
            id: "m1",
            label: "Machine A",
            state: "connected",
            approvalUrl: "https://login.tailscale.com/a/stale123",
          },
        ]}
        onToggle={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("link", { name: "Approve in Tailscale" }),
    ).toBeNull();
  });
});

describe("DeviceRow PC design", () => {
  it("monitor row tones and accessible status, disconnected zero models", () => {
    render(
      <>
        <DeviceRow
          label="This PC"
          status="Local, connected"
          tone="local"
          testId="local-pc"
        />
        <SshMachineRows
          machines={[
            { id: "m1", label: "Machine A", state: "disconnected" },
            { id: "m2", label: "Machine B", state: "offline" },
          ]}
          onToggle={vi.fn()}
        />
      </>,
    );
    expect(screen.getByTestId("local-pc")).toHaveAttribute(
      "data-device-tone",
      "local",
    );
    expect(
      screen.getByLabelText("PC This PC, Local, connected"),
    ).toBeInTheDocument();
    expect(screen.getByTestId("ssh-machine-m1")).toHaveAttribute(
      "data-device-tone",
      "disconnected",
    );
    expect(screen.getByText(/SSH disconnected, no models/)).toBeInTheDocument();
    expect(screen.getByTestId("ssh-machine-m2")).toHaveAttribute(
      "data-device-tone",
      "offline",
    );
    expect(
      screen.getByRole("button", { name: "Connect Machine A" }),
    ).toBeInTheDocument();
  });
});

describe("TailscaleApprovalModal (issue #28)", () => {
  it("validates the approval host and wires open, retry, and dismiss", () => {
    const url = "https://login.tailscale.com/a/abc123";
    expect(approvalUrlFrom(`needed ${url}`)).toBe(url);
    expect(
      approvalUrlFrom("needed https://example.com/a/abc123"),
    ).toBeUndefined();
    expect(
      approvalUrlFrom("needed https://tailscale.com.evil.example/a/x"),
    ).toBeUndefined();
    const onDismiss = vi.fn();
    const onRetry = vi.fn();
    render(
      <TailscaleApprovalModal
        machineLabel="gpu-host"
        approvalUrl={url}
        onDismiss={onDismiss}
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("gpu-host");
    expect(
      screen.getByRole("link", { name: "Open Tailscale approval" }),
    ).toHaveAttribute("href", url);
    fireEvent.click(screen.getByRole("button", { name: "Retry connection" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("dismisses duplicate mounts of the same approval together", () => {
    const url = "https://login.tailscale.com/a/dup12345";
    render(
      <>
        <TailscaleApprovalModal
          machineLabel="gpu-host"
          approvalUrl={url}
          onDismiss={vi.fn()}
        />
        <TailscaleApprovalModal
          machineLabel="gpu-host"
          approvalUrl={url}
          onDismiss={vi.fn()}
        />
      </>,
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("Connect click propagation", () => {
  it("does not propagate mousedown, mouseup, or click to composer ancestors", () => {
    const onToggle = vi.fn();
    const ancestor = vi.fn();
    render(
      <div onMouseDown={ancestor} onMouseUp={ancestor} onClick={ancestor}>
        <SshMachineRows
          machines={[{ id: "m1", label: "Machine A", state: "disconnected" }]}
          onToggle={onToggle}
        />
      </div>,
    );
    const button = screen.getByRole("button", { name: "Connect Machine A" });
    fireEvent.mouseDown(button);
    fireEvent.mouseUp(button);
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(ancestor).not.toHaveBeenCalled();
  });
});

describe("HTTP SSH machine bridge fallback", () => {
  it("lists saved machines and Connect posts to the backend then refreshes status", async () => {
    const hosts: any[] = [
      {
        host: "machine-a",
        user: "user-a",
        sshPort: 22,
        remotePort: 8888,
        provider: "llamarack",
        source: "saved",
        connected: false,
        models: [],
      },
      {
        host: "192.0.2.10",
        source: "ssh-config",
        connected: false,
        models: [],
      },
    ];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/ssh/status")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ hosts }),
        } as Response;
      }
      expect(url).toBe("/api/ssh/connect");
      expect(JSON.parse(String(init?.body))).toEqual({
        host: "machine-a",
        disconnect: false,
        user: "user-a",
        sshPort: 22,
        provider: "llamarack",
        remotePort: 8888,
        save: true,
      });
      hosts[0] = { ...hosts[0], connected: true, models: ["model-a"] };
      return {
        ok: true,
        status: 200,
        json: async () => ({ connected: true }),
      } as Response;
    });
    const bridge = createHttpSshMachineBridge(fetchFn as never, "");
    await expect(bridge.list()).resolves.toEqual([
      expect.objectContaining({
        id: "machine-a",
        label: "machine-a",
        state: "disconnected",
      }),
    ]);
    await expect(bridge.setConnected("machine-a", true)).resolves.toEqual([
      expect.objectContaining({ id: "machine-a", state: "connected" }),
    ]);
    expect(fetchFn).toHaveBeenCalledWith(
      "/api/ssh/connect",
      expect.objectContaining({ method: "POST" }),
    );
  });
});

describe("injected bridge must not shadow backend Connect POST", () => {
  it("posts through HTTP even when an injected bridge resolves disconnected", async () => {
    const injected = {
      list: vi.fn(async () => [
        {
          id: "machine-a",
          label: "machine-a",
          state: "failed" as const,
          detail: "Disconnected, 0 models",
        },
      ]),
      setConnected: vi.fn(async () => [
        { id: "machine-a", label: "machine-a", state: "disconnected" as const },
      ]),
    };
    const calls: string[] = [];
    const hosts: any[] = [
      {
        host: "machine-a",
        user: "user-a",
        sshPort: 22,
        remotePort: 8888,
        provider: "llamarack",
        source: "saved",
        connected: false,
        models: [],
      },
    ];
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push((init?.method ?? "GET") + " " + url);
      if (url.endsWith("/api/ssh/status")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ hosts }),
        } as Response;
      }
      hosts[0] = {
        ...hosts[0],
        connected: true,
        models: ["model-a-ctx32768-p1-cuda0-r1"],
        modelIdentities: [{ id: "model-a-ctx32768-p1-cuda0-r1" }],
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({ connected: true }),
      } as Response;
    });
    const bridge = createSshMachineBridge(
      () => injected,
      createHttpSshMachineBridge(fetchFn as never, ""),
    );
    const listed = await bridge.list();
    expect(listed).toEqual([
      expect.objectContaining({ id: "machine-a", state: "disconnected" }),
    ]);
    calls.length = 0;
    const rows = await bridge.setConnected("machine-a", true);
    expect(injected.setConnected).not.toHaveBeenCalled();
    expect(calls[0]).toBe("POST /api/ssh/connect");
    expect(rows[0].state).toBe("connected");
    expect(rows[0].detail).toMatch(/replica 1/);
  });

  it("surfaces HTTP connect failure instead of falling back silently", async () => {
    const injected = {
      list: vi.fn(async () => []),
      setConnected: vi.fn(async () => []),
    };
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/api/ssh/status")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            hosts: [
              {
                host: "machine-a",
                source: "saved",
                connected: false,
                models: [],
              },
            ],
          }),
        } as Response;
      }
      return {
        ok: false,
        status: 502,
        json: async () => ({ error: "gateway refused SSH connect" }),
      } as Response;
    });
    const bridge = createSshMachineBridge(
      () => injected,
      createHttpSshMachineBridge(fetchFn as never, ""),
    );
    await bridge.list();
    await expect(bridge.setConnected("machine-a", true)).rejects.toThrow(
      "gateway refused SSH connect",
    );
    expect(injected.setConnected).not.toHaveBeenCalled();
  });

  it("poll rows do not overwrite a connecting row", () => {
    const rows = preserveConnectingRow(
      [{ id: "machine-a", label: "machine-a", state: "disconnected" }],
      "machine-a",
    );
    expect(rows[0].state).toBe("connecting");
    expect(preserveConnectingRow(rows, undefined)[0].state).toBe("connecting");
  });
});

describe("hung injected bridge race fallback", () => {
  it("falls back to HTTP list when injected list never settles", async () => {
    const injected = {
      list: vi.fn(() => new Promise<never>(() => undefined)),
      setConnected: vi.fn(async () => []),
    };
    const fetchFn = vi.fn(
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => ({
            hosts: [
              {
                host: "machine-a",
                source: "saved",
                connected: false,
                models: [],
              },
            ],
          }),
        }) as Response,
    );
    const bridge = createSshMachineBridge(
      () => injected as never,
      createHttpSshMachineBridge(fetchFn as never, ""),
      20,
    );
    await expect(bridge.list()).resolves.toEqual([
      expect.objectContaining({ id: "machine-a", state: "disconnected" }),
    ]);
    expect(fetchFn).toHaveBeenCalledWith(
      "/api/ssh/status",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });
});

describe("SSH Connect inference key entry #76", () => {
  it("renders machine credential entry naming machine and where to get key, submits and clears", async () => {
    const onSubmitKey = vi.fn();
    render(
      <SshMachineRows
        machines={[
          {
            id: "ai-pc",
            label: "ai-pc",
            state: "failed",
            provider: "llamarack",
            needsInferenceKey: true,
            detail: "needs a key",
          },
        ]}
        onToggle={vi.fn()}
        onSubmitKey={onSubmitKey}
      />,
    );
    expect(
      screen.getByText(
        /Create or copy one in LlamaRack on ai-pc under API keys/,
      ),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(
      "LLAMARACK_INFERENCE_API_KEY",
    );
    const input = screen.getByLabelText("ai-pc inference API key");
    expect(input).toHaveAttribute("type", "password");
    fireEvent.change(input, { target: { value: "sk-entered" } });
    fireEvent.click(
      screen.getByRole("button", { name: "Save key and connect ai-pc" }),
    );
    expect(onSubmitKey).toHaveBeenCalledWith(
      expect.objectContaining({ id: "ai-pc" }),
      "sk-entered",
    );
    expect(input).toHaveValue("");
  });

  it("does not render key entry for connected or ordinary disconnected machines", () => {
    render(
      <SshMachineRows
        machines={[
          { id: "a", label: "Machine A", state: "connected" },
          { id: "b", label: "Machine B", state: "disconnected" },
        ]}
        onToggle={vi.fn()}
        onSubmitKey={vi.fn()}
      />,
    );
    expect(
      screen.queryByLabelText(/inference API key/),
    ).not.toBeInTheDocument();
  });

  it("bridge posts entered key with Connect and returns needsInferenceKey rows instead of dead-ending", async () => {
    const hosts: any[] = [
      {
        host: "ai-pc",
        user: "proof",
        sshPort: 22,
        remotePort: 8888,
        provider: "llamarack",
        source: "saved",
        connected: false,
        models: [],
      },
    ];
    const bodies: any[] = [];
    let attempt = 0;
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/api/ssh/status")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ hosts }),
        } as Response;
      }
      bodies.push(JSON.parse(String(init?.body)));
      attempt += 1;
      if (attempt === 1) {
        hosts[0] = {
          ...hosts[0],
          state: "auth-failed",
          needsInferenceKey: true,
          error: "LlamaRack on ai-pc needs an inference API key",
          detail: "LlamaRack on ai-pc needs an inference API key",
        };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            connected: false,
            state: "auth-failed",
            needsInferenceKey: true,
            error: "LlamaRack on ai-pc needs an inference API key",
          }),
        } as Response;
      }
      hosts[0] = {
        ...hosts[0],
        connected: true,
        state: "connected",
        needsInferenceKey: false,
        models: ["qwen3-coder"],
      };
      return {
        ok: true,
        status: 200,
        json: async () => ({ connected: true }),
      } as Response;
    });
    const bridge = createHttpSshMachineBridge(fetchFn as never, "");
    const failedRows = await bridge.setConnected("ai-pc", true);
    expect(failedRows[0].needsInferenceKey).toBe(true);
    expect(failedRows[0].provider).toBe("llamarack");
    const rows = await bridge.setConnected("ai-pc", true, "sk-entered");
    expect(rows[0].state).toBe("connected");
    expect(bodies[1]).toMatchObject({
      host: "ai-pc",
      disconnect: false,
      inferenceApiKey: "sk-entered",
    });
    expect(JSON.stringify(bodies)).not.toContain("LLAMARACK_INFERENCE_API_KEY");
  });
  it("surfaces secret store recovery instead of key entry and preserves files wording", () => {
    render(
      <SshMachineRows
        machines={[
          {
            id: "ai-pc",
            label: "ai-pc",
            state: "failed",
            provider: "llamarack",
            secretStoreRecoveryRequired: true,
            detail: "Secret store recovery required",
          },
        ]}
        onToggle={vi.fn()}
        onSubmitKey={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        /Secret store recovery required before connecting ai-pc/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/preserved the encrypted secret files/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/secrets\.key beside secrets\.json/),
    ).toBeInTheDocument();
    expect(
      screen.queryByLabelText(/inference API key/),
    ).not.toBeInTheDocument();
  });
});
