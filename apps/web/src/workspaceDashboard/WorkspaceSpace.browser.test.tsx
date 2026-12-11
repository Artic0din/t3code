import { setup } from "./workspaceDashboard.browser-fixtures";
import { RegistryContext } from "@effect/atom-react";
import { expect, it } from "vite-plus/test";

import { act, render } from "../../test/render";

import { local, project, remote } from "./fixtures.test-support";

const { WorkspaceSpace } = await import("./WorkspaceSpace");

it("clears the prompt and file when navigating between Spaces with the same id on different machines", async () => {
  const first = project("shared", local);
  const second = project("shared", remote);
  const { registry, detailSubscription } = setup([], [first, second]);
  using _detail = detailSubscription;
  const space = (p: typeof first) => (
    <RegistryContext.Provider value={registry}>
      <WorkspaceSpace projectRef={{ environmentId: p.environmentId, projectId: p.id }} />
    </RegistryContext.Provider>
  );
  await using screen = await render(space(first));
  const editor = screen.getByRole("textbox");
  await editor.fill("First machine only");
  const payload = new DataTransfer();
  payload.items.add(new File(["draft"], "first.txt", { type: "text/plain" }));
  await act(async () => {
    editor
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData: payload, bubbles: true, cancelable: true }),
      );
  });
  await expect.element(screen.getByRole("button", { name: "Remove first.txt" })).toBeVisible();
  await screen.rerender(space(second));
  await expect.element(editor).toHaveValue("");
  await expect
    .element(screen.getByRole("button", { name: "Remove first.txt" }))
    .not.toBeInTheDocument();
});
