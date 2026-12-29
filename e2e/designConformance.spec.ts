import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

// chat.composer.submit.running approved-target slice, browser surface.
// Running Queue state is covered in InputToolbar.design.test.tsx because the
// e2e mock host does not select a model, so a stream cannot start here.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    const model = {
      model: "mock",
      provider: "mock",
      title: "E2E Mock Model",
      underlyingProviderName: "mock",
      capabilities: { tools: true },
    };
    const roles = ["chat", "apply", "edit", "summarize", "autocomplete", "rerank", "embed"];
    const config = {
      slashCommands: [],
      tools: [],
      mcpServerStatuses: [],
      modelsByRole: Object.fromEntries(roles.map((r) => [r, r === "chat" ? [model] : []])),
      selectedModelByRole: Object.fromEntries(roles.map((r) => [r, r === "chat" ? model : null])),
      rules: [],
      experimental: {},
      ui: {},
    };
    (window as any).fullColorTheme = { rules: [] };
    (window as any).vscode = {
      postMessage(message: { messageType: string; messageId?: string; data?: any }) {
        if (!message.messageId) return this;
        let content: unknown;
        switch (message.messageType) {
          case "config/getSerializedProfileInfo":
            content = {
              profileId: "local",
              profiles: [{ id: "local", title: "Local" }],
              result: { config, errors: [], configLoadInterrupted: false },
            };
            break;
          case "history/list":
            content = [];
            break;
          case "getWorkspaceDirs":
            content = ["/workspace"];
            break;
          case "llm/compileChat":
            content = {
              compiledChatMessages: message.data.messages,
              didPrune: false,
              contextPercentage: 0.1,
            };
            break;
          default:
            content = undefined;
        }
        const { messageId } = message;
        window.setTimeout(
          () =>
            window.dispatchEvent(
              new MessageEvent("message", {
                data: { messageId, data: { status: "success", content, done: true } },
                origin: window.location.origin,
              }),
            ),
          0,
        );
        return this;
      },
    };
  });
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto("/");
  await expect(page.getByTestId("chat-main")).toBeVisible();
  await expect(page.getByTestId("continue-input-box-main-editor-input")).toBeVisible();
});

test("chat.composer.submit.running geometry token and axe", async ({ page }, testInfo) => {
  const submit = page.getByTestId("submit-input-button");
  await expect(submit).toBeVisible();

  const editor = page
    .getByTestId("continue-input-box-main-editor-input")
    .locator('[contenteditable="true"]')
    .first();
  await editor.fill("Design conformance check");
  await expect(submit).toContainText("Send");
  await expect(submit).toBeEnabled();

  const box = await submit.boundingBox();
  expect(box).not.toBeNull();
  expect(Math.round(box!.height)).toBe(32);
  expect(box!.width).toBeGreaterThanOrEqual(92);

  await expect
    .poll(() => submit.evaluate((el) => getComputedStyle(el).backgroundColor))
    .toBe("rgb(21, 154, 114)");
  const style = await submit.evaluate((el) => {
    const s = getComputedStyle(el);
    return { backgroundColor: s.backgroundColor, borderRadius: s.borderRadius };
  });
  expect(parseFloat(style.borderRadius)).toBeGreaterThanOrEqual(16);

  await testInfo.attach("submit-pill-actual", {
    body: await submit.screenshot(),
    contentType: "image/png",
  });

  const results = await new AxeBuilder({ page }).analyze();
  await testInfo.attach("axe-results", {
    body: JSON.stringify(results.violations, null, 2),
    contentType: "application/json",
  });
  console.log(
    `axe violations: ${results.violations.map((v) => `${v.id}(${v.impact},${v.nodes.length})`).join(", ") || "none"}`,
  );
  const submitResults = await new AxeBuilder({ page })
    .include('[data-testid="submit-input-button"]')
    .analyze();
  console.log(
    `axe submit violations: ${submitResults.violations.map((v) => `${v.id}(${v.impact},${v.nodes.length})`).join(", ") || "none"}`,
  );
  expect(submitResults.violations.filter((v) => v.impact === "critical")).toEqual([]);
});
