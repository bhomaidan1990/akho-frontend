import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ComputerControlConsent } from "./ComputerControlConsent";

describe("missing.computerControl.consent ComputerControlConsent", () => {
  it("fails closed without backend capability", () => {
    render(<ComputerControlConsent capability={false} sessionId="s1" />);
    expect(screen.getByText(/Unavailable/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Consent/ })).toBeNull();
  });
  it("requires backend lease and revoke expires it", async () => {
    const user = userEvent.setup();
    const client = vi.fn(async (request: any) =>
      request.action === "grant"
        ? {
            consented: true,
            sessionId: "s1",
            capability: "computer_control" as const,
            leaseId: "lease-1",
            expiresAt: Date.now() + 60000,
          }
        : {
            consented: false,
            sessionId: "s1",
            capability: "computer_control" as const,
          },
    );
    render(
      <ComputerControlConsent capability sessionId="s1" client={client} />,
    );
    await user.click(
      screen.getByRole("button", { name: "Consent to computer control" }),
    );
    expect(client).toHaveBeenCalledWith({
      action: "status",
      sessionId: "s1",
      capability: "computer_control",
    });
    expect(client).toHaveBeenCalledWith({
      action: "grant",
      sessionId: "s1",
      capability: "computer_control",
    });
    expect(screen.getByText(/Backend consent and lease lease-1/)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Stop computer control" }),
    );
    expect(screen.getByText(/stopped or expired/)).toBeVisible();
    expect(client).toHaveBeenCalledWith({
      action: "revoke",
      sessionId: "s1",
      capability: "computer_control",
      leaseId: "lease-1",
    });
  });
  it("resets on session switch and reconciles status on reload", async () => {
    const client = vi.fn(async (request: any) =>
      request.action === "status" && request.sessionId === "s2"
        ? {
            consented: true,
            sessionId: "s2",
            capability: "computer_control" as const,
            leaseId: "lease-2",
            expiresAt: Date.now() + 60000,
          }
        : {
            consented: false,
            sessionId: request.sessionId,
            capability: "computer_control" as const,
          },
    );
    const { rerender } = render(
      <ComputerControlConsent capability sessionId="s1" client={client} />,
    );
    expect(await screen.findByText(/Control is off/)).toBeVisible();
    rerender(
      <ComputerControlConsent capability sessionId="s2" client={client} />,
    );
    expect(await screen.findByText(/lease lease-2/)).toBeVisible();
    rerender(
      <ComputerControlConsent capability sessionId="s1" client={client} />,
    );
    expect(await screen.findByText(/Control is off/)).toBeVisible();
    expect(screen.queryByText(/lease-2/)).toBeNull();
  });
  it("ignores and revokes a stale grant after session switch", async () => {
    const user = userEvent.setup();
    let resolveGrant: (value: any) => void = () => undefined;
    const client = vi.fn((request: any) => {
      if (request.action === "grant") {
        return new Promise<any>((resolve) => {
          resolveGrant = resolve;
        });
      }
      return Promise.resolve({
        consented: false,
        sessionId: request.sessionId,
        capability: "computer_control" as const,
      });
    });
    const { rerender } = render(
      <ComputerControlConsent capability sessionId="s1" client={client} />,
    );
    await user.click(
      screen.getByRole("button", { name: "Consent to computer control" }),
    );
    rerender(
      <ComputerControlConsent capability sessionId="s2" client={client} />,
    );
    await act(async () => {
      resolveGrant({
        consented: true,
        sessionId: "s1",
        capability: "computer_control",
        leaseId: "lease-stale",
        expiresAt: Date.now() + 60000,
      });
    });
    expect(screen.queryByText(/lease-stale/)).toBeNull();
    expect(client).toHaveBeenCalledWith({
      action: "revoke",
      sessionId: "s1",
      capability: "computer_control",
      leaseId: "lease-stale",
    });
  });
  it("fails closed when backend consent endpoint is absent", async () => {
    const user = userEvent.setup();
    render(
      <ComputerControlConsent
        capability
        sessionId="s1"
        client={async () => {
          throw new Error("unknown message");
        }}
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Consent to computer control" }),
    );
    expect(screen.getByText(/Backend consent unavailable/)).toBeVisible();
  });
});
