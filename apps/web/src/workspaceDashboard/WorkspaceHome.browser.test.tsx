import { setup } from "./workspaceDashboard.browser-fixtures";

import { RunId } from "@t3tools/contracts";
import { RegistryContext } from "@effect/atom-react";
import { expect, it } from "vite-plus/test";

import { render } from "../../test/render";
import { project, shell } from "./fixtures.test-support";

const { WorkspaceHomeRoute } = await import("./WorkspaceOutlet");

it("omits an unknown account name, links to running chats and targets a real project", async () => {
  const own = project("work");
  const scratch = {
    ...project("internal"),
    isScratch: true as const,
    updatedAt: "2026-04-01T14:10:00Z",
  };
  const running = shell("Build preview", own, {
    status: "running",
    latestRunId: RunId.make("active"),
  });
  const { registry, detailSubscription, state } = setup([running], [scratch, own]);
  using _detail = detailSubscription;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  const title = screen.getByRole("heading", { level: 1 });
  await expect.element(title).toBeVisible();
  const heading = title.element();
  expect(heading.textContent?.trim()).toMatch(/^Good (morning|afternoon|evening)$/);
  expect(heading.querySelector("span")).toBeNull();
  const link = screen.getByRole("link", { name: /Build preview/ });
  expect(link.element().getAttribute("href")).toContain(encodeURIComponent(running.id));
  await screen.getByRole("textbox", { name: "Ask Friday anything…" }).fill("Check the build");
  await screen.getByRole("button", { name: "Open Friday draft" }).click();
  expect(state.openDraft).toHaveBeenCalledWith(
    { environmentId: own.environmentId, projectId: own.id },
    { prompt: "Check the build" },
  );
});

it("keeps a draggable desktop titlebar on Home without the navigation rail", async () => {
  const { registry, detailSubscription } = setup([], [project("work")]);
  using _detail = detailSubscription;
  await using screen = await render(
    <RegistryContext.Provider value={registry}>
      <WorkspaceHomeRoute hosted={false} />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByRole("heading", { level: 1 })).toBeVisible();
  const header = screen.container.querySelector<HTMLElement>(
    "[data-workspace-home-canvas] > header",
  );
  expect(header).not.toBeNull();
  expect(getComputedStyle(header!).getPropertyValue("-webkit-app-region")).toBe("drag");
  expect(header!.getBoundingClientRect().height).toBeGreaterThan(0);
});
