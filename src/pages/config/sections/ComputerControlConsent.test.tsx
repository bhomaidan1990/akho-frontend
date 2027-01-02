import { render, screen } from "@testing-library/react";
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
      action: "grant",
      sessionId: "s1",
      capability: "computer_control",
    });
    expect(screen.getByText(/Backend consent and lease lease-1/)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Stop computer control" }),
    );
    expect(screen.getByText(/stopped or expired/)).toBeVisible();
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
