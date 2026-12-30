import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import registry from "../../../design/registry.json";
import { AuthProvider } from "../../context/Auth";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import InputToolbar from "./InputToolbar";

const entry = registry.entries.find(
  (e) => e.designId === "chat.composer.submit.running",
)!;

function setup(running: boolean, draft: string, queuedCount = 0) {
  const empty = getEmptyRootState();
  const { mockIdeMessenger: _messenger, ...store } = createMockStore({
    session: {
      ...empty.session,
      isStreaming: running,
      composerDraft: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: draft ? [{ type: "text", text: draft }] : [],
          },
        ],
      } as any,
    },
  });
  render(
    <MemoryRouter>
      <Provider store={store}>
        <AuthProvider>
        <InputToolbar
          activeKey={null}
          isMainInput
          queuedCount={queuedCount}
          onEnter={() => {}}
        />
        </AuthProvider>
      </Provider>
    </MemoryRouter>,
  );
  return screen.getByTestId("submit-input-button");
}

describe("chat.composer.submit.running design conformance", () => {
  it("registry maps the slice to the Penpot board and this component", () => {
    expect(entry.classification).toBe("approved-target");
    expect(entry.penpot.boardName).toContain("C02");
    expect(entry.component).toBe(
      "src/components/mainInput/InputToolbar.tsx",
    );
    expect(entry.geometry?.submitPill.height).toBe(32);
    expect(entry.tokens.primary).toBe("#128663");
  });

  it("running state shows Queue with count badge, matching C02", () => {
    const button = setup(true, "follow up", 2);
    expect(button).toHaveAttribute("aria-label", "Queue follow-up");
    expect(button).toHaveAttribute("data-mode", "queue");
    expect(button).toHaveTextContent("Queue");
    expect(screen.getByTestId("queue-count-badge")).toHaveTextContent("2");
    expect(button.className).toContain("h-8");
    expect(button.className).toContain("min-w-[92px]");
    expect(button.className).toContain("rounded-full");
    expect(button.className).toContain("bg-[#128663]");
    expect(button).not.toBeDisabled();
  });

  it("idle state shows Send, empty draft disables submit", () => {
    const button = setup(false, "");
    expect(button).toHaveAttribute("aria-label", "Send");
    expect(button).toHaveAttribute("data-mode", "send");
    expect(button).toHaveTextContent("Send");
    expect(button).toBeDisabled();
  });
});

describe("chat.composer.submit.running snapshot update guard", () => {
  const runValidator = (mutate: (copy: any) => void) => {
    const copy = JSON.parse(JSON.stringify(registry));
    mutate(copy);
    const path = join(mkdtempSync(join(tmpdir(), "design-guard-")), "registry.json");
    writeFileSync(path, JSON.stringify(copy));
    try {
      execFileSync("node", ["scripts/check-design-conformance.mjs", path], { encoding: "utf8" });
      return "";
    } catch (error: any) {
      return String(error.stdout ?? "") + String(error.stderr ?? "");
    }
  };

  it("rejects app screenshot promotion as approved reference", () => {
    expect(runValidator((copy) => { copy.entries[0].referenceSource = "app-screenshot"; }))
      .toContain("referenceSource must be penpot-export");
  });

  it("rejects approved target without approval metadata", () => {
    expect(runValidator((copy) => { delete copy.entries[0].approvedBy; }))
      .toContain("approved-target without approvedAt and approvedBy");
  });

  it("rejects reference hash mismatch", () => {
    expect(runValidator((copy) => { copy.entries[0].referenceSha256 = "0".repeat(64); }))
      .toContain("source fingerprint != reference sha256");
  });

  it("design.tokens.approved maps I01 tokens to theme code", () => {
    const tokenEntry = registry.entries.find((e) => e.designId === "design.tokens.approved")!;
    expect(tokenEntry.classification).toBe("approved-target");
    expect(tokenEntry.tokens).toEqual({ accent: "#2fbf8f", primary: "#128663", surface: "#151920" });
    expect(tokenEntry.component).toBe("src/styles/theme.ts");
  });

  it("rejects missing mapping, state, provenance, stale reference and duplicate ID", () => {
    expect(runValidator((copy) => { copy.entries[0].component = "src/missing.tsx"; })).toContain("missing component");
    expect(runValidator((copy) => { copy.entries[0].states = []; })).toContain("missing required states");
    expect(runValidator((copy) => { delete copy.entries[0].penpot.pageId; })).toContain("missing Penpot file/page/board provenance");
    expect(runValidator((copy) => { copy.entries[0].referenceStatus = "stale"; })).toContain("reference is stale");
    expect(runValidator((copy) => { copy.entries[1].designId = copy.entries[0].designId; })).toContain("duplicate designId");
    expect(runValidator((copy) => { copy.entries[0].viewport.width = 800; })).toContain("!= viewport");
  });

  it("rejects stale Penpot revision, denominator tampering, missing required target and unjustified optional", () => {
    expect(runValidator((copy) => { copy.entries[0].penpot.fileRevision = 88; })).toContain("stale Penpot revision 88");
    expect(runValidator((copy) => { copy.coverageInventory.totalRootChildren = 10; })).toContain("coverage denominator tampering");
    expect(runValidator((copy) => { copy.canonical.inventory = copy.canonical.inventory.slice(1); })).toContain("canonical denominator tampering");
    expect(runValidator((copy) => { copy.entries = copy.entries.filter((e: any) => e.designId !== "design.chat.decluttered"); })).toContain("required design target design.chat.decluttered");
    expect(runValidator((copy) => { delete copy.entries.find((e: any) => !e.required).optionalReason; })).toContain("optional design target without optionalReason");
    expect(runValidator((copy) => { copy.entries[0].status = "skipped"; copy.entries[0].skipReason = "x"; })).toContain("required design target must be mapped");
  }, 30000);

  it("Argos gate fails closed when enabled without token or OIDC", () => {
    const runCoverage = (env: Record<string, string>) => {
      try {
        return execFileSync("node", ["scripts/check-design-coverage.mjs"], { encoding: "utf8", env: { ...process.env, ARGOS_UPLOAD_VERIFIED: "", ARGOS_BUILD_URL: "", ...env } });
      } catch (error: any) {
        return String(error.stdout ?? "") + String(error.stderr ?? "");
      }
    };
    expect(runCoverage({ ARGOS_ENABLED: "true", ARGOS_TOKEN: "", ACTIONS_ID_TOKEN_REQUEST_URL: "" })).toContain("ARGOS_ENABLED=true but no ARGOS_TOKEN");
    expect(runCoverage({ ARGOS_ENABLED: "false" })).toContain("argos=NOT RUN");
    expect(runCoverage({ ARGOS_ENABLED: "false" })).toContain("electron=OBSOLETE");
    expect(runCoverage({ ARGOS_ENABLED: "false" })).toContain("dispositioned=67/67 mapped=57 skipped=7 deferred=1 dropped=2");
    expect(runCoverage({ ARGOS_ENABLED: "false" })).toContain("freshness=export-time-only-not-continuous-penpot-monitoring");
    expect(runCoverage({ ARGOS_ENABLED: "true", ARGOS_TOKEN: "dummy-not-real" })).toContain("argos=CONFIGURED_UNVERIFIED");
    expect(runCoverage({ ARGOS_ENABLED: "true", ARGOS_TOKEN: "dummy-not-real" })).toContain("complete=false");
    expect(runCoverage({ ARGOS_ENABLED: "true", ARGOS_TOKEN: "dummy-not-real", ARGOS_UPLOAD_VERIFIED: "true" })).toContain("no https ARGOS_BUILD_URL");
    expect(runCoverage({ ARGOS_ENABLED: "true", ARGOS_TOKEN: "dummy-not-real", ARGOS_UPLOAD_VERIFIED: "true", ARGOS_BUILD_URL: "https://app.argos-ci.com/example/builds/1" })).toContain("argos=VERIFIED");
  }, 30000);
});
