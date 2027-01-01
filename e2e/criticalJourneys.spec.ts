import { expect, test } from "@playwright/test";
import { installMockHost } from "./mockHost";

const planTools = [
  ["create_plan", "allowedWithoutPermission"],
  ["update_plan", "allowedWithoutPermission"],
  ["run_terminal_command", "allowedWithPermission"],
].map(([name, defaultToolPolicy]) => ({
  type: "function",
  displayTitle: name,
  readonly: name !== "run_terminal_command",
  group: "Built-In",
  defaultToolPolicy,
  function: { name, description: name, parameters: { type: "object" } },
}));

test.beforeEach(async ({ page }) => {
  await installMockHost(page, planTools);
  await page.goto("/");
  await expect(page.getByTestId("chat-main")).toBeVisible();
  await expect(
    page.getByTestId("continue-input-box-main-editor-input"),
  ).toBeVisible();
});

test("streams a conversation and restores it after a webview reload", async ({
  page,
}) => {
  const editor = page
    .getByTestId("continue-input-box-main-editor-input")
    .locator('[contenteditable="true"]')
    .first();

  await editor.fill("Explain why regression tests matter.");
  await page.getByTestId("submit-input-button").click();

  await expect(page.getByText("E2E assistant response")).toBeVisible({
    timeout: 30_000,
  });
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as any).__continueE2EHostState.messages.some(
          (message: { messageType: string }) =>
            message.messageType === "llm/streamChat",
        ),
      ),
    )
    .toBe(true);
  await expect
    .poll(
      () =>
        page.evaluate(() =>
          Boolean((window as any).__continueE2EHostState.savedSession),
        ),
      { timeout: 10_000 },
    )
    .toBe(true);

  await page.reload();

  await expect(page.getByText("E2E assistant response")).toBeVisible({
    timeout: 30_000,
  });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state = (window as any).__continueE2EHostState;
        return state.messages.some(
          (message: { messageType: string; data?: { id?: string } }) =>
            message.messageType === "history/load" &&
            message.data?.id === state.savedSession?.sessionId,
        );
      }),
    )
    .toBe(true);
});

test("opens model settings through the host navigation contract", async ({
  page,
}) => {
  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          messageType: "navigateTo",
          messageId: "e2e-navigation",
          data: { path: "/config?tab=models" },
        },
      }),
    );
  });

  await expect(
    page.getByRole("heading", { name: "Models", exact: true }),
  ).toBeVisible();
});

test("behavior.planManualStartValidation plans, manual start, repairs a failed check and waits for review of a changed test", async ({
  page,
}) => {
  await page.evaluate(() => {
    const call = (name: string, args: unknown) => ({
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: crypto.randomUUID(),
          type: "function",
          function: { name, arguments: JSON.stringify(args) },
        },
      ],
    });
    const say = (content: string) => ({ role: "assistant", content });
    const complete = (messages: unknown) =>
      call("update_plan", {
        task_updates: [
          {
            task_id: JSON.stringify(messages).match(/task_id: ([\w-]+)/)![1],
            status: "completed",
          },
        ],
      });
    const turns = [
      () => [
        call("create_plan", {
          title: "Fix the total",
          objective: "Correct totals",
          summary: "Fix the sum",
          tasks: [
            {
              title: "Fix sum",
              description: "Correct the sum",
              check: { command: "npm test" },
            },
          ],
        }),
      ],
      () => [say("The plan is ready.")],
      (messages: unknown) => [say("All tests pass."), complete(messages)],
      (messages: unknown) => [say("Repaired it."), complete(messages)],
      () => [say("Final report: the task waits for your review.")],
    ];
    const exitCodes = [1, 0];
    (window as any).__continueE2EReply = ({ messages }: any) =>
      turns.shift()!(messages);
    (window as any).__continueE2EToolCall = () => ({
      contextItems: [
        {
          name: "Terminal",
          description: "",
          content: "Expected 3",
          exitCode: exitCodes.shift(),
        },
      ],
    });
  });

  await page.getByTestId("mode-select-button").first().click();
  await page.getByRole("option", { name: /^Plan mode/ }).click();
  await page
    .getByTestId("continue-input-box-main-editor-input")
    .locator('[contenteditable="true"]')
    .first()
    .fill("Fix the wrong total and wait for my approval before starting.");
  await page.getByTestId("submit-input-button").click();

  await expect(page.getByText("The plan is ready.")).toBeVisible();
  // Compact strip only: no big panel, edit form, or file path in chat.
  await expect(page.getByText("Plan 0 of 1 done")).toBeVisible();
  await expect(
    page.getByTestId("plan-panel").getByText("Fix sum"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit plan" })).toHaveCount(0);
  await page.getByTestId("start-plan-implementation").click();

  const approve = page.getByTestId(/^accept-tool-call-button-/);
  await expect(approve).toBeVisible();
  // One continuous chat: planning activity stays visible as
  // display-only history while the task runs in a fresh session.
  await expect(page.getByText("The plan is ready.")).toBeVisible();
  await approve.click();
  await expect(page.getByText("Plan 0 of 1 done")).toBeVisible();

  await expect(page.getByText("Repaired it.")).toBeVisible();
  await approve.click();
  await expect(
    page.getByText("passed, but its check was changed"),
  ).toBeVisible();
  await expect(page.getByText(/^Final report/)).toBeVisible();
  await expect(page.getByText("Plan 0 of 1 done")).toBeVisible();
  await expect(
    page.getByTestId("plan-panel").getByText("Fix sum"),
  ).toBeVisible();

  await page.getByText("Changes to the check").click();
  await expect(page.getByText("-expect(total).toBe(3)")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("review.png") });
  await page
    .getByRole("button", { name: "Accept and complete task 1" })
    .click();
  await expect(page.getByText("Plan 1 of 1 done")).toBeVisible();
});

test("long notification fits exact and smaller viewports with Resume visible", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1465, height: 930 });
  await page.evaluate(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          messageType: "host/notice",
          messageId: "viewport-notice",
          data: {
            id: "viewport-notice-card",
            level: "warning",
            title: "Plan partially completed",
            message:
              "Synthesis completed from verified evidence and disclosed the blocker.",
            details:
              "Review docs: Qwen VRAM allocation failed with 503. " +
              "Long blocker detail that must scroll inside the card. ".repeat(60),
            actions: [{ id: "resume", label: "Resume", style: "primary" }],
          },
        },
        origin: window.location.origin,
      }),
    );
  });
  const card = page.getByTestId("user-notice");
  await expect(card).toBeVisible({ timeout: 15_000 });
  const resume = page.getByRole("button", { name: "Resume" });
  const close = page.getByRole("button", { name: "Close notification" });
  for (const viewport of [
    { width: 1465, height: 930 },
    { width: 900, height: 500 },
  ]) {
    await page.setViewportSize(viewport);
    await expect(resume).toBeVisible();
    await expect(close).toBeVisible();
    for (const target of [card, resume, close]) {
      const box = await target.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
      expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height + 1);
    }
  }
  await page.getByRole("button", { name: "Expand notification" }).click();
  await expect(page.getByText(/Long blocker detail/)).toBeVisible();
  await expect(resume).toBeVisible();
  const expandedBox = await resume.boundingBox();
  expect(expandedBox!.y + expandedBox!.height).toBeLessThanOrEqual(501);
  await page.getByRole("button", { name: "Collapse notification" }).click();
  await expect(page.getByText(/Long blocker detail/)).toHaveCount(0);
  await expect(resume).toBeVisible();
});
