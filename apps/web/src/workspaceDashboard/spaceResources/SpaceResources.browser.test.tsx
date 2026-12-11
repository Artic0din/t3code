import type { ScopedProjectRef } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { fixtureProject, fixtureResources, otherEnvironment } from "./fixtures.test-support";
import { SpaceFiles, SpaceMeetings, useSpaceResources, type SpaceResourceData } from "./index";

function Panels({
  project = fixtureProject,
  data,
  feedPath,
  copies,
}: {
  readonly project?: ScopedProjectRef;
  readonly data?: SpaceResourceData;
  readonly feedPath?: string;
  readonly copies?: readonly ScopedProjectRef[];
}) {
  const options = {
    ...(data ? { data } : {}),
    ...(feedPath ? { feedPath } : {}),
    ...(copies ? { copies } : {}),
  };
  const resources = useSpaceResources(project, options);
  return (
    <>
      <SpaceFiles resources={resources} />
      <SpaceMeetings resources={resources} />
    </>
  );
}

it("S21: filters available file categories, keeps pinned docs and previews quoted CSV cells", async () => {
  await using screen = await render(<Panels data={fixtureResources} />);
  await expect
    .element(screen.getByRole("button", { name: "All 4" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("button", { name: "Tables 1" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Audio|Video/ })).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Tables 1" }).click();
  await expect.element(screen.getByRole("button", { name: "Release handoff.md" })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Release scope.md" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Smoke matrix.csv" }).click();
  const preview = screen.getByRole("region", { name: "File preview" });
  await expect.element(preview.getByRole("columnheader", { name: "Platform" })).toBeVisible();
  await expect.element(preview.getByRole("cell", { name: "Desktop, Intel" })).toBeVisible();
  await screen.getByRole("button", { name: "Pictures 1" }).click();
  await expect.element(preview).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Window diagram.svg" })).toBeVisible();
});

it("S20: renders static HTML in a restricted frame and an SVG as an image", async () => {
  const messages: string[] = [];
  const receive = (event: MessageEvent) => {
    if (event.data === "space-preview-script") messages.push(event.data);
  };
  window.addEventListener("message", receive);
  try {
    await using screen = await render(<Panels data={fixtureResources} />);
    await vi.waitFor(() => {
      const image = screen.container.querySelector<HTMLImageElement>('li img[alt=""]');
      expect(image?.naturalWidth).toBeGreaterThan(0);
      const frame = screen.container.querySelector<HTMLIFrameElement>("li iframe");
      expect(frame?.srcdoc).toContain("<h1>Release checklist</h1>");
      expect(frame?.getAttribute("sandbox")).toBe("");
      expect(frame?.closest("[inert]")).toBeTruthy();
    });
    await screen.getByRole("button", { name: "Checklist.html" }).click();
    await vi.waitFor(() => {
      const frame = screen.container.querySelector<HTMLIFrameElement>(
        'section[aria-label="File preview"] iframe[title="Checklist.html"]',
      );
      expect(frame?.getAttribute("sandbox")).toBe("");
      expect(frame?.hasAttribute("src")).toBe(false);
      expect(frame?.srcdoc).toContain("<h1>Release checklist</h1>");
      expect(frame?.srcdoc).toContain("default-src 'none'");
      expect(frame?.srcdoc).not.toMatch(
        /<script|<form|<img|http-equiv="refresh"|javascript:|onerror/i,
      );
    });
    await screen.getByRole("button", { name: "Window diagram.svg" }).click();
    await expect.element(screen.getByRole("img", { name: "Window diagram.svg" })).toBeVisible();
    await vi.waitFor(() => {
      const image = screen.container.querySelector<HTMLImageElement>(
        'img[alt="Window diagram.svg"]',
      );
      expect(image?.naturalWidth).toBeGreaterThan(0);
      expect(image?.src).toMatch(/^blob:/);
    });
    expect(screen.container.querySelector("svg script, iframe[title$='.svg']")).toBeNull();
    expect(messages).toEqual([]);
  } finally {
    window.removeEventListener("message", receive);
  }
});

it("S14: keeps files and decisions during lead changes and drops data when the environment changes", async () => {
  await using screen = await render(<Panels data={fixtureResources} />);
  await screen.getByRole("button", { name: "Tables 1" }).click();
  await screen.getByRole("button", { name: "Smoke matrix.csv" }).click();
  await screen.rerender(<Panels data={fixtureResources} />);
  await expect
    .element(
      screen
        .getByRole("region", { name: "File preview" })
        .getByRole("cell", { name: "Desktop, Intel" }),
    )
    .toBeVisible();
  await expect.element(screen.getByText(fixtureResources.meetings[0]!.decisions[0]!)).toBeVisible();

  await screen.rerender(<Panels project={otherEnvironment} data={fixtureResources} />);
  await expect.element(screen.getByText("No files yet.")).toBeVisible();
  await expect.element(screen.getByText("Not connected")).toBeVisible();
  await expect.element(screen.getByText("Installer review")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("region", { name: "File preview" }))
    .not.toBeInTheDocument();

  await screen.rerender(
    <Panels
      project={otherEnvironment}
      data={{ project: otherEnvironment, files: [], meetings: [] }}
    />,
  );
  await expect.element(screen.getByText("No files yet.")).toBeVisible();
  await expect.element(screen.getByText("No meetings yet.")).toBeVisible();

  const unfed = { ...fixtureResources, files: [], meetings: [] };
  await screen.rerender(<Panels data={{ ...unfed, notConnected: ["files", "meetings"] }} />);
  await expect.element(screen.getByText("Not connected").first()).toBeVisible();
  await expect.element(screen.getByText("Not connected").nth(1)).toBeVisible();
});

it("S17: renders offline feed states and ignores an old project's late response", async () => {
  const waiting = Promise.withResolvers<Response>();
  const fetch = vi.spyOn(window, "fetch").mockImplementation((input) => {
    const url = new URL(String(input));
    if (url.pathname === "/__space-test-feed") {
      return url.searchParams.get("environmentId") === fixtureProject.environmentId
        ? waiting.promise
        : Promise.resolve(new Response(null, { status: 503 }));
    }
    return Promise.reject(new Error("Unexpected resource request"));
  });
  try {
    const feedPath = "/__space-test-feed";
    await using screen = await render(<Panels feedPath={feedPath} />);
    await expect.element(screen.getByText("Loading files…")).toBeVisible();
    await screen.rerender(<Panels project={otherEnvironment} feedPath={feedPath} />);
    await expect.element(screen.getByText("No files yet.")).toBeVisible();
    await expect.element(screen.getByText("Not connected")).toBeVisible();
    waiting.resolve(Response.json(fixtureResources));
    await waiting.promise;
    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining("environmentId=laptop"),
      expect.objectContaining({ redirect: "error" }),
    );
    await expect.element(screen.getByText("Installer review")).not.toBeInTheDocument();
  } finally {
    fetch.mockRestore();
  }
});

it("S17: reads pinned documents and meeting recaps from every copy of a Space", async () => {
  using _mockFetch = vi.spyOn(window, "fetch").mockImplementation((input) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname === "/workspace-feeds.json")
      return Promise.resolve(new Response(null, { status: 404 }));
    const copy = url.searchParams.get("environmentId");
    if (copy === fixtureProject.environmentId)
      return Promise.resolve(Response.json(fixtureResources));
    return Promise.resolve(
      Response.json({
        project: otherEnvironment,
        files: [{ id: "handoff", name: "Remote handoff.md", pinned: true }],
        meetings: [
          {
            id: "review",
            title: "Remote meeting",
            heldAt: "2026-11-03T10:00:00.000Z",
            recap: "Review the translated screens.",
            decisions: [],
          },
        ],
      }),
    );
  });
  await using screen = await render(
    <Panels feedPath="/__space-test-feed" copies={[fixtureProject, otherEnvironment]} />,
  );
  await expect.element(screen.getByRole("button", { name: "Release handoff.md" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Remote handoff.md" })).toBeVisible();
  await expect.element(screen.getByText("Installer review")).toBeVisible();
  await expect.element(screen.getByText("Remote meeting")).toBeVisible();
});

it("tries again after a failed read", async () => {
  using _clock = fakeTimers();
  let working = false;
  const fetch = vi
    .spyOn(window, "fetch")
    .mockImplementation(async () =>
      working ? Response.json(fixtureResources) : new Response(null, { status: 503 }),
    );
  try {
    await using screen = await render(<Panels feedPath="/__space-test-feed" />);
    const shown = (text: string) =>
      vi.waitFor(() => expect(screen.getByText(text).query()).not.toBeNull());
    await shown("Files are unavailable.");
    working = true;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    await shown("Installer review");
  } finally {
    fetch.mockRestore();
  }
});
