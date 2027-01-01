import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
const registry = JSON.parse(readFileSync("design/registry.json", "utf8"));
import { installMockHost } from "./mockHost";
import { compareRegionToPenpotExport } from "./visualCompare";

// chat.composer.submit.running approved-target slice, browser surface.
test.beforeEach(async ({ page }) => {
  await installMockHost(page, [
    {
      type: "function",
      displayTitle: "Read file",
      readonly: true,
      group: "Built-In",
      defaultToolPolicy: "allowedWithoutPermission",
      function: { name: "read_file", description: "Read a file", parameters: { type: "object" } },
    },
    {
      type: "function",
      displayTitle: "Edit file",
      readonly: false,
      group: "Built-In",
      defaultToolPolicy: "allowedWithPermission",
      function: { name: "edit_file", description: "Edit a file", parameters: { type: "object" } },
    },
    ...[
      ["create_plan", "allowedWithoutPermission"],
      ["update_plan", "allowedWithoutPermission"],
      ["run_terminal_command", "allowedWithPermission"],
      ["delegate_research", "allowedWithoutPermission"],
      ["search_web", "allowedWithoutPermission"],
      ["fetch_url_content", "allowedWithoutPermission"],
    ].map(([name, defaultToolPolicy]) => ({
      type: "function",
      displayTitle: name,
      readonly: name !== "run_terminal_command",
      group: "Built-In",
      defaultToolPolicy,
      function: { name, description: name, parameters: { type: "object" } },
    })),
  ]);
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.goto("/");
  await expect(page.getByTestId("chat-main")).toBeVisible();
  await expect(page.getByTestId("continue-input-box-main-editor-input")).toBeVisible();
  await expect(page.getByRole("button", { name: /E2E Mock Model.*select model/ })).toBeVisible();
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
  expect(Math.round(box!.height)).toBe(36);
  expect(Math.round(box!.width)).toBe(88);

  await expect
    .poll(() => submit.evaluate((el) => getComputedStyle(el).backgroundColor))
    .toBe("rgb(18, 134, 99)");
  const style = await submit.evaluate((el) => {
    const s = getComputedStyle(el);
    return { backgroundColor: s.backgroundColor, borderRadius: s.borderRadius };
  });
  expect(parseFloat(style.borderRadius)).toBe(8);

  await testInfo.attach("submit-pill-actual", {
    body: await submit.screenshot(),
    contentType: "image/png",
  });

  const results = await new AxeBuilder({ page }).analyze();
  await testInfo.attach("axe-results", {
    body: JSON.stringify(results.violations, null, 2),
    contentType: "application/json",
  });
  for (const v of results.violations) {
    console.log(`axe ${v.id} (${v.impact})`);
    for (const n of v.nodes) {
      console.log(`  target=${JSON.stringify(n.target)} html=${n.html.slice(0, 300)}`);
      for (const c of [...n.any, ...n.all, ...n.none]) {
        if (c.data) console.log(`    ${c.id} data=${JSON.stringify(c.data)}`);
      }
    }
  }
  expect(results.violations).toEqual([]);
});

test("chat.composer.submit.running shows Queue and Stop while streaming", async ({ page }) => {
  await page.evaluate(() => {
    (window as any).__continueE2EReplyDelayMs = 20_000;
  });
  const editor = page
    .getByTestId("continue-input-box-main-editor-input")
    .locator('[contenteditable="true"]')
    .first();
  const submit = page
    .getByTestId("continue-input-box-main-editor-input")
    .getByTestId("submit-input-button");

  await editor.fill("First prompt while streaming");
  await submit.click();

  const stop = page.getByRole("button", { name: /^Stop/ }).first();
  await expect(stop).toBeVisible();
  const editorBox = await page
    .getByTestId("continue-input-box-main-editor-input")
    .boundingBox();
  const stopBox = await stop.boundingBox();
  expect(editorBox).not.toBeNull();
  expect(stopBox).not.toBeNull();
  expect(stopBox!.y + stopBox!.height).toBeLessThanOrEqual(editorBox!.y + 1);

  await editor.fill("Second queued prompt");
  await expect(submit).toContainText("Queue");
  await submit.click();
  await expect(page.getByTestId("queue-count-badge")).toHaveText("1");

  await stop.click();
  const clearQueue = page.getByRole("button", { name: "Stop, clear queue" });
  if (await clearQueue.isVisible().catch(() => false)) {
    await clearQueue.click();
  }
  await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);
});


test("chat.composer.submit.running element visual compare against Penpot export", async ({ page }, testInfo) => {
  const entry = registry.entries.find((e) => e.designId === "chat.composer.submit.running")!;
  const visual = (entry as any).visual;
  const fixedTarget = registry.approvedTargets.find((t: any) => t.penpot.boardName.startsWith("02 Chat Running"));
  await page.evaluate(() => {
    (window as any).__continueE2EReplyDelayMs = 20_000;
  });
  const editor = page
    .getByTestId("continue-input-box-main-editor-input")
    .locator('[contenteditable="true"]')
    .first();
  const submit = page
    .getByTestId("continue-input-box-main-editor-input")
    .getByTestId("submit-input-button");
  await editor.fill("First prompt while streaming");
  await submit.click();
  await editor.fill("Second queued prompt");
  await expect(submit).toContainText("Queue");
  await submit.click();
  await expect(page.getByTestId("queue-count-badge")).toHaveText("1");
  await editor.fill("Third queued prompt");
  await expect(submit).toBeEnabled();
  const submitBox = await submit.boundingBox();
  expect(submitBox).not.toBeNull();
  const captureSubmit = () =>
    page.screenshot({
      animations: "disabled",
      clip: {
        x: Math.round(submitBox!.x),
        y: Math.round(submitBox!.y),
        width: visual.region.width,
        height: visual.region.height,
      },
    });
  const actualPng = await captureSubmit();
  const result = await compareRegionToPenpotExport(page, {
    actualPng,
    referencePng: readFileSync(fixedTarget.reference),
    region: visual.region,
    mask: visual.mask,
    name: "chat-composer-submit-running",
  });
  await testInfo.attach("visual-compare", {
    body: JSON.stringify(result, null, 2),
    contentType: "application/json",
  });
  console.log(`visual chat.composer.submit.running ratio=${result.ratio} changed=${result.changed}/${result.compared} tolerance=${visual.maxDiffRatio}`);
  expect(result.ratio).toBeLessThanOrEqual(visual.maxDiffRatio);
  await submit.evaluate((el) => {
    (el as HTMLElement).style.backgroundColor = "rgb(255, 0, 0)";
  });
  const drift = await compareRegionToPenpotExport(page, {
    actualPng: await captureSubmit(),
    referencePng: readFileSync(fixedTarget.reference),
    region: visual.region,
    mask: visual.mask,
    name: "chat-composer-submit-running-drift",
  });
  expect(drift.ratio).toBeGreaterThan(visual.maxDiffRatio);
});


test("design.chat.decluttered whole-screen Penpot visual mock capture", async ({ page }, testInfo) => {
  const target = registry.approvedTargets.find((t: any) => t.penpot.boardName.includes("decluttered") && t.unitType === "screen");
  const actualPng = await page.screenshot({ animations: "disabled" });
  const result = await compareRegionToPenpotExport(page, {
    actualPng,
    referencePng: readFileSync(target.reference),
    region: { x: 0, y: 0, width: target.viewport.width, height: target.viewport.height },
    mask: [],
    name: "approved-decluttered-chat-whole-screen",
  });
  await testInfo.attach("whole-screen-visual", { body: JSON.stringify(result, null, 2), contentType: "application/json" });
  console.log(`whole-screen decluttered ratio=${result.ratio} changed=${result.changed}/${result.compared}`);
  expect(result.ratio).toBeLessThanOrEqual(0.15);
  await testInfo.attach("approved-decluttered-chat-mock", { body: actualPng, contentType: "image/png" });
});

test("validator sensitivity geometry color typography defects are detected", async ({ page }) => {
  const entry = registry.entries.find((e: any) => e.designId === "chat.composer.submit.running");
  const submit = page.getByTestId("submit-input-button");
  const editor = page.getByTestId("continue-input-box-main-editor-input").locator('[contenteditable="true"]').first();
  await editor.fill("Sensitivity check");
  const measure = () => submit.evaluate((el) => {
    const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
    return { height: Math.round(r.height), backgroundColor: s.backgroundColor, fontSize: s.fontSize, fontWeight: s.fontWeight, fontFamily: s.fontFamily };
  });
  await expect.poll(async () => (await measure()).backgroundColor).toBe("rgb(18, 134, 99)");
  const clean = await measure();
  expect(clean.height).toBe(entry.geometry.submitPill.height);
  expect(clean.backgroundColor).toBe("rgb(18, 134, 99)");
  expect(clean.fontSize).toBe(`${entry.typography.fontSize}px`);
  expect(clean.fontWeight).toBe(String(entry.typography.fontWeight));
  expect(clean.fontFamily).toContain(entry.typography.fontFamily);
  await submit.evaluate((el) => { const h = el as HTMLElement; h.style.height = "64px"; h.style.backgroundColor = "rgb(255, 0, 0)"; h.style.fontSize = "24px"; });
  await expect.poll(async () => (await measure()).backgroundColor).not.toBe("rgb(18, 134, 99)");
  const drift = await measure();
  expect(drift.height).not.toBe(entry.geometry.submitPill.height);
  expect(drift.backgroundColor).not.toBe("rgb(18, 134, 99)");
  expect(drift.fontSize).not.toBe(`${entry.typography.fontSize}px`);
});

const batchScreens = [
  { designId: "chat.empty.starters.composerIdle", path: "/", heading: null, anchor: "chat-main" },
  { designId: "settings.models", path: "/config?tab=models", heading: "Models", anchor: null },
  { designId: "settings.mcpServers.presets", path: "/config?tab=mcp", heading: "MCP Servers", anchor: null },
  { designId: "history.list", path: "/history", heading: "History", anchor: "history-new-chat" },
  { designId: "dashboard.stats", path: "/dashboard", heading: "Dashboard", anchor: "dashboard-main" },
  { designId: "settings.providers.connectForm", path: "/config?tab=models", heading: "Custom OpenAI-compatible provider", anchor: null },
  { designId: "settings.generalAdvanced", path: "/config?tab=settings", heading: "User Settings", anchor: null },
  { designId: "settings.providers.usageDashboard", path: "/config?tab=providers", heading: "Providers", anchor: null },
  { designId: "settings.tools.readSearch", path: "/config?tab=tools", heading: "Read and search", anchor: null },
  { designId: "settings.tools.makeChanges", path: "/config?tab=tools", heading: "Make changes", anchor: null },
  { designId: "settings.webSearch", path: "/config?tab=websearch", heading: "Web search", anchor: null },
  { designId: "settings.mcpServers.serverCard", path: "/config?tab=mcp", heading: "MCP Servers", anchor: null },
  { designId: "settings.rulesPrompts", path: "/config?tab=rules", heading: "Rules", anchor: null },
  { designId: "settings.memory", path: "/config?tab=memory", heading: "Memory", anchor: null },
  { designId: "settings.diagnostics", path: "/config?tab=diagnostics", heading: "Diagnostics", anchor: null },
  { designId: "settings.permissions", path: "/config?tab=permissions", heading: "Permissions", anchor: null },
  { designId: "settings.indexing", path: "/config?tab=indexing", heading: "Codebase search", anchor: null },
  { designId: "settings.appearance", path: "/config?tab=settings", heading: "Appearance", anchor: null },
  { designId: "settings.experimental", path: "/config?tab=settings", heading: "Experimental", anchor: null },
  { designId: "settings.models.rolesCustomProvider", path: "/config?tab=models", heading: "Models", anchor: null },
  { designId: "settings.configs", path: "/config?tab=configs", heading: "Configs", anchor: null },
  { designId: "settings.help", path: "/config?tab=help", heading: "Help Center", anchor: null },
] as const;

for (const screen of batchScreens) {
  test(`${screen.designId} screen geometry token and axe`, async ({ page }) => {
    if (screen.path !== "/") {
      await page.evaluate((path) => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { messageType: "navigateTo", messageId: "design-nav", data: { path } },
            origin: window.location.origin,
          }),
        );
      }, screen.path);
    }
    const target = screen.heading
      ? page.getByRole("heading", { name: screen.heading }).first()
      : page.getByTestId(screen.anchor!);
    await expect(target).toBeVisible({ timeout: 15_000 });
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
    const results = await new AxeBuilder({ page }).analyze();
    for (const v of results.violations) {
      console.log(`axe ${screen.designId} ${v.id} (${v.impact},${v.nodes.length})`);
      for (const n of v.nodes.slice(0, 3)) console.log(`  ${JSON.stringify(n.target)} ${n.html.slice(0, 200)}`);
    }
    expect(results.violations).toEqual([]);
  });
}

async function expectAxeClean(page: any, label: string) {
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter((a: any) => a.effect?.getTiming?.().iterations !== Infinity);
    await Promise.race([
      Promise.all(finite.map((a: any) => a.finished.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
  });
  const results = await new AxeBuilder({ page }).analyze();
  for (const v of results.violations) {
    console.log("axe", label, v.id, v.impact, v.nodes.length);
    for (const n of v.nodes.slice(0, 3)) console.log(JSON.stringify(n.target), n.html.slice(0, 200));
  }
  expect(results.violations).toEqual([]);
}

async function expectInsideViewport(locator: any) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
  expect(box!.y + box!.height).toBeLessThanOrEqual(920);
}


async function navigateTo(page: any, path: string, id: string) {
  await page.evaluate(
    ({ path, id }: any) => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { messageType: "navigateTo", messageId: id, data: { path } },
          origin: window.location.origin,
        }),
      );
    },
    { path, id },
  );
}

async function sendPrompt(page: any, text: string) {
  const editor = page
    .getByTestId("continue-input-box-main-editor-input")
    .locator('[contenteditable="true"]')
    .first();
  await editor.fill(text);
  await page
    .getByTestId("continue-input-box-main-editor-input")
    .getByTestId("submit-input-button")
    .click();
}

async function mockToolTurn(page: any, name: string, args: unknown, toolResult: unknown, finalText: string) {
  await page.evaluate(
    ({ name, args, toolResult, finalText }: any) => {
      let turn = 0;
      (window as any).__continueE2EReply = () => {
        turn += 1;
        if (turn === 1) {
          return [
            {
              role: "assistant",
              content: "",
              toolCalls: [
                {
                  id: crypto.randomUUID(),
                  type: "function",
                  function: { name, arguments: JSON.stringify(args) },
                },
              ],
            },
          ];
        }
        return [{ role: "assistant", content: finalText }];
      };
      (window as any).__continueE2EToolCall = () => toolResult;
    },
    { name, args, toolResult, finalText },
  );
}

test("chat.composer.toolbar.states idle disabled, text enabled, mode model context visible", async ({ page }) => {
  const submit = page.getByTestId("submit-input-button");
  await expect(submit).toBeDisabled();
  await expect(page.getByTestId("mode-select-button")).toBeVisible();
  await expect(page.getByTestId("model-select-button")).toBeVisible();
  await expectInsideViewport(page.getByTestId("mode-select-button"));
  await expectInsideViewport(page.getByTestId("model-select-button"));
  await expectInsideViewport(submit);
  const editor = page.getByTestId("continue-input-box-main-editor-input").locator("[contenteditable=true]").first();
  await editor.fill("Toolbar state check");
  await expect(submit).toBeEnabled();
  await expect(submit).toContainText("Send");
  await expectAxeClean(page, "chat.composer.toolbar.states");
});

test("menus.composer.modeModelSlash mode model and slash menus open and Escape closes", async ({ page }) => {
  await page.getByTestId("mode-select-button").click();
  await expect(page.getByRole("option", { name: /Chat .*mode/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Plan mode/ })).toBeVisible();
  await expect(page.getByRole("option", { name: /Agent mode/ })).toBeVisible();
  await expectInsideViewport(page.getByRole("option", { name: /Agent mode/ }));
  await expectAxeClean(page, "menus.composer.modeModelSlash mode");
  await page.getByRole("listbox").press("Escape");
  await expect(page.getByRole("option")).toHaveCount(0);
  await page.getByTestId("model-select-button").click();
  await expect(page.getByRole("option", { name: /E2E Mock Model/ })).toBeVisible();
  await expectAxeClean(page, "menus.composer.modeModelSlash model");
  await page.getByRole("listbox").press("Escape");
  await expect(page.getByRole("option")).toHaveCount(0);
  const editor = page.getByTestId("continue-input-box-main-editor-input").locator("[contenteditable=true]").first();
  await editor.click();
  await page.keyboard.type("/");
  await expect(page.getByTestId("slash-command-dropdown-item").first()).toContainText("compact");
  await expectInsideViewport(page.getByTestId("slash-command-dropdown-item").first());
  await page.keyboard.press("Escape");
});

test("config.chatTabs.sections tabs switch sections", async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { messageType: "navigateTo", messageId: "design-nav-h02", data: { path: "/config?tab=models" } }, origin: window.location.origin }));
  });
  await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Models" }).first()).toBeVisible();
  await expectInsideViewport(page.getByRole("navigation", { name: "Settings" }));
  await page.getByText("Tools", { exact: true }).first().click();
  await expect(page.getByRole("heading", { name: "Read and search" })).toBeVisible({ timeout: 15_000 });
  await expectAxeClean(page, "config.chatTabs.sections");
});

test.skip("behavior.shellExplorerEditorSave desktop shell only, no frontend mount", async () => {});
test.skip("behavior.bottomPanelTerminalLogsPalette desktop shell only, no frontend mount", async () => {});
test.skip("behavior.appendix.shellEditor duplicates F01 desktop shell, no frontend mount", async () => {});
test.skip("behavior.appendix.editorPanelPalette duplicates F02 desktop shell, no frontend mount", async () => {});

test("behavior.chatSendQueueStopMode behavior.appendix.chatComposerPlan mode cycle, send, queue, stop", async ({ page }) => {
  const modeButton = page.getByTestId("mode-select-button");
  await expect(modeButton).toContainText("Agent");
  await page.keyboard.press("Control+.");
  await expect(modeButton).toContainText("Chat");
  await page.keyboard.press("Control+.");
  await expect(modeButton).toContainText("Plan");
  await page.keyboard.press("Control+.");
  await expect(modeButton).toContainText("Agent");
  await page.evaluate(() => { (window as any).__continueE2EReplyDelayMs = 20_000; });
  const editor = page.getByTestId("continue-input-box-main-editor-input").locator("[contenteditable=true]").first();
  const submit = page.getByTestId("continue-input-box-main-editor-input").getByTestId("submit-input-button");
  await editor.fill("Behavior first prompt");
  await submit.click();
  const stop = page.getByRole("button", { name: /^Stop/ }).first();
  await expect(stop).toBeVisible();
  await editor.fill("Behavior queued prompt");
  await expect(submit).toContainText("Queue");
  await submit.click();
  await expect(page.getByTestId("queue-count-badge")).toHaveText("1");
  await stop.click();
  const clearQueue = page.getByRole("button", { name: "Stop, clear queue" });
  if (await clearQueue.isVisible().catch(() => false)) await clearQueue.click();
  await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);
  await expectAxeClean(page, "behavior.chatSendQueueStopMode");
});

test("behavior.approvalsPermissionsMcpTrust permission mode switch and MCP section", async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { messageType: "navigateTo", messageId: "behavior-perm", data: { path: "/config?tab=permissions" } }, origin: window.location.origin }));
  });
  await expect(page.getByRole("heading", { name: "Permissions" }).first()).toBeVisible();
  const manual = page.getByRole("radio", { name: /Manual/ });
  const smart = page.getByRole("radio", { name: /Smart/ });
  await manual.click();
  await expect(manual).toBeChecked();
  await smart.click();
  await expect(smart).toBeChecked();
  await expectAxeClean(page, "behavior.approvalsPermissionsMcpTrust permissions");
  await page.evaluate(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { messageType: "navigateTo", messageId: "behavior-mcp", data: { path: "/config?tab=mcp" } }, origin: window.location.origin }));
  });
  await expect(page.getByRole("heading", { name: "MCP Servers" }).first()).toBeVisible();
  await expectAxeClean(page, "behavior.approvalsPermissionsMcpTrust mcp");
});

test("behavior.modelSettingsHistoryDialogs behavior.appendix.configHistoryDialogs history search, clear dialog cancel, Escape back", async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(new MessageEvent("message", { data: { messageType: "navigateTo", messageId: "behavior-history", data: { path: "/history" } }, origin: window.location.origin }));
  });
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await page.getByLabel("Search past sessions").fill("no such session xyz");
  await expectAxeClean(page, "behavior.modelSettingsHistoryDialogs history");
  await page.getByRole("button", { name: "Clear chats" }).click();
  await expect(page.getByText("Clear sessions")).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Clear sessions")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chat-main")).toBeVisible();
});

test("missing.dialogs.confirmationErrorFeedback confirmation cancel and feedback dialog", async ({ page }) => {
  await navigateTo(page, "/history", "missing-x05-history");
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await page.getByRole("button", { name: "Clear chats" }).click();
  await expect(page.getByText("Clear sessions")).toBeVisible();
  await expectInsideViewport(page.getByText("Clear sessions"));
  await expectAxeClean(page, "missing.dialogs.confirmationErrorFeedback confirmation");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Clear sessions")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("chat-main")).toBeVisible();
  await page.evaluate(() => localStorage.setItem("mainTextEntryCounter", "300"));
  await sendPrompt(page, "Feedback dialog check");
  await expect(page.getByText("Help us improve Continue")).toBeVisible({ timeout: 15_000 });
  await expectAxeClean(page, "missing.dialogs.confirmationErrorFeedback feedback");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await expect(page.getByText("Help us improve Continue")).toBeHidden();
});

test("missing.contextXray.runDetails context meter opens X-Ray dialog", async ({ page }) => {
  await sendPrompt(page, "Context xray check");
  await expect(page.getByText("E2E assistant response")).toBeVisible({ timeout: 15_000 });
  const meter = page.getByTestId("continue-input-box-main-editor-input").getByTestId("context-xray-button");
  await expect(meter).toBeVisible();
  await expectInsideViewport(meter);
  await meter.click();
  await expect(page.getByTestId("context-xray-sections")).toBeVisible({ timeout: 15_000 });
  await expectAxeClean(page, "missing.contextXray.runDetails");
  await page.getByRole("button", { name: "Close dialog" }).click();
  await expect(page.getByTestId("context-xray-sections")).toBeHidden();
});

test("missing.stats.analytics tokens tables render", async ({ page }) => {
  await navigateTo(page, "/stats", "missing-x13-stats");
  await expect(page.getByRole("heading", { name: "Tokens per Day" })).toBeVisible({ timeout: 15_000 });
  await page.getByRole("heading", { name: "Tokens per Model" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("heading", { name: "Tokens per Model" })).toBeVisible();
  await expectInsideViewport(page.getByRole("heading", { name: "Tokens per Day" }));
  await expectAxeClean(page, "missing.stats.analytics");
});

test("missing.chatChrome.threadStates bubble, response, find widget", async ({ page }) => {
  await sendPrompt(page, "Chrome thread check");
  await expect(page.getByText("Chrome thread check")).toBeVisible();
  await expect(page.getByText("E2E assistant response")).toBeVisible({ timeout: 15_000 });
  await expectInsideViewport(page.getByText("Chrome thread check"));
  await page.keyboard.press("Meta+f");
  const find = page.getByLabel("Search in conversation");
  await expect(find).toBeVisible();
  await find.fill("assistant response");
  await expect(page.getByText(/1 result|No results/)).toBeVisible();
  await expectAxeClean(page, "missing.chatChrome.threadStates");
  await find.press("Escape");
  await expect
    .poll(async () => {
      const box = await find.boundingBox();
      return box ? box.y + box.height : 0;
    })
    .toBeLessThanOrEqual(1);
});

test("missing.changesReview.editedFilesDiff panel minimizes, review does not auto-open", async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          messageType: "updateApplyState",
          messageId: "missing-x06",
          data: {
            streamId: "x06-stream",
            filepath: "/workspace/src/total.ts",
            status: "done",
            txId: "x06-tx",
            originalFileContent: "before",
            fileContent: "after",
            numDiffs: 1,
          },
        },
        origin: window.location.origin,
      }),
    );
  });
  const panel = page.getByTestId("changes-panel");
  await expect(panel).toBeVisible({ timeout: 15_000 });
  await expect(panel).toContainText("total.ts");
  await expect(page.getByText("Pending review")).toHaveCount(0);
  await expect(page.getByTestId("chat-main")).toBeVisible();
  const toggle = panel.getByRole("button", { name: /Changes/ }).first();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(panel.getByText("total.ts")).toHaveCount(0);
  await toggle.click();
  await expect(panel.getByText("total.ts")).toBeVisible();
  await expectAxeClean(page, "missing.changesReview.editedFilesDiff");
});

test("missing.composerExtras.toolRailStatus tool rail, status row, queue remainder", async ({ page }) => {
  const rail = page.getByTestId("tool-rail");
  await expect(rail).toBeVisible();
  await expectInsideViewport(rail);
  await expect(page.getByTestId("mode-select-button")).toBeVisible();
  await expect(page.getByTestId("model-select-button")).toBeVisible();
  await sendPrompt(page, "Composer extras check");
  await expect(page.getByText("E2E assistant response")).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByTestId("continue-input-box-main-editor-input").getByTestId("context-xray-button"),
  ).toBeVisible();
  await expectAxeClean(page, "missing.composerExtras.toolRailStatus");
});

test("missing.toolCallRows.approvalTerminalCode approval, tool row, code block", async ({ page }) => {
  await mockToolTurn(
    page,
    "edit_file",
    { filepath: "/workspace/src/total.ts", changes: "fix sum" },
    { contextItems: [{ name: "Edit", description: "", content: "edited" }] },
    "Done.\n\n```ts\nconst total = 3;\n```",
  );
  await sendPrompt(page, "Edit the total");
  const approve = page.getByTestId(/^accept-tool-call-button-/);
  await expect(approve).toBeVisible({ timeout: 15_000 });
  await expectInsideViewport(approve);
  await approve.click();
  await expect(page.getByText("const total = 3;")).toBeVisible({ timeout: 15_000 });
  await expectAxeClean(page, "missing.toolCallRows.approvalTerminalCode");
});

test("missing.notices.gentleCards host notice card dismiss", async ({ page }) => {
  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          messageType: "host/notice",
          messageId: "missing-x02",
          data: {
            id: "missing-x02-notice",
            level: "warning",
            title: "Design notice",
            message: "A gentle card for conformance",
          },
        },
        origin: window.location.origin,
      }),
    );
  });
  await expect(page.getByText("Design notice")).toBeVisible({ timeout: 15_000 });
  await page.getByRole("button", { name: "Expand notification" }).click();
  await expect(page.getByText("A gentle card for conformance")).toBeVisible();
  await expectInsideViewport(page.getByText("A gentle card for conformance"));
  await expectAxeClean(page, "missing.notices.gentleCards");
  await page.getByRole("button", { name: "Close notification" }).first().click();
  await expect(page.getByText("A gentle card for conformance")).toHaveCount(0);
});

test("missing.onboarding.addModelMemory quickstart onboarding tabs", async ({ page }) => {
  await navigateTo(page, "/config?tab=help", "missing-x14-help");
  await expect(page.getByRole("heading", { name: "Help Center" })).toBeVisible({ timeout: 15_000 });
  await page.getByText("Quickstart", { exact: true }).click();
  const card = page.getByTestId("onboarding-card");
  await expect(card).toBeVisible({ timeout: 15_000 });
  await expectInsideViewport(card);
  await expectAxeClean(page, "missing.onboarding.addModelMemory api tab");
  const localTab = card.getByRole("button", { name: /Local/ }).first();
  if (await localTab.isVisible().catch(() => false)) {
    await localTab.click();
    await expectAxeClean(page, "missing.onboarding.addModelMemory local tab");
  }
});

test("missing.workers.delegateRecovered delegate worker row renders", async ({ page }) => {
  await mockToolTurn(
    page,
    "delegate_research",
    { tasks: [{ title: "Trace callers", prompt: "trace" }] },
    {
      contextItems: [
        {
          name: "Delegate Research",
          description: "results",
          content: JSON.stringify({
            runId: "run-x10",
            createdAt: 1,
            workers: [
              {
                workerId: "w1",
                title: "Trace callers",
                modelTitle: "E2E Mock Model",
                modelLocation: "Local",
                elapsedMs: 5000,
                tokensUsed: 120,
                contextTokens: 900,
                toolsAllowed: ["ls", "grep_search", "submit_result"],
                toolsCalled: ["grep_search"],
                validationFailures: 0,
                status: "completed",
              },
            ],
          }),
        },
      ],
    },
    "Worker finished.",
  );
  await sendPrompt(page, "Delegate research");
  await expect(page.getByTestId("worker-rows")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("worker-row-w1")).toContainText("Trace callers");
  await expect(page.getByText("Worker finished.")).toBeVisible({ timeout: 15_000 });
  await expectAxeClean(page, "missing.workers.delegateRecovered");
});

test("missing.bottomPanel.planPanel plan panel part only", async ({ page }) => {
  await mockToolTurn(
    page,
    "create_plan",
    {
      title: "Fix the total",
      objective: "Correct totals",
      summary: "Fix the sum",
      tasks: [{ title: "Fix sum", description: "Correct the sum", check: { command: "npm test" } }],
    },
    { contextItems: [{ name: "Plan", description: "", content: "created" }] },
    "The plan is ready.",
  );
  await page.getByTestId("mode-select-button").click();
  await page.getByRole("option", { name: /^Plan mode/ }).click();
  await sendPrompt(page, "Plan the fix");
  await expect(page.getByTestId("plan-panel")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Plan 0 of 1 done")).toBeVisible();
  await expect(page.getByTestId("plan-panel").getByText("Fix sum")).toBeVisible();
  await expectInsideViewport(page.getByTestId("plan-panel"));
  await expectAxeClean(page, "missing.bottomPanel.planPanel");
});

test.skip("missing.editorExtras.previewAutocompleteBinary deferred to akho-code-editor", async () => {});
test.skip("missing.nativeMenus.extensionBridge deferred to akho-chrome-extension", async () => {});
test.skip("missing.computerControl.consent dropped, split removed xdotool control", async () => {});

test("activity.a01.mainWorkspace throughput web bytes intent autonomous context", async ({ page }) => {
  await page.evaluate(() => {
    let turn = 0;
    (window as any).__continueE2EReply = () => {
      turn += 1;
      if (turn === 1) {
        return [
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "web-e2e-1",
                type: "function",
                function: {
                  name: "search_web",
                  arguments: JSON.stringify({ query: "akho metrics" }),
                },
              },
            ],
          },
        ];
      }
      return [
        { role: "assistant", content: "Metrics answer." },
        {
          role: "assistant",
          content: "",
          metrics: {
            inputTokens: 100,
            outputTokens: 84,
            durationMs: 2500,
            decodeMs: 2000,
            throughputTokensPerSecond: 42,
            throughputBasis: "decode",
          },
        },
      ];
    };
    (window as any).__continueE2EToolDelayMs = 1500;
    (window as any).__continueE2EToolEvents = () => [
      {
        messageType: "toolCallWebActivity",
        data: {
          toolCallId: "web-e2e-1",
          webActivity: { state: "active", bytesOut: 128 },
        },
      },
    ];
    (window as any).__continueE2EToolCall = () => ({
      contextItems: [
        { name: "Web", description: "", content: "Source: Exa\nresult" },
      ],
      webActivity: { state: "rate-limited", bytesIn: 2048, bytesOut: 256 },
    });
  });
  await expect(page.getByTestId("autonomous-badge")).toHaveCount(0);
  await sendPrompt(page, "Search metrics");
  await page.getByTestId(/^accept-tool-call-button-/).click({ timeout: 15_000 });
  await expect(page.getByTestId("activity-intent")).toHaveText(
    'Searching the web for "akho metrics".',
    { timeout: 15_000 },
  );
  const webChip = page.getByTestId("web-activity-chip");
  await expect(webChip).toHaveAttribute("data-state", "active");
  await expect(webChip).toContainText("↑ 128 B");
  await expect(webChip).toHaveAttribute("title", /Web search active, 128 B out/);
  await expect(page.getByTestId("tool-rail-search_web")).toHaveAttribute("data-web-active", "true");
  await expect(page.getByText("Metrics answer.")).toBeVisible({ timeout: 15_000 });
  await expect(webChip).toHaveAttribute("data-state", "rate-limited");
  await expect(webChip).toContainText("⚠↑ 256 B↓ 2.0 KB");
  await expect(webChip).toHaveAttribute("title", /rate limited, 256 B out, 2\.0 KB in/);
  await expect(page.getByTestId("tool-rail-web-engine")).toBeVisible();
  await expect(page.getByTestId("throughput-chip")).toHaveCount(0);
  const throughput = page.getByTestId("session-metrics");
  await expect(throughput).toContainText("42.0");
  await expect(throughput).toHaveAttribute(
    "aria-label",
    /42\.0 tokens per second/,
  );
  await expectInsideViewport(throughput);
  await expectInsideViewport(webChip);
  await expect(
    page.getByTestId("continue-input-box-main-editor-input").getByTestId("context-xray-button"),
  ).toBeVisible();
  await expectAxeClean(page, "activity.a01.mainWorkspace");
});

test("activity.a02.genericStates absent throughput web error autonomous on off", async ({ page }) => {
  await sendPrompt(page, "Plain answer please");
  await expect(page.getByText("E2E assistant response")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("throughput-chip")).toHaveCount(0);
  await expect(page.getByTestId("session-metrics")).toHaveCount(0);
  await expect(page.getByTestId("autonomous-badge")).toHaveCount(0);
  await mockToolTurn(
    page,
    "fetch_url_content",
    { url: "https://example.com" },
    {
      contextItems: [{ name: "Web", description: "", content: "failed" }],
      webActivity: { state: "error", bytesIn: 512, bytesOut: 64 },
    },
    "Fetch failed honestly.",
  );
  await sendPrompt(page, "Fetch the page");
  await page.getByTestId(/^accept-tool-call-button-/).click({ timeout: 15_000 });
  await expect(page.getByText("Fetch failed honestly.")).toBeVisible({ timeout: 15_000 });
  const webChip = page.getByTestId("web-activity-chip");
  await expect(webChip).toHaveAttribute("data-state", "error");
  await expect(webChip).toContainText("⚠↑ 64 B↓ 512 B");
  await expect(webChip).toHaveAttribute("title", /Web search error, 64 B out, 512 B in/);
  await navigateTo(page, "/config?tab=permissions", "activity-a02-permissions");
  await expect(page.getByRole("heading", { name: "Permissions" }).first()).toBeVisible();
  await page.getByRole("radio", { name: /Autonomous/ }).click();
  await navigateTo(page, "/", "activity-a02-chat");
  const badge = page.getByTestId("autonomous-badge");
  await expect(badge).toContainText("Autonomous ON", { timeout: 15_000 });
  await expectInsideViewport(badge);
  await expectAxeClean(page, "activity.a02.genericStates autonomous on");
  await navigateTo(page, "/config?tab=permissions", "activity-a02-permissions-off");
  await expect(page.getByRole("heading", { name: "Permissions" }).first()).toBeVisible();
  await page.getByRole("radio", { name: /Smart/ }).click();
  await navigateTo(page, "/", "activity-a02-chat-off");
  await expect(page.getByTestId("autonomous-badge")).toHaveCount(0, { timeout: 15_000 });
});

test.skip("activity.a03.placementBehavior dropped, Computer Control dropped, approval rules under F05", async () => {});

test("design.components.fixed and fixed boards tokens geometry", async ({ page }) => {
  const fixed = registry.approvedTargets.filter((t: any) => t.approvedAt === "2026-12-30");
  expect(fixed.map((t: any) => t.penpot.boardName)).toEqual([
    "00 Tokens (canonical)",
    "01 Chat Idle / Empty (fixed)",
    "02 Chat Running + Plan + Queue (fixed)",
    "03 Settings \u00b7 Models (fixed)",
    "04 Components (fixed)",
  ]);
  const submit = page.getByTestId("submit-input-button");
  const box = await submit.boundingBox();
  expect(Math.round(box!.height)).toBe(36);
  expect(Math.round(box!.width)).toBe(88);
  const bodyBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  expect(bodyBg).toBe("rgb(7, 9, 13)");
  await navigateTo(page, "/config?tab=models", "fixed-models");
  await expect(page.getByRole("heading", { name: "Models" }).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: /Add server/ })).toBeVisible({ timeout: 15_000 });
  const addBox = await page.getByRole("button", { name: /Add server/ }).boundingBox();
  expect(Math.round(addBox!.height)).toBe(36);
  expect(Math.round(addBox!.width)).toBe(140);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});
