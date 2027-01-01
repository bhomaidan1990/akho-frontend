import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { useFindWidget } from "./FindWidget";

function Harness({ disabled }: { disabled: boolean }) {
  const searchRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const { widget, highlights } = useFindWidget(searchRef, headerRef, disabled);
  return (
    <div>
      <div ref={headerRef} />
      {widget}
      <div ref={searchRef} style={{ position: "relative" }}>
        {highlights}
        <p>history stays visible</p>
      </div>
    </div>
  );
}

describe("useFindWidget", () => {
  it("can always be dismissed while streaming disables search", () => {
    const { rerender } = render(<Harness disabled={false} />);
    fireEvent.keyDown(document, { key: "f", metaKey: true });
    const input = screen.getByLabelText("Search in conversation");
    expect(input).not.toBeDisabled();
    rerender(<Harness disabled={true} />);
    expect(input).toBeDisabled();
    expect(screen.getByLabelText("Close find")).not.toBeDisabled();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.getByText("history stays visible")).toBeTruthy();
    expect(input.closest("div")).toHaveClass("-translate-y-full");
    fireEvent.keyDown(document, { key: "f", metaKey: true });
    fireEvent.click(screen.getByLabelText("Close find"));
    expect(input.closest("div")).toHaveClass("-translate-y-full");
  });
});
