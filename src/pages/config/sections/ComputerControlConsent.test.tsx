import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { ComputerControlConsent } from "./ComputerControlConsent";

describe("missing.computerControl.consent ComputerControlConsent", () => {
  it("fails closed without backend capability", () => {
    render(<ComputerControlConsent capability={false} />);
    expect(screen.getByText(/Unavailable/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Consent/ })).toBeNull();
  });
  it("requires explicit consent and stop expires it", async () => {
    const user = userEvent.setup();
    render(<ComputerControlConsent capability />);
    expect(screen.getByText(/Control is off/)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Consent to computer control" }),
    );
    expect(screen.getByText(/Backend lease is still required/)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "Stop computer control" }),
    );
    expect(screen.getByText(/stopped or expired/)).toBeVisible();
  });
});
