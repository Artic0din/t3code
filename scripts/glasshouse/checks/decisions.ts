// oxlint-disable effecttsgo/global-date -- Feed times are relative to the run.
// D11-D25: cards from the decision feed.
import type { Thread } from "../backend.ts";
import { candidate, decisionFeed, type Candidate } from "../feeds.ts";
import { assert, feedCheck, recordCheck, type Tools } from "../harness.ts";
import * as find from "../selectors.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const ask = (thread: Thread, title: string, over: Partial<Candidate> = {}) =>
  candidate(
    { environmentId: thread.environmentId, projectId: thread.projectId, threadId: thread.threadId },
    { id: title, title, ...over },
  );

function serve(t: Tools, candidates: ReadonlyArray<Candidate>) {
  t.feeds.set("decisions", () => decisionFeed(candidates));
  t.feeds.set("feedback", () => ({ result: "created" }));
}

/** The titles from `known` that Home shows as cards, from the top. */
async function shown(t: Tools, known: ReadonlyArray<string>) {
  return (await find.cardTitles(t.page)).filter((title) => known.includes(title));
}

async function expectCards(t: Tools, yes: ReadonlyArray<string>, no: ReadonlyArray<string>) {
  for (const title of yes) await t.see(find.card(t.page, title), `"${title}"`);
  const surplus = await shown(t, no);
  assert(surplus.length === 0, `shown all the same: ${surplus.join(", ")}`);
}

const button = (t: Tools, title: string, name: string | RegExp) =>
  t.click(find.card(t.page, title).getByRole("button", { name }), `${name} on "${title}"`);

async function dismiss(t: Tools, title: string, why: string, note?: string) {
  await button(t, title, "Dismiss");
  const card = find.card(t.page, title);
  const reason = card
    .getByRole("radio", { name: why })
    .or(card.getByRole("button", { name: why }))
    .or(t.page.getByRole("menuitem", { name: why }));
  await t.click(reason, why);
  if (note) await card.getByRole("textbox", { name: /note/i }).fill(note);
  const confirm = card.getByRole("button", { name: /^Dismiss decision/ });
  if (await confirm.isVisible()) await confirm.click();
  await t.gone(card, `"${title}", once dismissed`);
}

const stored = (t: Tools) => t.page.evaluate(() => JSON.stringify({ ...localStorage }));

feedCheck("decisions/optional-note", async (t) => {
  serve(t, [ask(t.world.threads.plain, "Pick a launch day")]);
  await t.open();
  await dismiss(t, "Pick a launch day", "Already handled", "Replied on chat");
  const posted = t.feeds.requests.map((request) => request.body).join();
  assert(/Replied on chat/.test((await stored(t)) + posted), "the note is thrown away");
});

feedCheck("decisions/reason-reaches-queue", async (t) => {
  serve(t, [ask(t.world.threads.plain, "Pick a venue")]);
  await t.open();
  await dismiss(t, "Pick a venue", "Not relevant");
  const feedback = () =>
    t.feeds.requests.filter((request) => request.method === "POST").map((request) => request.body);
  await t.eventually(
    () => feedback().some((body) => /not.relevant/i.test(body) && /Pick a venue/.test(body)),
    "the queue was not told why the card was dismissed",
  );
});

feedCheck("decisions/bounded-nudge", async (t) => {
  const { plain, borealisLead } = t.world.threads;
  const noise = Array.from({ length: 6 }, (_, index) => ask(plain, `Noise ${index + 1}`));
  const equal = ask(plain, "Same project", { updatedAt: Date.now() });
  const other = ask(borealisLead, "Other project");
  const urgent = ask(plain, "Urgent all the same", {
    urgency: 1,
    deadlineAt: Date.now() + HOUR / 2,
  });
  const titles = [equal, other, urgent].map(({ title }) => title);
  serve(t, [...noise, equal, other, urgent]);
  await t.open();
  await expectCards(t, titles, []);
  const before = (await shown(t, titles)).join();
  assert(before === "Urgent all the same,Same project,Other project", `it starts as ${before}`);
  for (const { title } of noise) await dismiss(t, title, "Not relevant");
  await t.eventually(
    async () =>
      (await shown(t, titles)).join() === "Urgent all the same,Other project,Same project",
    "dismissals do not nudge the order within bounds",
  );
});

recordCheck("decisions/learning-log");
recordCheck("decisions/agents-post-stable-ids");
recordCheck("decisions/sweep-finds-missed-asks");
recordCheck("decisions/sweep-reads-replies");
recordCheck("decisions/tests-replay-real-data");

feedCheck("decisions/identity-in-code", async (t) => {
  const { plain } = t.world.threads;
  const link = "https://example.com/pull/7";
  const review = ask(plain, "Review pull 7", { id: "review-7", links: [link] });
  const release = ask(plain, "Schedule the release", { id: "release-7", links: [link] });
  const merge = ask(plain, "Should the fix be merged?", {
    threadAnchor: "message-1",
    updatedAt: Date.now(),
  });
  serve(t, [ask(plain, "Merge the fix", { threadAnchor: "message-1" }), merge, review, release]);
  await t.open();
  await expectCards(t, [merge.title, review.title, release.title], ["Merge the fix"]);

  const reworded = {
    ...review,
    title: "Have a look at pull seven",
    links: [`${link}/`],
    updatedAt: Date.now(),
  };
  serve(t, [merge, reworded, release]);
  await dismiss(t, merge.title, "Already handled");
  await expectCards(t, [reworded.title, release.title], [review.title]);
  await dismiss(t, reworded.title, "Already handled");

  serve(t, [
    ask(plain, "Renumbered: merge it", { threadAnchor: "message-1", updatedAt: Date.now() }),
    { ...review, updatedAt: Date.now() },
    release,
    ask(plain, "Something new"),
  ]);
  await t.open();
  await expectCards(t, ["Something new", release.title], ["Renumbered: merge it", review.title]);
});

feedCheck("decisions/resolved-stays-gone", async (t) => {
  const { plain } = t.world.threads;
  const done = (id: string, days: number) =>
    ask(plain, `${id}, resolved`, { threadAnchor: id, resolvedAt: Date.now() - days * DAY });
  serve(t, [
    done("recent", 6),
    ask(plain, "Asked again after 6 days", { threadAnchor: "recent", updatedAt: Date.now() }),
    done("old", 8),
    ask(plain, "Asked again after 8 days", { threadAnchor: "old", updatedAt: Date.now() }),
  ]);
  await t.open();
  await expectCards(t, ["Asked again after 8 days"], ["Asked again after 6 days"]);
});

feedCheck("decisions/thresholds", async (t) => {
  const { plain } = t.world.threads;
  const sweep = (title: string, over: Partial<Candidate>) =>
    ask(plain, title, { source: "sweep", ...over });
  const draft = (title: string, score: number, draftText?: string) =>
    sweep(title, { kind: "draft", score, ...(draftText ? { draftText } : {}) });
  const mine = (title: string, score: number) =>
    sweep(title, { kind: "personal-action", owner: "personal", score });
  const answered = (title: string, stillOpenScore: number) =>
    sweep(title, { score: 0.9, latestReplyAt: Date.now(), stillOpenScore });
  serve(t, [
    draft("Draft at 65", 0.65),
    draft("Draft at 64", 0.64),
    draft("Written draft at 45", 0.45, "Hello"),
    draft("Written draft at 44", 0.44, "Hello"),
    mine("Action at 55", 0.55),
    mine("Action at 54", 0.54),
    answered("Still open at 45", 0.45),
    answered("Still open at 44", 0.44),
  ]);
  await t.open();
  await expectCards(
    t,
    ["Draft at 65", "Written draft at 45", "Action at 55", "Still open at 45"],
    ["Draft at 64", "Written draft at 44", "Action at 54", "Still open at 44"],
  );
});

feedCheck("decisions/code-ranking", async (t) => {
  const { plain } = t.world.threads;
  // Each twin is the plain card plus one signal. The plain one is newer, which settles a tie.
  const signals: Record<string, Partial<Candidate>> = {
    "a deadline": { deadlineAt: Date.now() + HOUR / 2 },
    urgency: { urgency: 1 },
    importance: { projectImportance: 1 },
    security: { security: true },
    money: { money: true },
  };
  const twins = Object.entries(signals).map(([name, over]) => ask(plain, `With ${name}`, over));
  const base = ask(plain, "Without a signal", { updatedAt: Date.now() });
  const drafts = [
    ask(plain, "Draft without text", { kind: "draft", updatedAt: Date.now() }),
    ask(plain, "Draft with text", { kind: "draft", draftText: "Hello" }),
  ];
  serve(t, [base, ...drafts, ...twins]);
  await t.open();
  const titles = [base, ...drafts, ...twins].map(({ title }) => title);
  await expectCards(t, titles, []);
  const order = await shown(t, titles);
  for (const { title } of twins) {
    assert(order.indexOf(title) < order.indexOf(base.title), `"${title}" does not rank higher`);
  }
  assert(
    order.indexOf("Draft with text") < order.indexOf("Draft without text"),
    "a ready draft does not rank higher",
  );
  assert(
    order.indexOf(base.title) < order.indexOf("Draft without text"),
    "the kind of card does not count",
  );
});

feedCheck("decisions/confirm-first", async (t) => {
  const thread = await t.thread(t.world.projects.dune, "Own the opening", "Say hello");
  const instruction = "Open the post with the second idea";
  serve(t, [ask(thread, "Pick an opening", { options: [{ label: "Second idea", instruction }] })]);
  await t.open();
  await button(t, "Pick an opening", "Second idea");
  await t.see(
    find.card(t.page, "Pick an opening").getByText(instruction),
    "the instruction to confirm",
  );
  await t.pause(500);
  const told = () => t.backend.agentLog().some((entry) => entry.prompt.includes(instruction));
  assert(!told(), "the agent was told before I confirmed");
  await button(t, "Pick an opening", /^Confirm/);
  await t.eventually(told, "the confirmed instruction did not reach the agent", 10_000);
});

feedCheck("decisions/mine-to-do-only-records", async (t) => {
  const thread = await t.thread(t.world.projects.dune, "Own the errand", "Say hello");
  serve(t, [ask(thread, "Sign the form", { owner: "personal", kind: "personal-action" })]);
  const prompts = () => t.backend.agentLog().length;
  await t.open();
  await t.see(find.card(t.page, "Sign the form"), "the card");
  const before = prompts();
  await button(t, "Sign the form", "Mark handled");
  const confirm = find.card(t.page, "Sign the form").getByRole("button", { name: /^Confirm/ });
  await t.click(confirm, "Confirm");
  await t.gone(
    find.card(t.page, "Sign the form").getByRole("button", { name: "Snooze" }),
    "the card",
  );
  assert(/Sign the form/.test(await stored(t)), "there is no record that I handled it");
  await t.pause(1_000);
  assert(prompts() === before, "an agent was started for something that is mine to do");
});

feedCheck("decisions/draft-styling", async (t) => {
  const draftText = "Dear team, the beta opens on Monday.";
  const summary = "An email is ready to send.";
  serve(t, [ask(t.world.threads.plain, "Send the email", { kind: "draft", draftText, summary })]);
  const look = (text: string) =>
    find
      .card(t.page, "Send the email")
      .getByText(text)
      .first()
      .evaluate((node) => {
        const { backgroundColor, borderLeftWidth, borderTopWidth, fontFamily, fontStyle, padding } =
          getComputedStyle(node);
        return [
          backgroundColor,
          borderLeftWidth,
          borderTopWidth,
          fontFamily,
          fontStyle,
          padding,
        ].join();
      });
  for (const path of ["/", t.spacePath(t.world.projects.atlas)]) {
    await t.open(path);
    await t.see(find.card(t.page, "Send the email").getByText(draftText), "the draft");
    assert((await look(draftText)) !== (await look(summary)), "a draft looks like any other text");
  }
});
