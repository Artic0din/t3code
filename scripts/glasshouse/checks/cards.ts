// D1-D10: cards for live questions and approvals.
import { appCheck, assert, type Tools } from "../harness.ts";
import { CHOICES, COMMAND, FILE, PROMPTS, QUESTION } from "../fake-agent.ts";
import * as find from "../selectors.ts";

const press = (t: Tools, title: string, name: string | RegExp) =>
  t.click(find.card(t.page, title).getByRole("button", { name }), `${name} on the card`);

appCheck("cards/real-command-and-file", async (t) => {
  const { command, file, question } = t.world.threads;
  await t.open();
  await t.see(find.card(t.page, command.title).getByText(COMMAND), "the real command");
  await t.see(find.card(t.page, file.title).getByText(FILE), "the real file");
  await t.see(find.card(t.page, question.title).getByText(QUESTION), "the real question");
});

/** The choices a Claude approval carries. The scripted agent's own approvals offer fewer. */
const CLAUDE_OPTIONS = [
  { decision: "accept", label: "Approve" },
  { decision: "acceptForSession", label: "Always allow this session" },
  { decision: "decline", label: "Decline" },
];

function offerAlways(value: unknown) {
  if (typeof value !== "object" || value === null) return;
  if ((value as { type?: unknown }).type === "approval_request") {
    Object.assign(value, { options: CLAUDE_OPTIONS });
  }
  for (const part of Object.values(value)) offerAlways(part);
}

appCheck("cards/approve-always-decline", async (t) => {
  const always = await t.asks(t.world.projects.dune, "Allow it always");
  const declined = await t.asks(t.world.projects.dune, "Refuse it");
  await t.wire({ down: (frame) => (offerAlways(frame), frame) });
  await t.open();
  for (const name of [/^Approve$/, /^Always/, /^Decline$/]) {
    const button = find.card(t.page, always.title).getByRole("button", { name });
    await t.see(button, `${name} on an approval`);
  }
  await press(t, always.title, /^Always/);
  await t.eventually(
    () => /allow-always/.test(JSON.stringify(t.answers(always))),
    "the agent was not told to always allow",
  );
  await press(t, declined.title, /^Decline$/);
  await t.eventually(
    () => /reject|cancel/.test(JSON.stringify(t.answers(declined))),
    "the agent was not told of the refusal",
  );
});

appCheck("cards/question-chips", async (t) => {
  await t.open();
  const card = find.card(t.page, t.world.threads.question.title);
  for (const name of CHOICES) {
    await t.see(card.getByRole("button", { name, exact: true }), `the choice ${name}`);
  }
});

appCheck("cards/other-answer", async (t) => {
  const thread = await t.asks(t.world.projects.dune, "Choose an order", "question");
  await t.open();
  await press(t, thread.title, /^Other/);
  const card = find.card(t.page, thread.title);
  await card.getByRole("textbox").fill("By team");
  await press(t, thread.title, "Send");
  await t.eventually(
    () => /By team/.test(JSON.stringify(t.answers(thread))),
    "my own answer did not reach the agent",
  );
});

appCheck("cards/answers-reach-agent", async (t) => {
  const approval = await t.asks(t.world.projects.dune, "Run the checks");
  const question = await t.asks(t.world.projects.dune, "Sort the notes", "question");
  await t.open();
  await press(t, approval.title, "Approve");
  await t.eventually(
    () => /allow-once/.test(JSON.stringify(t.answers(approval))),
    "the approval did not reach the agent",
  );
  await press(t, question.title, "By date");
  await t.eventually(
    () => /By date/.test(JSON.stringify(t.answers(question))),
    "the answer did not reach the agent",
  );
  const path = new URL(t.page.url()).pathname;
  assert(path === "/", "answering opened the chat");
});

appCheck("cards/reply-is-a-message", async (t) => {
  const thread = await t.thread(t.world.projects.dune, "Reply to me", PROMPTS.command, "asking");
  const reply = `Use the smaller simulator for ${thread.title}`;
  const received = () =>
    t.backend.agentLog().filter((entry) => entry.type === "prompt" && entry.prompt.includes(reply))
      .length;
  await t.open();
  await press(t, thread.title, /^Reply/);
  const card = find.card(t.page, thread.title);
  await card.getByRole("textbox").fill(reply);
  await card
    .getByRole("button", { name: /send|reply/i })
    .last()
    .click();
  // T3 declines a request when an ordinary message arrives.
  await t.pause(1_500);
  const shell = await t.backend.shellOf(thread.threadId);
  assert(
    shell?.pendingRuntimeRequest && t.answers(thread).length === 0,
    "a reply answers what the agent asked for",
  );
  await t.open();
  await press(t, thread.title, "Approve");
  await t.eventually(() => received() > 0, "the reply did not reach the agent", 10_000);
  await t.pause(1_500);
  assert(received() === 1, `the reply reached the agent ${received()} times`);
  await t.open(t.threadPath(thread));
  await t.see(t.page.getByText(reply), "the reply in the chat, like any other message");
});

appCheck("cards/same-in-both-places", async (t) => {
  const { command } = t.world.threads;
  const shown = async () => {
    const card = find.card(t.page, command.title);
    await t.see(card.getByRole("button", { name: "Approve" }), "the card");
    const controls = await find.controlNames(card);
    return `${(await card.innerText()).replaceAll(/just now|now|\d+\w* ago|\d+[smh]/g, "")}${controls}`;
  };
  await t.open();
  const home = await shown();
  await t.open(t.spacePath(t.world.projects.atlas));
  const space = await shown();
  assert(home === space, "the card differs between Home and its Space");
});

appCheck("cards/sent-receipt", async (t) => {
  const thread = await t.asks(t.world.projects.dune, "Send a receipt");
  await t.open();
  await press(t, thread.title, "Approve");
  const card = find.card(t.page, thread.title);
  await t.see(card.getByText(/\bsent\b/i), "that the answer was sent");
  await t.see(card.getByText(/just now|\d+\s?(s|m|min)\b|\d{1,2}:\d{2}/i), "when it was sent");
  await t.see(
    card.getByRole("link", { name: /^View/ }).or(card.getByRole("button", { name: /^View/ })),
    "View",
  );
});

appCheck("cards/snooze-and-resolve", async (t) => {
  const snoozed = await t.asks(t.world.projects.dune, "Snooze me");
  const handled = await t.asks(t.world.projects.dune, "Handle me");
  await t.open();
  await press(t, snoozed.title, "Snooze");
  await t.click(t.page.getByRole("menuitem"), "a time to snooze until");
  await t.gone(find.card(t.page, snoozed.title), "the snoozed card");
  await press(t, handled.title, "Mark handled");
  await t.gone(
    find.card(t.page, handled.title).getByRole("button", { name: "Approve" }),
    "the handled card",
  );
  await t.open();
  await t.see(find.card(t.page, t.world.threads.command.title), "the other cards");
  for (const { title } of [snoozed, handled]) {
    assert(!(await find.card(t.page, title).isVisible()), `"${title}" came back`);
  }
});

appCheck("cards/dismiss-reason-kept", async (t) => {
  const thread = await t.asks(t.world.projects.dune, "Dismiss me");
  await t.open();
  await press(t, thread.title, "Dismiss");
  const choice = (name: string) =>
    t.page
      .getByRole("menuitem", { name })
      .or(t.page.getByRole("radio", { name }))
      .or(find.card(t.page, thread.title).getByRole("button", { name }));
  for (const name of ["Already handled", "Stale suggestion", "Not relevant", "Wrong context"]) {
    await t.see(choice(name), `the reason ${name}`);
  }
  await t.click(choice("Not relevant"), "Not relevant");
  const confirm = t.page.getByRole("button", { name: /^Dismiss decision/ });
  if (await confirm.isVisible()) await confirm.click();
  await t.gone(find.card(t.page, thread.title), "the dismissed card");
  const stored = await t.page.evaluate(() => JSON.stringify({ ...localStorage }));
  const posted = t.feeds.requests.map((request) => request.body).join();
  assert(/not.relevant/i.test(stored + posted), "the reason is thrown away");
});
