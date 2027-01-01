import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TailscaleApprovalModal } from "../TailscaleApprovalModal";
import {
  approvalUrlFrom,
  createHttpSshMachineBridge,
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
      fireEvent.mouseDown(screen.getByRole("button", { name: "Connect Machine A" })),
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
        <DeviceRow label="This PC" status="Local, connected" tone="local" testId="local-pc" />
        <SshMachineRows machines={[{ id: "m1", label: "Machine A", state: "disconnected" }, { id: "m2", label: "Machine B", state: "offline" }]} onToggle={vi.fn()} />
      </>,
    );
    expect(screen.getByTestId("local-pc")).toHaveAttribute("data-device-tone", "local");
    expect(screen.getByLabelText("PC This PC, Local, connected")).toBeInTheDocument();
    expect(screen.getByTestId("ssh-machine-m1")).toHaveAttribute("data-device-tone", "disconnected");
    expect(screen.getByText(/SSH disconnected, no models/)).toBeInTheDocument();
    expect(screen.getByTestId("ssh-machine-m2")).toHaveAttribute("data-device-tone", "offline");
    expect(screen.getByRole("button", { name: "Connect Machine A" })).toBeInTheDocument();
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
