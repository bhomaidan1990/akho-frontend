import type { Editor } from "@tiptap/react";
import { act, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { renderWithProviders } from "../../../util/test/render";
import { TipTapEditor } from "./TipTapEditor";

const created = vi.hoisted(() => ({ editors: [] as Editor[] }));

vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    useEditor: (...args: Parameters<typeof actual.useEditor>) => {
      const editor = actual.useEditor(...args);
      if (editor && !created.editors.includes(editor)) {
        created.editors.push(editor);
      }
      return editor;
    },
  };
});

it("keeps unseen image warning out of banner text, icon tooltip only", async () => {
  await renderWithProviders(
    <TipTapEditor
      availableSlashCommands={[]}
      isMainInput
      onEnter={() => {}}
      historyKey="chat"
      inputId="main"
    />,
  );
  await screen.findByTestId("editor-input-main");
  expect(screen.queryByTestId("unseen-images-notice")).toBeNull();

  act(() => {
    created.editors
      .at(-1)!
      .commands.insertContent({ type: "image", attrs: { src: "data:x" } });
  });

  expect(screen.queryByTestId("unseen-images-notice")).toBeNull();
  expect(screen.queryByText(/Attached images are not sent/)).toBeNull();
  expect(screen.queryByText(/cannot see images/)).toBeNull();
});
