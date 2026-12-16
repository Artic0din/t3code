import { MessageId, RunId, ThreadId, type ScopedProjectRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { fixtureProject, fixtureResources, otherEnvironment } from "./fixtures.test-support";
import { makeThreadProjectionFixture } from "../../test-fixtures";
import { SpaceFiles, SpaceMeetings, useSpaceResources, type SpaceResourceData } from "./index";
import type { SpaceFile } from "./model";
import { filesFromThread } from "./spaceInventory";

const asset = vi.hoisted(() => ({ url: "" }));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Serve synthetic file URLs without signing a request against a real host.
vi.mock("/src/assets/assetUrls.ts", () => ({
  useAssetUrlState: (_environmentId: unknown, resource: { readonly disposition?: string }) => ({
    _tag: "Success",
    url: asset.url + (resource.disposition ? `/${resource.disposition}` : ""),
  }),
}));

function Panels({
  project = fixtureProject,
  data,
  feedPath,
  copies,
}: {
  readonly project?: ScopedProjectRef;
  readonly data?: SpaceResourceData;
  readonly feedPath?: string;
  readonly copies?: readonly (ScopedProjectRef & { readonly repository?: string })[];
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

it("keeps a preview open on a resource refresh and clears it on a different environment", async () => {
  await using screen = await render(<Panels data={fixtureResources} />);
  await screen.getByRole("button", { name: "Tables 1" }).click();
  await screen.getByRole("button", { name: "Smoke matrix.csv" }).click();
  await screen.rerender(
    <Panels
      data={{ ...fixtureResources, files: fixtureResources.files.map((file) => ({ ...file })) }}
    />,
  );
  await expect
    .element(
      screen
        .getByRole("region", { name: "File preview" })
        .getByRole("cell", { name: "Desktop, Intel" }),
    )
    .toBeVisible();
  await expect.element(screen.getByText(fixtureResources.meetings[0]!.decisions[0]!)).toBeVisible();

  await screen.rerender(<Panels project={otherEnvironment} data={fixtureResources} />);
  await expect.element(screen.getByText("Files are unavailable.")).toBeVisible();
  await expect.element(screen.getByText("Meetings are unavailable.")).toBeVisible();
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
    await expect.element(screen.getByText("Files are unavailable.")).toBeVisible();
    await expect.element(screen.getByText("Meetings are unavailable.")).toBeVisible();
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

it("reads an open Space's feed again each minute after an empty answer, one read at a time", async () => {
  const clockSet = Promise.withResolvers<void>();
  // What the server sends for a Space it knows nothing about.
  let answer = () =>
    clockSet.promise.then(() =>
      Response.json({
        project: fixtureProject,
        files: [],
        meetings: [],
        notConnected: ["files", "meetings"],
      }),
    );
  const fetch = vi.spyOn(window, "fetch").mockImplementation((input) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname === "/workspace-feeds.json")
      return Promise.resolve(new Response(null, { status: 404 }));
    return answer();
  });
  try {
    const reads = () =>
      fetch.mock.calls.filter(([input]) => String(input).includes("/__space-test-feed")).length;
    await using screen = await render(<Panels feedPath="/__space-test-feed" />);
    // The first read waits for the clock, so the minute it schedules runs on it.
    using _clock = fakeTimers();
    clockSet.resolve();
    await vi.waitFor(() =>
      expect(screen.getByText("Not connected").first().query()).not.toBeNull(),
    );
    expect(reads()).toBe(1);
    const slow = Promise.withResolvers<Response>();
    answer = () => slow.promise;
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(reads()).toBe(2);
    // A read still on its way holds the next one back.
    await act(() => vi.advanceTimersByTimeAsync(180_000));
    expect(reads()).toBe(2);
    slow.resolve(Response.json(fixtureResources));
    await vi.waitFor(() => expect(screen.getByText("Installer review").query()).not.toBeNull());
  } finally {
    fetch.mockRestore();
  }
});

it.each([
  { loading: true },
  { partial: true },
  { offline: ["Studio"] },
  { unavailable: ["Studio"] },
])("leaves the counts off files that are not all of them: %o", async (missing) => {
  await using screen = await render(
    <SpaceFiles
      resources={{ status: "ready", project: fixtureProject, data: fixtureResources }}
      {...missing}
    />,
  );
  await expect.element(screen.getByRole("button", { name: "All", exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("heading", { name: "Media & files", exact: true }))
    .toBeVisible();
});

it("requests a repository feed once across machines and reports partial outages", async () => {
  const copies = [
    { ...fixtureProject, repository: "example/repo" },
    { ...otherEnvironment, repository: "example/repo" },
    { ...otherEnvironment, projectId: fixtureProject.projectId, repository: "example/other" },
  ];
  const fetch = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input), window.location.origin);
    if (url.pathname === "/workspace-feeds.json") return new Response(null, { status: 404 });
    if (url.searchParams.get("repository") === "example/repo")
      return Response.json(fixtureResources);
    return new Response(null, { status: 503 });
  });
  try {
    await using screen = await render(<Panels feedPath="/__space-test-feed" copies={copies} />);
    await expect.element(screen.getByRole("button", { name: "Release handoff.md" })).toBeVisible();
    await expect.element(screen.getByText("Some files are unavailable.")).toBeVisible();
    await expect.element(screen.getByText("Installer review")).toBeVisible();
    const call = fetch.mock.calls.find(([url]) =>
      String(url).includes("repository=example%2Frepo"),
    );
    expect(JSON.parse(new URL(String(call?.[0])).searchParams.get("copies")!)).toEqual([
      { environmentId: otherEnvironment.environmentId, projectId: otherEnvironment.projectId },
    ]);
    expect(
      fetch.mock.calls.filter(([url]) => String(url).includes("repository=example%2Frepo")),
    ).toHaveLength(1);
  } finally {
    fetch.mockRestore();
  }
});

it("keeps attachment playback and focus while the signed URL renews", async () => {
  const wave = new ArrayBuffer(44 + 80_000);
  const header = new DataView(wave);
  header.setUint32(0, 0x52494646);
  header.setUint32(4, wave.byteLength - 8, true);
  header.setUint32(8, 0x57415645);
  header.setUint32(12, 0x666d7420);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 8000, true);
  header.setUint32(28, 8000, true);
  header.setUint16(32, 1, true);
  header.setUint16(34, 8, true);
  header.setUint32(36, 0x64617461);
  header.setUint32(40, 80_000, true);
  new Uint8Array(wave, 44).fill(128);
  using fetch = vi
    .spyOn(window, "fetch")
    .mockImplementation(
      async () => new Response(wave, { headers: { "content-type": "audio/wav" } }),
    );
  const file = {
    id: "recording",
    name: "Recording.wav",
    mimeType: "audio/wav",
    asset: {
      environmentId: fixtureProject.environmentId,
      resource: {
        _tag: "attachment" as const,
        attachmentId: "recording",
        fileName: "Recording.wav",
        mimeType: "audio/wav",
      },
    },
  };
  const panel = () => (
    <SpaceFiles
      resources={{ status: "ready", project: fixtureProject, data: fixtureResources }}
      files={[{ ...file }]}
    />
  );
  asset.url = "/__attachment/recording-v1";
  await using screen = await render(panel());
  await screen.getByRole("button", { name: file.name }).click();
  const preview = screen.getByRole("region", { name: "File preview" });
  await expect.element(preview).toHaveFocus();
  await vi.waitFor(() =>
    expect(screen.container.querySelector("audio")?.readyState).toBeGreaterThan(0),
  );
  const player = screen.container.querySelector("audio")!;
  const source = player.src;
  await player.play();
  asset.url = "/__attachment/recording-v2";
  await screen.rerender(panel());
  await expect.element(preview).toHaveFocus();
  expect(screen.container.querySelector("audio")).toBe(player);
  expect(player.src).toBe(source);
  expect(player.paused).toBe(false);
  expect(
    fetch.mock.calls.map(([url]) => String(url)).filter((url) => url.includes("recording")),
  ).toEqual(["/__attachment/recording-v1"]);
});

it.each<[string, Partial<SpaceFile>]>([
  ["date", { updatedAt: "2026-11-03T11:00:00.000Z" }],
  ["preview", { preview: { type: "text", text: "Second draft" } }],
])("reloads the open preview when a refresh changes its file's %s", async (_, change) => {
  let body = "First draft";
  using _fetch = vi
    .spyOn(window, "fetch")
    .mockImplementation(async (input) =>
      String(input).endsWith("/workspace-feeds.json")
        ? new Response(null, { status: 404 })
        : new Response(body, { headers: { "content-type": "text/plain" } }),
    );
  const file: SpaceFile = {
    id: "notes",
    name: "Notes.md",
    mimeType: "text/plain",
    updatedAt: "2026-11-03T10:00:00.000Z",
    preview: { type: "path", path: "/__notes" },
  };
  const panel = (shown: SpaceFile) => (
    <SpaceFiles resources={{ status: "disconnected", project: fixtureProject }} files={[shown]} />
  );
  await using screen = await render(panel(file));
  await screen.getByRole("button", { name: file.name }).click();
  const preview = screen.getByRole("region", { name: "File preview" });
  await expect.element(preview.getByText("First draft")).toBeVisible();
  body = "Second draft";
  await screen.rerender(panel({ ...file, ...change }));
  await expect.element(preview.getByText("Second draft")).toBeVisible();
});

it("rejects an attachment whose response type disagrees with its file type", async () => {
  asset.url = "/__attachment/table";
  using _fetch = vi
    .spyOn(window, "fetch")
    .mockResolvedValue(
      new Response("Column,Value\nRelease,Ready", { headers: { "content-type": "image/png" } }),
    );
  const file = {
    id: "bad-table",
    name: "Bad table.csv",
    mimeType: "text/csv",
    asset: {
      environmentId: fixtureProject.environmentId,
      resource: {
        _tag: "attachment" as const,
        attachmentId: "bad-table",
        fileName: "Bad table.csv",
        mimeType: "text/csv",
      },
    },
  };
  await using screen = await render(
    <SpaceFiles
      resources={{ status: "ready", project: fixtureProject, data: fixtureResources }}
      files={[file]}
    />,
  );
  await screen.getByRole("button", { name: file.name }).click();
  await expect.element(screen.getByText("Preview unavailable.")).toBeVisible();
  await expect.element(screen.getByRole("cell", { name: "Ready" })).not.toBeInTheDocument();
});

it.each([
  ["checklist.html", "text/html", "<h1>Release checklist</h1><script>alert(1)</script>"],
  [
    "diagram.svg",
    "image/svg+xml",
    '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>',
  ],
])("previews a chat's %s attachment without running it", async (name, mimeType, body) => {
  const threadId = ThreadId.make("release");
  const when = DateTime.makeUnsafe("2026-11-03T10:00:00.000Z");
  const files = filesFromThread(
    { environmentId: fixtureProject.environmentId, threadId },
    {
      ...makeThreadProjectionFixture(),
      messages: [
        {
          id: MessageId.make("prompt"),
          threadId,
          runId: null,
          nodeId: null,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "",
          attachments: [{ type: "file", id: name, name, mimeType, sizeBytes: body.length }],
          streaming: false,
          createdAt: when,
          updatedAt: when,
        },
      ],
    },
  );
  // T3's server sends a script-capable type as a download unless it was asked for inline.
  asset.url = "/__attachment";
  using _fetch = vi.spyOn(window, "fetch").mockImplementation(async (input) => {
    const type = String(input).endsWith("/inline") ? mimeType : "application/octet-stream";
    return new Response(body, { headers: { "content-type": type } });
  });
  await using screen = await render(
    <SpaceFiles resources={{ status: "disconnected", project: fixtureProject }} files={files} />,
  );
  await screen.getByRole("button", { name }).click();
  const preview = screen.getByRole("region", { name: "File preview" });
  if (mimeType === "text/html") {
    await vi.waitFor(() => {
      const frame = preview.element().querySelector("iframe");
      expect(frame?.srcdoc).toContain("<h1>Release checklist</h1>");
      expect(frame?.srcdoc).not.toContain("<script");
      expect(frame?.getAttribute("sandbox")).toBe("");
    });
  } else {
    await expect.element(preview.getByRole("img", { name })).toBeVisible();
  }
});

it("S19: labels each diff by file and chat and pages back through recent changes", async () => {
  const ref = { environmentId: fixtureProject.environmentId, threadId: ThreadId.make("release") };
  const files = Array.from({ length: 13 }, (_, index) => {
    const path = `change-${index + 1}.md`;
    return {
      id: path,
      name: path,
      thread: { ref, projectId: fixtureProject.projectId, title: "Release chat" },
      change: { ref, runId: RunId.make("run"), path },
    };
  });
  await using screen = await render(
    <SpaceFiles resources={{ status: "disconnected", project: fixtureProject }} files={files} />,
  );
  expect(screen.getByText("change-13.md").query()).toBeNull();
  await expect
    .element(screen.getByRole("link", { name: "Open diff for change-1.md in Release chat" }))
    .toBeVisible();
  await screen.getByRole("button", { name: "Show older changes" }).click();
  await expect
    .element(screen.getByRole("link", { name: "Open diff for change-13.md in Release chat" }))
    .toBeVisible();
});
