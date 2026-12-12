// N: the sidebar.
import { PROMPTS } from "../fake-agent.ts";
import { appCheck, assert, type Tools } from "../harness.ts";
import * as find from "../selectors.ts";
import { InfrastructureError } from "../stack.ts";
import type { Thread } from "../backend.ts";

/** Where the fixture host keeps the Space groups. */
const SPACE_GROUPS = "/v1/space-groups";
const CONFIRM = /^(Delete|Archive|Confirm|OK|Continue)/;
const AGE = /\b(now|just now|\d+\s?(s|m|h|d|sec|min|hr|minutes?|hours?|days?))\b/;

appCheck("sidebar/four-menu-items", async (t) => {
  await t.open();
  const { page } = t;
  const nav = find.workspaceNav(page);
  const names = await find.controlNames(nav);
  assert(names.join() === "Home,Spaces,Pulse,Skills", `the menu shows ${names.join(", ")}`);
  for (const name of ["Spaces", "Pulse"]) {
    await t.click(nav.getByRole("link", { name }), name);
    await t.see(find.main(page).getByRole("heading", { name, level: 1 }), `the ${name} page`);
  }
  await t.click(nav.getByRole("link", { name: "Home" }), "Home");
  await t.see(find.main(page).getByRole("heading", { name: /^Good / }), "Home's greeting");
  await t.click(nav.getByText("Skills", { exact: true }), "Skills");
  await t.eventually(() => new URL(page.url()).pathname !== "/", "Skills went nowhere");
  const opened = new URL(page.url()).pathname;
  assert(opened === "/skills", `Skills opened ${opened}, not its page`);
  await t.see(
    find.main(page).getByRole("heading", { name: "Skills", level: 1 }),
    "the Skills page",
  );
  assert(!(await find.chatComposer(page).isVisible()), "Skills shows a chat");
});

appCheck("sidebar/named-assistant", async (t) => {
  const { plain, newer } = t.world.threads;
  const friday = find.sidebar(t.page).getByRole("link", { name: "Friday" });
  const isNow = ({ environmentId, threadId }: Thread) =>
    t.feeds.set("friday", () => ({ environmentId, threadId }));
  isNow(plain);
  await t.open();
  await t.click(friday, "Friday");
  await t.page.waitForURL(`**${t.threadPath(plain)}`);
  await t.see(find.chatComposer(t.page), "Friday's own chat");

  // The app asks again when I come back to its window, which a headless one never leaves.
  isNow(newer);
  await t.page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await t.eventually(
    async () => (await friday.getAttribute("href")) === t.threadPath(newer),
    "Friday still leads to its old chat",
  );
  await t.click(friday, "Friday");
  await t.page.waitForURL(`**${t.threadPath(newer)}`);
  await t.see(find.chatComposer(t.page), "Friday's new chat");
});

appCheck("sidebar/needs-me-list", async (t) => {
  await t.open();
  const section = find.sidebarSection(t.page, "Needs me");
  const { command, file, question } = t.world.threads;
  for (const [thread, reason] of [
    [command, /ok|approv|permission/i],
    [file, /ok|approv|permission/i],
    [question, /question/i],
  ] as const) {
    const item = find.needsMeItem(t.page, thread.title);
    await t.see(item, `${thread.title} under Needs me`);
    const text = await item.first().innerText();
    assert(reason.test(text), `"${thread.title}" does not say why it waits`);
    assert(AGE.test(text), `"${thread.title}" does not say since when it waits`);
  }
  const items = await section.getByRole("link").count();
  await t.see(section.getByText(String(items), { exact: true }), `the count ${items}`);
});

appCheck("sidebar/handed-off-then-clears", async (t) => {
  const thread = await t.thread(
    t.world.projects.dune,
    "Check the lamp",
    `${PROMPTS.command}, then ${PROMPTS.brief}`,
    "asking",
  );
  await t.open();
  const item = find.needsMeItem(t.page, thread.title);
  await t.see(item, "the item under Needs me");
  await t.click(
    find.card(t.page, thread.title).getByRole("button", { name: "Approve" }),
    "Approve on the card",
  );
  await t.see(item.filter({ hasText: /\bsent\b|handed off/i }), "the item as handed off");
  await t.gone(item, "the item, after the agent finished", 30_000);
});

appCheck("sidebar/question-opens-thread", async (t) => {
  const { question } = t.world.threads;
  await t.open();
  await t.click(find.needsMeItem(t.page, question.title), "the question");
  await t.page.waitForURL(`**${t.threadPath(question)}`);
  await t.see(find.chatComposer(t.page), "the question's chat");
});

appCheck("sidebar/item-opens-space-card", async (t) => {
  const { command } = t.world.threads;
  await t.open();
  await t.click(find.needsMeItem(t.page, command.title), "the approval");
  await t.page.waitForURL((url) => url.pathname === t.spacePath(t.world.projects.atlas));
  const card = find.card(t.page, command.title);
  await t.see(card, "the card in its Space");
  await t.eventually(
    () => card.evaluate((node) => node.contains(document.activeElement)),
    "the card is not in focus",
  );
});

appCheck("sidebar/no-canned-prompt", async (t) => {
  const { command, question } = t.world.threads;
  await t.open();
  await t.click(find.needsMeItem(t.page, question.title), "the question");
  await t.see(find.chatComposer(t.page), "the question's chat");
  await t.pause(500);
  const typed = (await find.chatComposer(t.page).innerText()).trim();
  assert(typed === "", `the chat's composer holds "${typed}"`);
  await t.click(find.needsMeItem(t.page, command.title), "the approval");
  await t.see(find.composer(t.page), "the Space's composer");
  const prompt = await find.composer(t.page).inputValue();
  assert(prompt === "", `the Space's composer holds "${prompt}"`);
});

/** The names of the groups in the sidebar, from the top. */
const groupNames = (t: Tools) =>
  find
    .sidebarSection(t.page, "Spaces")
    .getByText(/^(Work|Personal|Family)$/)
    .allTextContents();

async function seeGroups(t: Tools, where: string) {
  await t.eventually(
    async () => (await groupNames(t)).join() === "Family,Work",
    `the groups are not Family and then Work ${where}`,
  );
  await t.see(find.spaceRow(t.page, "Borealis", "Family"), `Borealis in Family ${where}`);
  await t.see(find.spaceRow(t.page, "Atlas", "Work"), `Atlas in Work ${where}`);
}

const menuItem = (t: Tools, name: string) => t.page.getByRole("menuitem", { name, exact: true });

/** Files `space` under `group` by its right-click menu. */
async function moveTo(t: Tools, space: string, group: string) {
  await find.spaceRow(t.page, space).click({ button: "right" });
  await t.see(menuItem(t, "Move to group"), "Move to group");
  await menuItem(t, "Move to group").hover();
  await t.click(t.page.getByRole("menuitemradio", { name: group }), `${group} in the menu`);
  await t.see(find.spaceRow(t.page, space, group), `${space} in ${group}`);
}

/** What the server says to each edit of the groups that `t` sends from now on. */
function groupAnswers(t: Tools) {
  const statuses: number[] = [];
  t.page.on("response", (response) => {
    const isEdit = response.request().method() === "POST";
    if (isEdit && response.url().endsWith(SPACE_GROUPS)) statuses.push(response.status());
  });
  return statuses;
}

/** Files Cobalt and Dune under Work in two browsers, so that the server refuses the first edit. */
async function editAtOnce(t: Tools, other: Tools) {
  const [answers, otherAnswers] = [groupAnswers(t), groupAnswers(other)];
  const otherLanded = Promise.withResolvers<void>();
  let isSent = false;
  await t.page.route(`**${SPACE_GROUPS}`, async (route) => {
    if (route.request().method() === "POST") {
      isSent = true;
      await otherLanded.promise;
    }
    await route.fallback();
  });
  await moveTo(t, "Cobalt", "Work");
  await t.eventually(() => isSent, "the server never hears of an edit");
  await moveTo(other, "Dune", "Work");
  await t.eventually(() => otherAnswers.includes(200), "the other browser's edit is not saved");
  otherLanded.resolve();
  await t.eventually(() => answers.length > 0, "the first browser's edit gets no answer");
  if (answers[0] !== 409) throw new InfrastructureError("The two edits did not conflict.");
}

/** Reloads `t` and waits until the server has its groups. */
async function reloadSynced(t: Tools) {
  await t.open();
  await t.gone(find.sidebar(t.page).getByText("Waiting to sync"), "that the groups wait to sync");
}

appCheck("sidebar/work-and-personal", async (t) => {
  await t.open();
  const { page } = t;
  const section = find.sidebarSection(page, "Spaces");
  const actions = (name: string | RegExp) => section.getByRole("button", { name });
  const item = (name: string) => menuItem(t, name);
  const name = section.getByRole("textbox", { name: "Group name" });

  // The owner makes the groups, so the app may not bring its own.
  const given = (await groupNames(t)).length + (await actions(/^Group actions for /).count());
  assert(given === 0, "there are groups before the owner made one");

  for (const [group, space] of [
    ["Work", "Atlas"],
    ["Personal", "Borealis"],
  ] as const) {
    await t.click(find.sidebar(page).getByRole("button", { name: "New group" }), "New group");
    await t.see(name, "a name to type");
    await name.fill(group);
    await name.press("Enter");
    await t.see(actions(`Group actions for ${group}`), `the group ${group}`);
    await moveTo(t, space, group);
  }

  await t.click(actions("Group actions for Personal"), "the actions for Personal");
  await t.click(item("Rename"), "Rename");
  await t.see(name, "a name to change");
  await name.fill("Family");
  await name.press("Enter");
  await t.click(actions("Group actions for Family"), "the actions for Family");
  await t.click(item("Move up"), "Move up");
  await seeGroups(t, "after the edits");

  await reloadSynced(t);
  await seeGroups(t, "after a reload");

  const other = await t.elsewhere();
  await other.open();
  await seeGroups(other, "in another browser");

  await editAtOnce(t, other);
  for (const browser of [t, other]) {
    await reloadSynced(browser);
    for (const space of ["Cobalt", "Dune"]) {
      await t.see(
        find.spaceRow(browser.page, space, "Work"),
        `${space} in Work, after two browsers edited at once`,
      );
    }
  }

  await t.click(actions("Group actions for Family"), "the actions for Family");
  await t.click(item("Delete"), "Delete");
  await t.click(page.getByRole("alertdialog").getByRole("button", { name: CONFIRM }), "yes");
  await t.gone(actions("Group actions for Family"), "the deleted group");
  await t.see(find.spaceRow(page, "Borealis"), "the Space of the deleted group");
  for (const browser of [t, other]) {
    await reloadSynced(browser);
    await t.eventually(
      async () => (await groupNames(browser)).join() === "Work",
      "the deleted group is back after a reload",
    );
    await t.see(
      find.spaceRow(browser.page, "Borealis"),
      "the Space of the deleted group, after a reload",
    );
  }
});

appCheck("sidebar/space-opens-lead", async (t) => {
  await t.open();
  await t.click(find.spaceRow(t.page, "Atlas"), "the Atlas Space");
  await t.page.waitForURL(`**${t.threadPath(t.world.threads.atlasLead)}`);
  await t.see(find.chatComposer(t.page), "the lead's chat");
});

appCheck("sidebar/hover-opens-overview", async (t) => {
  await t.open();
  const icon = find.sidebar(t.page).getByRole("link", { name: "Open Atlas overview" });
  // It may not exist at all until the row is hovered.
  const opacity = () =>
    icon.evaluateAll(([node]) => {
      if (!node) return 0;
      let value = node.checkVisibility() ? 1 : 0;
      for (let at: Element | null = node; at; at = at.parentElement) {
        value *= Number(getComputedStyle(at).opacity);
      }
      return value;
    });
  await t.page.mouse.move(900, 500);
  await t.eventually(async () => (await opacity()) < 0.1, "the icon shows without hovering");
  await find.spaceRow(t.page, "Atlas").hover();
  await t.eventually(async () => (await opacity()) > 0.9, "hovering shows no overview icon");
  await t.click(icon, "the overview icon");
  await t.page.waitForURL((url) => url.pathname === t.spacePath(t.world.projects.atlas));
});

appCheck("sidebar/recents-hide-leads", async (t) => {
  await t.open();
  await t.see(find.recentRow(t.page, "Check the icons"), "Recents");
  for (const title of ["Atlas lead", "Borealis lead"]) {
    const rows = await find.recentRow(t.page, title).count();
    assert(rows === 0, `"${title}" is in Recents as well as under its Space`);
  }
});

appCheck("sidebar/recents-are-titles", async (t) => {
  await t.open();
  const { plain, newer, failed, namedLead } = t.world.threads;
  for (const { title } of [plain, newer, failed, namedLead].slice(0, 3)) {
    const row = find.recentRow(t.page, title).first();
    await t.see(row, `"${title}" in Recents`);
    const shown = (await row.innerText()).trim();
    assert(shown === title, `the row of "${title}" also says "${shown.replace(title, "").trim()}"`);
  }
  const search = await find.sidebar(t.page).getByRole("combobox").count();
  assert(search === 0, "Recents has a search box");
});

appCheck("sidebar/settings-and-two-shortcuts", async (t) => {
  await t.open();
  const names = await find.controlNames(find.sidebarFooter(t.page));
  assert(names.includes("Settings"), "there is no Settings button");
  assert(names.length === 3, `Settings has ${names.length - 1} shortcuts beside it, not 2`);
});

const dispatches = (frame: Record<string, unknown> | undefined, type: string) =>
  frame?.tag === "orchestration.dispatchCommand" &&
  (frame.payload as { type?: string } | undefined)?.type === type;

async function choose(t: Tools, thread: Thread, action: string) {
  const row = find.recentRow(t.page, thread.title);
  await t.see(row, "the chat's row");
  await row.first().click({ button: "right" });
  await t.click(
    t.page
      .getByRole("button", { name: action, exact: true })
      .or(t.page.getByRole("menuitem", { name: action, exact: true })),
    action,
  );
  // Deleting asks first.
  const confirm = t.page.getByRole("alertdialog");
  if (await confirm.first().isVisible()) {
    await t.click(confirm.getByRole("button", { name: CONFIRM }), "yes");
  }
  return row;
}

appCheck("sidebar/instant-archive-and-delete", async (t) => {
  const archived = await t.thread(t.world.projects.dune, "Archive me", "Say hello");
  const deleted = await t.thread(t.world.projects.dune, "Delete me", "Say hello");
  let isServerDeaf = true;
  await t.wire({
    up: (frame) =>
      isServerDeaf && (dispatches(frame, "thread.archive") || dispatches(frame, "thread.delete"))
        ? null
        : frame,
  });
  const removeBoth = async () => {
    await t.open();
    await t.gone(await choose(t, archived, "Archive thread"), "the archived chat", 1_500);
    await t.gone(await choose(t, deleted, "Delete"), "the deleted chat", 1_500);
  };
  // The server never hears of it, so only an instant change can show.
  await removeBoth();

  isServerDeaf = false;
  await removeBoth();
  await t.eventually(async () => {
    const kept = await t.backend.shellOf(archived.threadId);
    const lost = await t.backend.shellOf(deleted.threadId);
    return (!kept || kept.archivedAt) && (!lost || lost.deletedAt);
  }, "the server never heard of the archive and the delete");
  await t.open();
  await t.see(find.recentRow(t.page, "Check the icons"), "Recents");
  // The page first shows what it remembers, then what the server says.
  await t.pause(1_000);
  for (const { title } of [archived, deleted]) {
    await t.gone(find.recentRow(t.page, title), `"${title}", after a reload`);
  }
  await t.page.goto(`${t.stack.origin}/settings/archived`);
  await t.click(t.page.getByRole("button", { name: `Unarchive ${archived.title}` }), "Unarchive");
  await t.eventually(
    async () => (await t.backend.shellOf(archived.threadId))?.archivedAt === null,
    "Unarchive does nothing",
  );
  await t.open();
  await t.see(find.recentRow(t.page, archived.title), "the chat that was unarchived");
});

appCheck("sidebar/rolls-back-on-refusal", async (t) => {
  const { dune } = t.world.projects;
  const kept = await t.thread(dune, "Keep me", "Say hello");
  const undeleted = await t.thread(dune, "Keep me too", "Say hello");
  const lost = await t.thread(dune, "Lose my reply", "Say hello");
  const isAbout = (frame: Record<string, unknown> | undefined, type: string, thread: Thread) =>
    dispatches(frame, type) &&
    (frame?.payload as { threadId?: string } | undefined)?.threadId === thread.threadId;
  const isRefused = (frame: Record<string, unknown> | undefined) =>
    isAbout(frame, "thread.archive", kept) || isAbout(frame, "thread.delete", undeleted);
  const refusals: (() => void)[] = [];
  let lostReplies = 0;
  await t.wire({
    up: (frame) =>
      isRefused(frame)
        ? { ...frame, payload: { ...(frame.payload as object), threadId: "no-such-chat" } }
        : frame,
    down: (frame, request, later) => {
      const exit = frame.exit as { _tag?: string } | undefined;
      if (isRefused(request) && exit?._tag === "Failure") {
        refusals.push(later);
        return null;
      }
      if (!isAbout(request, "thread.archive", lost)) return frame;
      lostReplies++;
      void t.loseConnection(3_000);
      return null;
    },
  });
  await t.open();
  for (const [thread, action, failure] of [
    [kept, "Archive thread", /failed to archive/i],
    [undeleted, "Delete", /failed to delete/i],
  ] as const) {
    const row = await choose(t, thread, action);
    await t.eventually(() => refusals.length > 0, `the server does not refuse "${action}"`);
    await t.gone(row, `the chat, before "${action}" is refused`);
    refusals.shift()?.();
    await t.see(t.page.getByText(failure), `that "${action}" was refused`);
    await t.see(row, `the chat whose "${action}" was refused, back in the list`);
  }

  await t.open();
  const lostRow = await choose(t, lost, "Archive thread");
  await t.eventually(() => lostReplies > 0, "the archive never reached the server");
  // Nobody refused: the chat must not come back, neither before nor after the page reconnects.
  const failure = t.page.getByText(/failed to archive/i);
  for (let waited = 0; waited < 8_000; waited += 100) {
    assert(!(await failure.first().isVisible()), "an archive that worked is reported as failed");
    assert(
      !(await lostRow.first().isVisible()),
      "an archived chat comes back when its reply is lost (#70)",
    );
    await t.pause(100);
  }
});
