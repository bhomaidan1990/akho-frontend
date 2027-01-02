import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { render, screen } from "@testing-library/react";
import { Provider } from "react-redux";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import registry from "../../../design/registry.json";
import { AuthProvider } from "../../context/Auth";
import { createMockStore, getEmptyRootState } from "../../util/test/mockStore";
import InputToolbar, { ComposerStatusRow } from "./InputToolbar";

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
    expect(entry.component).toBe("src/components/mainInput/InputToolbar.tsx");
    expect(entry.geometry?.submitPill.height).toBe(36);
    expect(entry.tokens.primary).toBe("#128663");
  });

  it("running state shows Queue with count badge, matching fixed board 02", () => {
    const button = setup(true, "follow up", 2);
    expect(button).toHaveAttribute("aria-label", "Queue follow-up");
    expect(button).toHaveAttribute("data-mode", "queue");
    expect(button).toHaveTextContent("Queue");
    expect(screen.getByTestId("queue-count-badge")).toHaveTextContent("2");
    expect(button.className).toContain("h-9");
    expect(button.className).toContain("w-[104px]");
    expect(button.className).toContain("rounded-lg");
    expect(button.className).toContain("bg-primary");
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

describe("vision support icon", () => {
  it("shows one icon only beside Send, tooltip only, no banner text", () => {
    const empty = getEmptyRootState();
    const model = {
      title: "Text Model",
      provider: "ollama",
      underlyingProviderName: "ollama",
      model: "text-model",
      capabilities: { uploadImage: false },
    } as any;
    const { mockIdeMessenger: _messenger, ...store } = createMockStore({
      config: {
        ...empty.config,
        config: {
          ...empty.config.config,
          selectedModelByRole: {
            ...empty.config.config.selectedModelByRole,
            chat: model,
          },
          modelsByRole: {
            ...empty.config.config.modelsByRole,
            chat: [model],
          },
        },
      },
      session: {
        ...empty.session,
        composerDraft: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "hi" }] },
          ],
        } as any,
      },
    });
    render(
      <MemoryRouter>
        <Provider store={store}>
          <AuthProvider>
            <InputToolbar activeKey={null} isMainInput onEnter={() => {}} />
            <ComposerStatusRow />
          </AuthProvider>
        </Provider>
      </MemoryRouter>,
    );
    const hints = screen.getAllByTestId("vision-support-hint");
    expect(hints).toHaveLength(1);
    const send = screen.getByTestId("submit-input-button");
    expect(
      hints[0].compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(hints[0].parentElement?.contains(send)).toBe(true);
    expect(hints[0].textContent?.trim()).toBe("");
    expect(hints[0].getAttribute("title")).toBeNull();
    expect(hints[0].getAttribute("aria-label")).toContain("cannot see images");
    expect(screen.queryByText(/cannot see images/)).toBeNull();
  });
});

describe("chat.composer.submit.running snapshot update guard", () => {
  const runValidator = (mutate: (copy: any) => void) => {
    const copy = JSON.parse(JSON.stringify(registry));
    mutate(copy);
    const path = join(
      mkdtempSync(join(tmpdir(), "design-guard-")),
      "registry.json",
    );
    writeFileSync(path, JSON.stringify(copy));
    try {
      execFileSync("node", ["scripts/check-design-conformance.mjs", path], {
        encoding: "utf8",
      });
      return "";
    } catch (error: any) {
      return String(error.stdout ?? "") + String(error.stderr ?? "");
    }
  };

  it("rejects committed PNG reference fields", () => {
    expect(
      runValidator((copy) => {
        copy.entries[0].reference = "design/reference/x.png";
      }),
    ).toContain("committed PNG reference fields are obsolete");
  });

  it("rejects approved target without approval metadata", () => {
    expect(
      runValidator((copy) => {
        delete copy.entries[0].approvedBy;
      }),
    ).toContain("approved-target without approvedAt and approvedBy");
  });

  it("rejects malformed source fingerprint", () => {
    expect(
      runValidator((copy) => {
        copy.entries[0].penpot.sourceFingerprint = "not-a-hash";
      }),
    ).toContain("source fingerprint must be a sha256 hex digest");
  });

  it("design.tokens.approved maps I01 tokens to theme code", () => {
    const tokenEntry = registry.entries.find(
      (e) => e.designId === "design.tokens.approved",
    )!;
    expect(tokenEntry.classification).toBe("approved-target");
    expect(tokenEntry.tokens).toMatchObject({
      accent: "#2fbf8f",
      bg: "#07090d",
      card: "#151920",
      chrome: "#0c0e12",
      primary: "#128663",
      raised: "#1a2029",
      surface: "#12151b",
    });
    expect(tokenEntry.component).toBe("src/styles/theme.ts");
  });

  it("rejects missing mapping, state, provenance and duplicate ID", () => {
    expect(
      runValidator((copy) => {
        copy.entries[0].component = "src/missing.tsx";
      }),
    ).toContain("missing component");
    expect(
      runValidator((copy) => {
        copy.entries[0].states = [];
      }),
    ).toContain("missing required states");
    expect(
      runValidator((copy) => {
        delete copy.entries[0].penpot.pageId;
      }),
    ).toContain("missing Penpot file/page/board provenance");
    expect(
      runValidator((copy) => {
        copy.entries[1].designId = copy.entries[0].designId;
      }),
    ).toContain("duplicate designId");
    expect(
      runValidator((copy) => {
        copy.entries[0].viewport.width = 800;
      }),
    ).toContain("visual region outside viewport");
  });

  it("rejects stale Penpot revision, denominator tampering, missing required target and unjustified optional", () => {
    expect(
      runValidator((copy) => {
        copy.entries[0].penpot.fileRevision = 88;
      }),
    ).toContain("stale Penpot revision 88");
    expect(
      runValidator((copy) => {
        copy.coverageInventory.totalRootChildren = 10;
      }),
    ).toContain("coverage denominator tampering");
    expect(
      runValidator((copy) => {
        copy.canonical.inventory = copy.canonical.inventory.slice(1);
      }),
    ).toContain("canonical denominator tampering");
    expect(
      runValidator((copy) => {
        copy.entries = copy.entries.filter(
          (e: any) => e.designId !== "design.chat.decluttered",
        );
      }),
    ).toContain("required design target design.chat.decluttered");
    expect(
      runValidator((copy) => {
        delete copy.entries.find((e: any) => !e.required).optionalReason;
      }),
    ).toContain("optional design target without optionalReason");
    expect(
      runValidator((copy) => {
        copy.entries[0].status = "skipped";
        copy.entries[0].skipReason = "x";
      }),
    ).toContain("required design target must be mapped");
  }, 30000);

  it("coverage gate is self-hosted and honest without external visual service", () => {
    const output = execFileSync("node", ["scripts/check-design-coverage.mjs"], {
      encoding: "utf8",
    });
    expect(output).toContain("visualRegression=PASS");
    expect(output).toContain("external=OBSOLETE");
    expect(output).toContain(
      "dispositioned=67/67 mapped=57 skipped=7 deferred=1 dropped=2",
    );
    expect(output).toContain(
      "freshness=export-time-only-not-continuous-penpot-monitoring",
    );
    expect(output).toContain("complete=true");
  }, 30000);
});

describe("composer footer and form field hygiene", () => {
  it("footer, status row and tool rail stay on one row", () => {
    const toolbar = readFileSync(
      join(process.cwd(), "src/components/mainInput/InputToolbar.tsx"),
      "utf8",
    );
    const rail = readFileSync(
      join(process.cwd(), "src/components/ToolRail.tsx"),
      "utf8",
    );
    const css = readFileSync(join(process.cwd(), "src/index.css"), "utf8");
    expect(toolbar).toContain("flex-nowrap");
    expect(toolbar).not.toContain("flex-wrap");
    expect(rail).toContain("flex-nowrap");
    expect(css).toMatch(/\.task-tools \{[^}]*flex-wrap: nowrap;/);
  });

  it("SafeImg does not log cached images", () => {
    const safeImg = readFileSync(
      join(process.cwd(), "src/components/SafeImg.tsx"),
      "utf8",
    );
    expect(safeImg).not.toContain("Using cached image");
    expect(safeImg).not.toContain("console.log");
  });

  it("every form field has id, name and autocomplete", () => {
    const srcDir = join(process.cwd(), "src");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".tsx") && !entry.name.includes(".test."))
          files.push(full);
      }
    };
    walk(srcDir);
    const missing: string[] = [];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const match of text.matchAll(
        /<(input|select|textarea|Input|TabTitleInput)(?=[\s>])/g,
      )) {
        let depth = 0;
        let quote: string | null = null;
        let end = match.index;
        while (end < text.length) {
          const c = text[end];
          if (quote) {
            if (c === quote) quote = null;
          } else if (c === '"' || c === "'" || c === "`") quote = c;
          else if (c === "{") depth += 1;
          else if (c === "}") depth -= 1;
          else if (c === ">" && depth === 0) break;
          end += 1;
        }
        const tag = text.slice(match.index, end + 1);
        const hasName = /\bname\s*=/.test(tag) || tag.includes(".register(");
        if (
          !/\bid\s*=/.test(tag) ||
          !hasName ||
          !tag.includes("autoComplete")
        ) {
          missing.push(
            `${file.slice(srcDir.length + 1)}: ${tag.slice(0, 120)}`,
          );
        }
      }
    }
    expect(missing).toEqual([]);
  });
});
