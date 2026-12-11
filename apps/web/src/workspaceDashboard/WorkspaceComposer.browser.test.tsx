import { setup } from "./workspaceDashboard.browser-fixtures";
import { RegistryContext } from "@effect/atom-react";
import { expect, it } from "vite-plus/test";

import { act, render } from "../../test/render";

import { project } from "./fixtures.test-support";

const { WorkspaceHomeRoute } = await import("./WorkspaceOutlet");

it("attaches Finder file copies without pasting their name and reports an incomplete image", async () => {
  const own = project("clipboard");
  const { registry, detailSubscription } = setup([], [own]);
  using _detail = detailSubscription;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  const editor = screen.getByRole("textbox", { name: "Ask Friday anything…" });
  const copied = new DataTransfer();
  copied.setData("text/plain", "notes.txt");
  copied.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
  const paste = new ClipboardEvent("paste", {
    clipboardData: copied,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    editor.element().dispatchEvent(paste);
  });
  expect(paste.defaultPrevented).toBe(true);
  await expect.element(editor).toHaveValue("");
  await expect.element(screen.getByRole("button", { name: "Remove notes.txt" })).toBeVisible();
  const unfinished = new DataTransfer();
  unfinished.items.add(new File([], "phone.png", { type: "image/png" }));
  await act(async () => {
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: unfinished, bubbles: true, cancelable: true }),
      );
  });
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The pasted image has not finished copying. Paste again in a moment.");
  await expect
    .element(screen.getByRole("button", { name: "Remove phone.png" }))
    .not.toBeInTheDocument();
});
