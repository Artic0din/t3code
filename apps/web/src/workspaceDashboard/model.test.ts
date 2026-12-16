import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { GitRefName, RunId, ThreadId, type ThreadPullRequestLink } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  backgroundWait,
  fixtureTime,
  local,
  project,
  remote,
  shell,
  summary,
} from "./fixtures.test-support";
import { deriveWorkspace, requestKey, spaceHolds } from "./model";
import { arrangeRecents } from "./sidebarLists";

const date = DateTime.makeUnsafe(fixtureTime);
const later = DateTime.makeUnsafe("2026-01-02T00:00:00.000Z");
const now = Date.parse("2026-01-01T12:00:00.000Z");

it("attributes local and remote descendants to the ordered lead without duplicating requests or PRs", () => {
  const main = project("repo", local, "Main");
  const sameIdOtherHost = project("repo", remote, "Remote");
  const quiet = project("quiet");
  const lead = shell("Lead", main, { pinnedAt: date, pinOrderKey: "a0" });
  const otherPin = shell("Later pin", main, { pinnedAt: later, pinOrderKey: "a1" });
  const link: ThreadPullRequestLink = {
    host: "github.com",
    repository: "owner/repo",
    url: "https://github.com/owner/repo/pull/1",
    number: 1,
    source: "manual",
    linkedAt: fixtureTime,
    stack: null,
    snapshot: {
      state: "open",
      title: "Improve project setup",
      headBranch: GitRefName.make("feat/setup"),
      baseBranch: GitRefName.make("main"),
      isDraft: false,
      updatedAt: fixtureTime,
      syncedAt: fixtureTime,
    },
  };
  const child = shell("Child", main, {
    lineage: { rootThreadId: lead.id, parentThreadId: lead.id, relationshipToParent: "subagent" },
    pendingRuntimeRequest: summary("child-question", "user_input"),
    pullRequests: [link],
  });
  const fork = shell("Run fork", main, {
    forkedFrom: { type: "run", threadId: child.id, runId: RunId.make("run") },
    latestRunId: RunId.make("running-fork"),
    status: "running",
    updatedAt: later,
  });
  const sameId = shell("Independent thread", sameIdOtherHost, { id: lead.id });
  const delegated = shell("Remote working", sameIdOtherHost, {
    delegatedFrom: { environmentId: local, threadId: lead.id, title: "Lead" },
    pullRequests: [
      link,
      { ...link, number: 2, url: link.url + "2", snapshot: { ...link.snapshot!, state: "merged" } },
    ],
    latestRunId: RunId.make("remote-run"),
    status: "running",
  });
  const unpinned = shell("Unpinned", quiet);
  const independent = shell("Independent delegation", sameIdOtherHost, {
    delegatedFrom: { environmentId: local, threadId: unpinned.id, title: "Unpinned" },
  });
  const finished = shell("Finished", quiet, { settledAt: date, settledOverride: "settled" });

  const result = deriveWorkspace(
    [quiet, sameIdOtherHost, main],
    [finished, fork, independent, child, sameId, delegated, otherPin, lead, unpinned],
    now,
  );
  const [mainSpace] = result.spaces;
  const remoteSpace = result.spaces.find((space) => space.ref.environmentId === remote);
  const quietSpace = result.spaces.find((space) => space.project.id === quiet.id);
  expect(mainSpace?.ref).toEqual({ environmentId: local, projectId: main.id });
  expect(mainSpace?.lead?.thread.id).toBe(lead.id);
  expect(mainSpace?.leadChildren.map((row) => row.thread.id)).toEqual([
    fork.id,
    child.id,
    delegated.id,
  ]);
  expect(mainSpace?.otherChats.map((row) => row.thread.id)).toEqual([otherPin.id]);
  expect(mainSpace?.waiting.map((row) => [row.thread.id, row.parentTitle])).toEqual([
    [child.id, lead.title],
  ]);
  expect(mainSpace?.workingCount).toBe(2);
  expect(mainSpace?.openPullRequests.map((entry) => entry.link.url)).toEqual([link.url]);
  expect(remoteSpace?.ref.environmentId).toBe(remote);
  expect(remoteSpace?.otherChats.map((row) => row.thread.id)).toEqual([independent.id, sameId.id]);
  expect(quietSpace?.otherChats.map((row) => row.thread.id)).toEqual([unpinned.id]);
  expect(result.running.map((row) => row.thread.id)).toEqual([fork.id, delegated.id]);
  expect(result.waiting.map((row) => row.thread.id)).toEqual([child.id]);

  const withoutActiveThread = deriveWorkspace([quiet], [finished], now);
  expect(withoutActiveThread.spaces[0]?.quiet).toBe(true);
});

it("shows every request the sidebar marks, by kind and age, respecting archive and snooze", () => {
  const main = project("main");
  const retired = { ...project("retired"), archivedAt: fixtureTime };
  const oldestQuestion = shell("Question", main, {
    pendingRuntimeRequest: summary("question", "user_input"),
  });
  const laterApproval = shell("New approval", main, {
    pendingRuntimeRequest: summary("new", "file-change", { createdAt: later }),
  });
  const earlierApproval = shell("Old approval", main, {
    pendingRuntimeRequest: summary("old", "command"),
  });
  const candidates = [
    oldestQuestion,
    laterApproval,
    earlierApproval,
    shell("Snoozed", main, {
      snoozedAt: date,
      snoozedUntil: later,
      pendingRuntimeRequest: summary("snoozed", "user_input"),
    }),
    shell("Archived", main, {
      archivedAt: date,
      pendingRuntimeRequest: summary("archived", "command"),
    }),
    shell("Deleted", main, {
      deletedAt: date,
      pendingRuntimeRequest: summary("deleted", "command"),
    }),
    shell("Retired", retired, { pendingRuntimeRequest: summary("retired", "command") }),
    shell("Refresh", main, { pendingRuntimeRequest: summary("auth", "auth_refresh") }),
    shell("Secret", main, {
      pendingRuntimeRequest: summary("secret", "user_input", { userOnly: true }),
    }),
    shell("Tool", main, { pendingRuntimeRequest: summary("tool", "dynamic_tool_call") }),
    backgroundWait(main),
  ];
  const workspace = deriveWorkspace([retired, main], candidates, now);
  expect(workspace.spaces.map((space) => space.project.id)).toEqual([main.id]);
  expect(workspace.waiting.map((row) => [row.thread.id, row.chatOnly])).toEqual([
    [earlierApproval.id, false],
    ["Tool", true],
    [laterApproval.id, false],
    ["Background wait", true],
    [oldestQuestion.id, false],
    ["Secret", true],
  ]);
  expect(
    deriveWorkspace([main], candidates, DateTime.toEpochMillis(later)).waiting.at(-1)?.thread.id,
  ).toBe(ThreadId.make("Snoozed"));
});

it("shows an approval or a new question before the snooze timer expires", () => {
  const main = project("main");
  const snoozedAt = DateTime.makeUnsafe("2026-01-01T09:00:00.000Z");
  const createdAt = DateTime.makeUnsafe("2026-01-01T11:00:00.000Z");
  const snooze = { snoozedAt, snoozedUntil: later };
  const approval = shell("Approval", main, {
    ...snooze,
    pendingRuntimeRequest: summary("approval", "command", { createdAt }),
  });
  const question = shell("New question", main, {
    ...snooze,
    pendingRuntimeRequest: summary("new", "user_input", { createdAt }),
  });
  const original = shell("Original question", main, {
    ...snooze,
    pendingRuntimeRequest: summary("original", "user_input"),
  });

  const workspace = deriveWorkspace([main], [original, question, approval], now);
  const [space] = workspace.spaces;
  const awakeIds = [approval.id, question.id];
  expect(workspace.waiting.map((row) => row.thread.id)).toEqual(awakeIds);
  expect(space?.waiting.map((row) => row.thread.id)).toEqual(awakeIds);
  expect(space?.otherChats.map((row) => row.thread.id)).toEqual(awakeIds);
});

it("prioritizes waiting Spaces, then working count, then latest activity", () => {
  const waiting = project("waiting");
  const busy = project("busy");
  const newer = project("newer");
  const older = project("older");
  const work = { latestRunId: RunId.make("run"), status: "running" } as const;
  const workspace = deriveWorkspace(
    [older, busy, newer, waiting],
    [
      shell("Older activity", older),
      shell("More recent activity", newer, { updatedAt: later }),
      shell("First active run", busy, work),
      shell("Second active run", busy, work),
      shell("Awaiting answer", waiting, { pendingRuntimeRequest: summary("q", "user_input") }),
    ],
    now,
  );

  expect(workspace.spaces.map((space) => space.project.id)).toEqual([
    waiting.id,
    busy.id,
    newer.id,
    older.id,
  ]);
});

it("keeps scratch projects out of Spaces and moved copies out only while their destination is visible", () => {
  const own = project("work");
  const destination = project("other", remote);
  const scratch = { ...project("internal"), isScratch: true as const };
  const continued = shell("Moved chat", destination);
  const departed = shell("Old copy", own, {
    pendingRuntimeRequest: summary("old-request", "command"),
    handoff: {
      state: "departed",
      environmentId: remote,
      threadId: continued.id,
      handoffId: "move",
      label: "Remote",
    },
  });
  const hidden = shell("Scratch request", scratch, {
    pendingRuntimeRequest: summary("internal", "command"),
  });
  const workspace = deriveWorkspace(
    [scratch, own, destination],
    [hidden, departed, continued],
    now,
  );
  expect(workspace.spaces.map((space) => space.project.id).toSorted()).toEqual(
    [destination.id, own.id].toSorted(),
  );
  expect(workspace.waiting.map((row) => row.thread.id)).toEqual([hidden.id]);
  expect(
    deriveWorkspace([own], [departed, continued], now).waiting.map((row) => row.thread.id),
  ).toEqual([departed.id]);
});

it("merges one repository's checkouts on several machines into one Space", () => {
  const repositoryIdentity = {
    canonicalKey: "github.com/owner/repo",
    locator: {
      source: "git-remote" as const,
      remoteName: "origin",
      remoteUrl: "https://github.com/owner/repo.git",
    },
  };
  const away = { ...project("away", remote, "repo"), repositoryIdentity };
  const home = { ...project("home", local, "Repo"), repositoryIdentity };
  const homeChat = shell("Home chat", home);
  const awayPin = shell("Away pin", away, {
    pinnedAt: date,
    updatedAt: later,
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const { spaces, waiting } = deriveWorkspace(
    [away, home],
    [awayPin, homeChat],
    now,
    undefined,
    undefined,
    local,
  );
  expect(spaces).toHaveLength(1);
  const [space] = spaces;
  expect(space?.project).toBe(home);
  expect(space?.lead?.thread.id).toBe(awayPin.id);
  expect(space?.otherChats.map((row) => row.thread.id)).toEqual([homeChat.id]);
  expect(space?.latestMachine).toBe(remote);
  expect(space?.waiting).toEqual(waiting);
  expect(
    space &&
      [home, away].every((copy) => spaceHolds(space, scopeProjectRef(copy.environmentId, copy.id))),
  ).toBe(true);
});

it("retires a remembered lead only once it is unpinned and replaced", () => {
  const owner = project("app", local, "My App");
  const old = shell("Release planning", owner, { createdAt: later, settledAt: later });
  const remembered = new Set([threadKey({ environmentId: local, threadId: old.id })]);
  const lead = shell("My App lead", owner, { createdAt: date });
  const child = shell("Settled child", owner, {
    settledAt: date,
    lineage: { rootThreadId: lead.id, parentThreadId: lead.id, relationshipToParent: "subagent" },
  });
  const listed = (threads: readonly (typeof old)[]) => {
    const [space] = deriveWorkspace(
      [owner],
      threads,
      now,
      undefined,
      undefined,
      null,
      remembered,
    ).spaces;
    return {
      lead: space?.lead?.thread.id,
      retired: space?.retiredLeads.map((row) => row.thread.id),
      children: space?.leadChildren.map((row) => row.thread.id),
      others: space?.otherChats.map((row) => row.thread.id),
    };
  };
  expect(listed([old, lead, child])).toEqual({
    lead: lead.id,
    retired: [old.id],
    children: [child.id],
    others: [],
  });
  const open = { ...old, settledAt: null };
  expect(listed([open])).toEqual({ lead: undefined, retired: [], children: [], others: [old.id] });
  const pinned = { ...lead, pinnedAt: fixtureTime, pinOrderKey: "a0" };
  expect(listed([pinned, { ...open, pinnedAt: fixtureTime, pinOrderKey: "a1" }])).toEqual({
    lead: lead.id,
    retired: [],
    children: [],
    others: [old.id],
  });
});

it("keeps a former lead's children while nothing leads its Space", () => {
  const owner = project("app", local, "My App");
  const without = (title: string, settledAt: DateTime.Utc | null, remembered: boolean) => {
    const old = shell(title, owner, { id: ThreadId.make("old"), settledAt });
    const child = shell("Settled child", owner, {
      settledAt: date,
      lineage: { rootThreadId: old.id, parentThreadId: old.id, relationshipToParent: "subagent" },
    });
    const known = threadKey({ environmentId: local, threadId: old.id });
    const [space] = deriveWorkspace(
      [owner],
      [old, child],
      now,
      undefined,
      undefined,
      null,
      new Set(remembered ? [known] : []),
    ).spaces;
    return {
      lead: space?.lead,
      leads: space?.leads.map((row) => row.thread.id),
      retired: space?.retiredLeads.map((row) => row.thread.id),
      children: space?.leadChildren.map((row) => row.thread.id),
      others: space?.otherChats.map((row) => row.thread.id),
    };
  };
  const settled = {
    lead: null,
    leads: ["old"],
    retired: ["old"],
    children: ["Settled child"],
    others: [],
  };
  expect(without("My App lead", date, false)).toEqual(settled);
  expect(without("Release planning", date, true)).toEqual(settled);
  expect(without("Release planning", null, true)).toEqual({
    ...settled,
    retired: [],
    others: ["old"],
  });
});

it("drops only the dismissed request from a thread and its Space", () => {
  const own = project("own");
  const asking = shell("Asking", own, { pendingRuntimeRequest: summary("first", "user_input") });
  const [request] = deriveWorkspace([own], [asking], now).waiting;
  const isHidden = (key: string) => key === requestKey(request!);

  const dismissed = deriveWorkspace([own], [asking], now, isHidden);
  expect(dismissed).toMatchObject({ waiting: [], hidden: [request] });
  expect(dismissed.spaces[0]!.waiting).toEqual([]);

  const askingAgain = shell("Asking", own, {
    id: asking.id,
    pendingRuntimeRequest: summary("second", "user_input"),
  });
  expect(deriveWorkspace([own], [askingAgain], now, isHidden).waiting).toHaveLength(1);
});

const early = DateTime.makeUnsafe("2025-12-30T00:00:00.000Z");
const recent = DateTime.makeUnsafe("2025-12-31T00:00:00.000Z");
const leadsOf = (threads: ReturnType<typeof shell>[], owner = project("app", local, "My App")) => {
  const [space] = deriveWorkspace([owner], threads, now).spaces;
  return {
    lead: space?.lead?.thread.id,
    retired: space?.retiredLeads.map((row) => row.thread.id),
    chats: space?.otherChats.map((row) => row.thread.id),
  };
};

it("takes a Space's lead from its name when nothing is pinned", () => {
  const owner = project("app", local, "My App");
  const named = shell("my-app Lead", owner, { createdAt: early });
  const plain = shell("Lead generation form", owner, { createdAt: recent });
  expect(leadsOf([plain, named])).toEqual({ lead: named.id, retired: [], chats: [plain.id] });

  const pinned = shell("Anything", owner, { pinnedAt: date, createdAt: early });
  expect(leadsOf([named, pinned]).lead).toBe(pinned.id);

  const helper = shell("Lead", owner, {
    lineage: { rootThreadId: plain.id, parentThreadId: plain.id, relationshipToParent: "subagent" },
  });
  expect(leadsOf([plain, helper]).lead).toBeUndefined();
});

it("lists only the new lead after a rollover", () => {
  const owner = project("app", local, "My App");
  const name = "My App lead";
  const old = { id: ThreadId.make("old"), createdAt: early };
  const next = { id: ThreadId.make("next"), createdAt: recent };
  const rolledOver = { lead: next.id, retired: [old.id], chats: [] };

  expect(leadsOf([shell(name, owner, old), shell(name, owner, next)])).toEqual(rolledOver);
  // Settling the old one changes it last, which must not bring it back.
  const settled = {
    ...old,
    settledAt: date,
    settledOverride: "settled" as const,
    updatedAt: later,
  };
  expect(leadsOf([shell(name, owner, settled), shell(name, owner, next)])).toEqual(rolledOver);
  expect(
    leadsOf([shell("Captain", owner, old), shell("Captain", owner, { ...next, pinnedAt: date })]),
  ).toEqual(rolledOver);
  // Until the pin moves, it holds, and the new chat stays in reach.
  expect(
    leadsOf([shell(name, owner, { ...old, pinnedAt: date }), shell(name, owner, next)]),
  ).toEqual({ lead: old.id, retired: [], chats: [next.id] });
  // Once the new one is put away, the one it replaced is the lead again.
  const away = { ...next, settledAt: date, settledOverride: "settled" as const };
  expect(leadsOf([shell(name, owner, old), shell(name, owner, away)])).toEqual({
    lead: old.id,
    retired: [],
    chats: [],
  });
});

it("keeps a replaced lead's work and requests", () => {
  const owner = project("app", local, "My App");
  const old = shell("Lead", owner, {
    id: ThreadId.make("old"),
    createdAt: early,
    pendingRuntimeRequest: summary("ask", "user_input"),
  });
  const child = shell("Child", owner, {
    lineage: { rootThreadId: old.id, parentThreadId: old.id, relationshipToParent: "subagent" },
  });
  const next = shell("Lead", owner, { id: ThreadId.make("next"), createdAt: recent });
  const [space] = deriveWorkspace([owner], [old, child, next], now).spaces;
  expect(space?.leadChildren.map((row) => row.thread.id)).toEqual([child.id]);
  expect(space?.waiting.map((row) => row.thread.id)).toEqual([old.id]);
});

it("includes parents waiting on a child in filtered Recents without extra Home cards", () => {
  const owner = project("one");
  const threads = [
    { ...shell("Design", owner), pendingSubagentRequest: "user_input" as const },
    { ...shell("Build", owner), pendingSubagentRequest: "approval" as const },
    shell("Other", owner),
  ];
  expect(deriveWorkspace([owner], threads, now).waiting).toEqual([]);
  const rows = threads.map((thread) => ({ key: thread.id, title: thread.title, thread }));
  const listed = arrangeRecents({ drafts: [], threads: rows, waiting: [] }, "activity", {
    status: "needs",
    text: "",
  });
  expect(listed.map((row) => row.title)).toEqual(["Design", "Build"]);
});

it("drops settled questions without hiding approvals and restores questions on reopen", () => {
  const p = project("one");
  const q = shell("question", p, {
    pendingRuntimeRequest: summary("q", "user_input"),
    settledAt: date,
  });
  const manual = shell("manual", p, {
    pendingRuntimeRequest: summary("m", "user_input"),
    settledOverride: "settled",
  });
  const approval = shell("approval", p, {
    pendingRuntimeRequest: summary("a", "command"),
    settledAt: date,
  });
  const result = deriveWorkspace([p], [q, manual, approval], now);
  expect(result.waiting.map((row) => row.thread.title)).toEqual(["approval"]);
  expect(result.spaces[0]?.waiting).toEqual(result.waiting);
  expect(
    deriveWorkspace(
      [p],
      [shell("again", p, { pendingRuntimeRequest: summary("q", "user_input") })],
      now,
    ).waiting,
  ).toHaveLength(1);
});
