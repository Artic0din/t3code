// oxlint-disable effecttsgo/global-date -- Feed times are relative to the run.
// S: Spaces.
import type { Project, Thread } from "../backend.ts";
import { CHANGED_FILE, PROMPTS } from "../fake-agent.ts";
import { CATCH_UP, FILES, MEETING, PDF_WORDS, spaceFeed } from "../feeds.ts";
import { appCheck, assert, feedCheck, type Tools } from "../harness.ts";
import { AUTOMATION, PULL_REQUEST } from "../seed.ts";
import * as find from "../selectors.ts";

const AGE = /just now|\bnow\b|\d+\s?(s|m|h|d|sec|min|hr)\b|ago/i;

async function openSpace(t: Tools, project: Project, tab?: string) {
  await t.open(t.spacePath(project));
  await t.see(
    find.main(t.page).getByRole("heading", { name: project.title, level: 1 }),
    "the Space",
  );
  if (tab) await t.click(find.spaceTab(t.page, tab), `the ${tab} tab`);
}

/** A chat's or pull request's row in a Space. */
const row = (t: Tools, title: string) =>
  find.main(t.page).getByRole("listitem").getByRole("link").filter({ hasText: title });

/** The titles from `known` that the Space lists as chats, from the top. */
async function chatOrder(t: Tools, known: ReadonlyArray<string>) {
  const rows = await find.main(t.page).getByRole("listitem").getByRole("link").allInnerTexts();
  return rows.flatMap((text) => known.filter((title) => text.trim().startsWith(title)));
}

appCheck("spaces/lineage", async (t) => {
  const { atlasLead, atlasChild, newer } = t.world.threads;
  const titles = [atlasLead, atlasChild, newer].map(({ title }) => title);
  await openSpace(t, t.world.projects.atlas, "Chats");
  await t.see(row(t, newer.title), "the Space's chats");
  const order = (await chatOrder(t, titles)).join(" > ");
  assert(order === titles.join(" > "), `a lead's own threads are not grouped with it: ${order}`);
});

appCheck("spaces/leads-by-pin-and-name", async (t) => {
  const { atlasLead, namedLead } = t.world.threads;
  await t.open();
  for (const [space, lead] of [
    ["Atlas", atlasLead],
    ["Cobalt", namedLead],
  ] as const) {
    await t.click(find.spaceRow(t.page, space), `the ${space} Space`);
    await t.eventually(
      () => new URL(t.page.url()).pathname === t.threadPath(lead),
      `${space} does not take "${lead.title}" for its lead`,
    );
  }
});

appCheck("spaces/header", async (t) => {
  await openSpace(t, t.world.projects.borealis);
  const header = find
    .main(t.page)
    .getByRole("heading", { name: "Borealis", level: 1 })
    .locator("xpath=ancestor::header[1]");
  const icon = header.locator("svg, img").first();
  await t.see(icon, "the Space's icon");
  await t.see(header.getByText("Scenario"), "the machine it lives on");
  await t.see(header.getByText("2 PRs"), "its open pull requests");
});

appCheck("spaces/six-tabs", async (t) => {
  await openSpace(t, t.world.projects.atlas);
  const nav = find.main(t.page).getByRole("navigation", { name: "Space sections" });
  const names = ["Overview", "Chats", "PRs", "Files", "Meetings", "Automations"];
  const tabs = await find.controlNames(nav);
  assert(
    tabs.map((name) => name.replace(/\W*\d+$/, "").trim()).join() === names.join(),
    `the tabs are ${tabs.join(", ")}`,
  );
  await t.see(find.spaceTab(t.page, "Chats").getByText(/^\d+$/), "a count on Chats");
  await t.see(
    find.spaceTab(t.page, "Automations").getByText("1", { exact: true }),
    "a count on Automations",
  );
});

const serveSpace = (t: Tools, project: Project, feed: object = spaceFeed(project)) =>
  t.feeds.set("space", (request) =>
    request.url.searchParams.get("projectId") === project.projectId ? feed : {},
  );

feedCheck("spaces/catch-up", async (t) => {
  const { atlas } = t.world.projects;
  // Newer than the lead's last reply, so that it is the one to show. An hour later, I look.
  const wrote = Date.now() + 60 * 60_000;
  const catchUp = { text: CATCH_UP, updatedAt: new Date(wrote).toISOString() };
  serveSpace(t, atlas, { ...spaceFeed(atlas), catchUp });
  await t.page.clock.setFixedTime(wrote + 65 * 60_000);
  await openSpace(t, atlas);
  const main = find.main(t.page);
  await t.see(main.getByText(CATCH_UP), "what the lead wrote");
  await t.see(main.getByText(/(1 hour|1h|60m|an hour) ago|^1h$/), "how long ago it wrote it");
  await t.click(main.getByRole("link", { name: /lead chat/i }), "the link to the lead's chat");
  await t.page.waitForURL(`**${t.threadPath(t.world.threads.atlasLead)}`);
});

appCheck("spaces/waiting-cards", async (t) => {
  const { command, file, question } = t.world.threads;
  await openSpace(t, t.world.projects.atlas);
  await t.see(
    find.card(t.page, command.title).getByRole("button", { name: "Approve" }),
    "the approval that waits in this Space",
  );
  await t.see(find.card(t.page, question.title), "the question that waits in this Space");
  assert(!(await find.card(t.page, file.title).isVisible()), "another Space's card is here");
});

appCheck("spaces/chat-rows", async (t) => {
  const { atlasLead, newer } = t.world.threads;
  await openSpace(t, t.world.projects.atlas, "Chats");
  for (const thread of [atlasLead, newer]) {
    const chat = row(t, thread.title).first();
    await t.see(chat, thread.title);
    await t.see(
      chat.getByRole("img", { name: "Scenario" }).or(chat.getByText("Scenario")),
      "its machine",
    );
    assert(AGE.test(await chat.innerText()), `"${thread.title}" does not show its age`);
  }
  await t.see(row(t, atlasLead.title).getByText("Lead", { exact: true }), "the Lead badge");
  assert((await row(t, newer.title).getByText("Lead", { exact: true }).count()) === 0, "two leads");
});

appCheck("spaces/pull-request-rows", async (t) => {
  await openSpace(t, t.world.projects.borealis, "PRs");
  const pull = row(t, PULL_REQUEST.title).first();
  await t.see(pull, "the pull request");
  const text = await pull.innerText();
  assert(/\+412/.test(text) && /[-−]28/.test(text), "the size of the change is missing");
  const labels = await pull
    .locator("[aria-label], title")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label") ?? node.textContent).join(" "),
    );
  assert(
    /pass|check|success|green/i.test(`${text} ${labels}`),
    "the state of its checks is missing",
  );
});

/** A 2 by 2 pixel picture. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNkYPjPwMDAxAADMAAADQMBAzb5tmsAAAAASUVORK5CYII=";
const picture = (name: string) => ({
  name,
  mimeType: "image/png",
  buffer: Buffer.from(PNG, "base64"),
});

/** Hands the composer a picture the way a paste or a drop does. */
const transfer = (t: Tools, name: string, how: "paste" | "drop") =>
  find.composer(t.page).evaluate(
    (node, input) => {
      const bytes = Uint8Array.from(atob(input.png), (letter) => letter.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], input.name, { type: "image/png" }));
      const init = { bubbles: true, cancelable: true };
      if (input.how === "paste") {
        node.dispatchEvent(new ClipboardEvent("paste", { ...init, clipboardData: data }));
        return;
      }
      for (const type of ["dragenter", "dragover", "drop"]) {
        node.dispatchEvent(new DragEvent(type, { ...init, dataTransfer: data }));
      }
    },
    { png: PNG, name, how },
  );

const thumbnail = (t: Tools, name: string) =>
  find
    .composerForm(t.page)
    .getByRole("button", { name: new RegExp(`^Remove ${find.escape(name)}`) });

appCheck("spaces/paste-file", async (t) => {
  await openSpace(t, t.world.projects.atlas);
  await t.see(find.composer(t.page), "the composer");
  await transfer(t, "pasted.png", "paste");
  await t.see(thumbnail(t, "pasted.png"), "the pasted picture");
});

appCheck("spaces/drop-file", async (t) => {
  await openSpace(t, t.world.projects.atlas);
  await t.see(find.composer(t.page), "the composer");
  await transfer(t, "dropped.png", "drop");
  await t.see(thumbnail(t, "dropped.png"), "the dropped picture");
});

async function pick(t: Tools, ...names: ReadonlyArray<string>) {
  const chooser = t.page.waitForEvent("filechooser");
  await t.click(find.composerForm(t.page).getByRole("button", { name: /attach/i }), "the + button");
  await (await chooser).setFiles(names.map(picture));
}

appCheck("spaces/pick-file", async (t) => {
  await openSpace(t, t.world.projects.atlas);
  await pick(t, "picked.png");
  await t.see(thumbnail(t, "picked.png"), "the picked picture");
});

appCheck("spaces/removable-thumbnails", async (t) => {
  await openSpace(t, t.world.projects.atlas);
  await pick(t, "stays.png", "goes.png");
  const goes = thumbnail(t, "goes.png");
  await t.see(goes, "the picture");
  const image = find.composerForm(t.page).locator("img").first();
  await t.eventually(
    () => image.evaluate((node) => (node as HTMLImageElement).naturalWidth > 0),
    "the picture has no thumbnail",
  );
  await t.click(goes, "the thumbnail's remove button");
  await t.gone(goes, "the removed picture");
  await t.see(thumbnail(t, "stays.png"), "the other picture");
});

appCheck("spaces/upload-pipeline", async (t) => {
  const { atlas } = t.world.projects;
  const prompt = "Describe the attached picture";
  const before = new Set((await t.backend.snapshot()).threads.map((thread) => thread.id));
  await openSpace(t, atlas);
  await pick(t, "sent.png");
  await find.composer(t.page).fill(prompt);
  await find.composer(t.page).press("Enter");
  // It becomes a T3 draft, which I send.
  const send = t.page.getByRole("button", { name: /^(Submit|Send) message/ });
  await t.see(
    t.page.getByText("sent.png").or(t.page.getByRole("img", { name: /sent\.png/ })),
    "the picture in T3's draft",
    8_000,
  );
  await t.eventually(() => send.isEnabled(), "the draft cannot be sent", 8_000);
  await t.click(send, "Send");
  try {
    await t.eventually(
      () =>
        t.backend
          .agentLog()
          .some((entry) => entry.prompt.includes(prompt) && entry.kinds.includes("image")),
      "the picture did not reach the agent",
      10_000,
    );
  } finally {
    for (const thread of (await t.backend.snapshot()).threads) {
      if (!before.has(thread.id)) {
        t.adopt({ ...atlas, threadId: thread.id, title: thread.title });
      }
    }
  }
});

appCheck("spaces/survives-rollover", async (t) => {
  const { dune } = t.world.projects;
  const { backend } = t;
  const pin = (thread: Thread) =>
    backend.dispatch({ type: "thread.pin", threadId: thread.threadId, orderKey: "a2" });
  serveSpace(t, dune);
  const first = await t.thread(dune, "Dune lead", PROMPTS.change);
  await pin(first);
  const child = await backend.fork(first, "Write the dune notes");
  t.adopt(child);
  const pull = { number: 51, title: "Dune map", additions: 3, deletions: 1 };
  await backend.linkPullRequest(first, pull);

  const contents = {
    Files: async () => {
      const text = await find.main(t.page).innerText();
      if (text.includes("Loading files")) return [];
      return text.match(/[\w -]+\.(md|svg|csv|html|wav|pdf)\b/g) ?? [];
    },
    PRs: () => chatOrder(t, [pull.title]),
    Chats: () => chatOrder(t, [child.title]),
  };
  const tabs = Object.entries(contents);
  const badge = (thread: Thread) => row(t, thread.title).getByText("Lead", { exact: true });
  const read = async (list: () => Promise<ReadonlyArray<string>>) =>
    [...new Set(await list())].toSorted().join(", ");
  await openSpace(t, dune);
  const before = new Map<string, string>();
  for (const [tab, list] of tabs) {
    await t.click(find.spaceTab(t.page, tab), tab);
    await t.eventually(async () => {
      before.set(tab, await read(list));
      return before.get(tab);
    }, `the Space has no ${tab} of its first lead`);
  }
  await t.see(badge(first), "the first lead as the lead");

  const next = await t.thread(dune, "Dune lead", "Take over");
  await backend.dispatch({ type: "thread.unpin", threadId: first.threadId });
  await pin(next);
  await t.see(badge(next), "the new lead");
  await t.gone(badge(first), "the first lead as the lead");
  for (const [tab, list] of tabs) {
    await t.click(find.spaceTab(t.page, tab), tab);
    let after = "";
    await t
      .eventually(async () => (after = await read(list)) === before.get(tab), "")
      .catch(() => undefined);
    assert(after === before.get(tab), `${tab} was "${before.get(tab)}", and is "${after}" now`);
  }
});

appCheck("spaces/old-lead-leaves", async (t) => {
  const { borealisLead, retiredLead } = t.world.threads;
  await openSpace(t, t.world.projects.borealis, "Chats");
  // Both have the same title, so only where its row leads tells one from the other.
  const lead = (thread: Thread) =>
    row(t, thread.title).and(t.page.locator(`[href="${t.threadPath(thread)}"]`));
  await t.see(lead(borealisLead), "the new lead");
  assert((await lead(retiredLead).count()) === 0, "the Space still lists the retired lead");
});

feedCheck("spaces/meetings", async (t) => {
  const { atlas } = t.world.projects;
  serveSpace(t, atlas);
  await openSpace(t, atlas, "Meetings");
  for (const text of [MEETING.title, MEETING.recap, MEETING.decisions[0]!]) {
    await t.see(find.main(t.page).getByText(text), `"${text}"`);
  }
});

const file = (t: Tools, name: string) =>
  find.main(t.page).getByRole("button", { name, exact: true });

async function openFiles(t: Tools) {
  const { atlas } = t.world.projects;
  serveSpace(t, atlas);
  await openSpace(t, atlas, "Files");
  await t.see(file(t, FILES.picture), "the Space's files");
}

feedCheck("spaces/pinned-docs", async (t) => {
  await openFiles(t);
  const section = find
    .main(t.page)
    .locator("section")
    .filter({ hasText: /^\s*Pinned docs/i });
  await t.see(section.getByText(FILES.doc), "the doc the lead pinned");
  assert((await section.getByText(FILES.picture).count()) === 0, "a file nobody pinned is there");
});

feedCheck("spaces/media-grid", async (t) => {
  await openFiles(t);
  const boxes = await Promise.all(
    [FILES.picture, FILES.table, FILES.html, FILES.audio, FILES.pdf].map((name) =>
      file(t, name).boundingBox(),
    ),
  );
  const columns = new Set(boxes.map((box) => Math.round(box?.x ?? -1)));
  assert(boxes.every(Boolean) && columns.size >= 2, "the files are not laid out in a grid");
});

feedCheck("spaces/recent-changes", async (t) => {
  const { borealis } = t.world.projects;
  serveSpace(t, borealis);
  await openSpace(t, borealis, "Files");
  const main = find.main(t.page);
  await t.see(main.getByText(/recent(ly)? chang|recent file changes/i), "recent changes");
  await t.see(main.getByText(CHANGED_FILE), "the file an agent changed");
  const open = main
    .getByRole("link", { name: /open diff/i })
    .or(main.getByRole("button", { name: /open diff/i }));
  await t.click(open, "Open diff");
  await t.see(t.page.getByText("One line."), "the diff");
});

feedCheck("spaces/inline-previews", async (t) => {
  await openFiles(t);
  const main = find.main(t.page);
  const preview = main.getByRole("region", { name: "File preview" });
  const open = async (name: string) => {
    await t.click(file(t, name), name);
    await t.see(preview.getByText(name), `the preview of ${name}`);
  };
  await open(FILES.table);
  await t.see(preview.getByRole("cell", { name: "Pro" }), "the table's cells");
  await open(FILES.picture);
  await t.eventually(
    () =>
      preview
        .locator("img")
        .first()
        .evaluate((node) => (node as HTMLImageElement).naturalWidth > 0),
    "the SVG is not drawn",
  );
  await open(FILES.html);
  await t.see(preview.frameLocator("iframe").getByText("Preview heading"), "the HTML page");
  await open(FILES.audio);
  const play = preview
    .locator("audio[controls]")
    .or(preview.getByRole("button", { name: /^play\b/i }))
    .filter({ visible: true });
  await t.see(play, "the audio's playback controls");
  await play.first().press("Space");
  const audio = preview.locator("audio").first();
  await t.eventually(
    () => audio.evaluate((node) => (node as HTMLAudioElement).currentTime > 0),
    "the audio does not play",
  );
  const audible = await audio.evaluate((node) => {
    const { muted, volume } = node as HTMLAudioElement;
    return !muted && volume > 0;
  });
  assert(audible, "the audio is muted");
  await open(FILES.pdf);
  await t.see(preview.getByText(PDF_WORDS), "the PDF's words", 8_000);
});

feedCheck("spaces/type-filter", async (t) => {
  await openFiles(t);
  const main = find.main(t.page);
  const option = (name: string) =>
    main.getByRole("button", { name: new RegExp(`^${name}\\s*\\d+$`) });
  for (const name of ["Pictures", "Audio", "Docs", "HTML", "Tables"]) {
    await t.see(option(name), `the filter ${name} with its count`);
  }
  assert((await option("Video").count()) === 0, "it offers a type this Space has none of");
  await t.click(option("Pictures"), "Pictures");
  await t.gone(file(t, FILES.audio), "a file that is no picture");
  await t.see(file(t, FILES.picture), "the picture");
});

appCheck("spaces/all-spaces", async (t) => {
  await t.open("/spaces");
  const main = find.main(t.page);
  await t.see(main.getByRole("heading", { name: "Spaces", level: 1 }), "the All-Spaces page");
  for (const { title } of Object.values(t.world.projects)) {
    await t.see(main.getByRole("link").filter({ hasText: title }), `the Space ${title}`);
  }
  await t.click(main.getByRole("link").filter({ hasText: "Cobalt" }), "a Space");
  await t.see(main.getByRole("heading", { name: "Cobalt", level: 1 }), "that Space");
});

appCheck("spaces/automations", async (t) => {
  await openSpace(t, t.world.projects.atlas, "Automations");
  await t.see(find.main(t.page).getByText(AUTOMATION), "the Space's scheduled task");
  await openSpace(t, t.world.projects.borealis, "Automations");
  await t.pause(500);
  assert(
    !(await find.main(t.page).getByText(AUTOMATION).isVisible()),
    "another Space's task is here",
  );
});
