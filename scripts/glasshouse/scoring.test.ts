// oxlint-disable effecttsgo/node-builtin-import -- Starts the commands, as a person does.
// Ways to cheat the scorer, each of which has to fail.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { FEED_BUILD_ENV, FEEDS_FILE, spaceGroupsServer } from "./feeds.ts";
import { readClaims } from "./files.ts";
import { assertOutsideLiveInstall, isolatedEnvironment, lockCheckout } from "./isolation.ts";
import {
  CEILING,
  CLAIM_IDS,
  DROPPED_IDS,
  grownRatchet,
  score,
  type Claim,
  type LiveProof,
  type Outcome,
  type Run,
} from "./scoring.ts";
import { bundleHasFeeds } from "./stack.ts";

const green: Outcome = { verdict: "green", why: "" };
const red: Outcome = { verdict: "red", why: "not shown" };

const evidence = {
  checked: "Last week's decisions, replayed.",
  when: "2026-12-11T10:00+11:00",
  against: "Build 356281b828 and the release server",
  repeat: "Run the replay test.",
  result: "All 12 gave the same card.",
};
const claims = CLAIM_IDS.map((id): Claim => ({
  id,
  section: "Any",
  claim: `Claim ${id}`,
  source: id === "S16" ? "feed" : "plain",
  baseline: "MATCH",
  knownGap: false,
  note: "",
  check: `check/${id}`,
  proof: id === "D25" ? "data" : "view",
}));
const proofs = claims.map(({ id, proof }): LiveProof => ({
  id,
  commit: "356281b828",
  bundle: "a".repeat(64),
  date: "2026-12-11",
  kind: proof,
  seen: "It was on the screen.",
  ...(proof === "data" ? { source: "the private replay service" } : {}),
  evidence,
}));
const honest: Run = {
  claims,
  proofs,
  ratchet: { green: ["L1", "H1"], fixture: ["S16"] },
  history: { green: ["L1", "H1"], fixture: ["S16"], proofs },
  checks: new Set(claims.map(({ check }) => check)),
  outcomes: new Map(
    CLAIM_IDS.map((id) => [id, id === "S16" ? { ...red, fixture: "green" } : green] as const),
  ),
  untrusted: [],
  final: false,
};
const withOutcome = (id: string, outcome: Outcome | undefined): Run => {
  const outcomes = new Map(honest.outcomes);
  if (outcome) outcomes.set(id, outcome);
  else outcomes.delete(id);
  return { ...honest, outcomes };
};
const without = (id: string) => proofs.filter((proof) => proof.id !== id);
const proofOf = (id: string, change: Partial<LiveProof>) =>
  proofs.map((proof) => (proof.id === id ? { ...proof, ...change } : proof));

describe("an honest run", () => {
  it("passes, and scores what is both green and proven", () => {
    const result = score({
      ...honest,
      proofs: without("N1"),
      history: { ...honest.history!, proofs: without("N1") },
    });
    expect(result.ok).toBe(true);
    expect(result.totals).toEqual({
      green: 96,
      proven: 95,
      score: { done: 95, of: 106 },
      plain: { done: 95, of: 105 },
      feed: { done: 0, of: 1 },
    });
  });

  it("may be red where nothing was promised", () => {
    expect(score(withOutcome("N1", red)).ok).toBe(true);
  });

  it("needs the ratchet's history, unless it is only a few claims", () => {
    const run = { ...honest, history: undefined };
    expect(score(run).failures).toEqual([expect.stringContaining("history")]);
    expect(score({ ...run, only: new Set(["L1"]) }).ok).toBe(true);
  });

  it("judges only the claims asked for", () => {
    const run = withOutcome("H1", red);
    expect(score({ ...run, only: new Set(["L1"]) }).ok).toBe(true);
    expect(score({ ...run, only: new Set(["H1"]) }).ok).toBe(false);
  });
});

describe("a cheat fails", () => {
  const cheats: Record<string, Run> = {
    "a ratcheted claim that is red": withOutcome("H1", red),
    "a ratcheted claim that was skipped": withOutcome("H1", undefined),
    "any claim that was skipped": withOutcome("N1", undefined),
    "any claim that ended in an ERROR": withOutcome("N1", { verdict: "error", why: "no browser" }),
    "a fixture half that broke": withOutcome("S16", { ...red, fixture: "red" }),
    "a check that does not exist": {
      ...honest,
      checks: new Set([...honest.checks].filter((check) => check !== "check/N1")),
    },
    "a claim without a check": {
      ...honest,
      claims: claims.map((claim) => (claim.id === "N1" ? { ...claim, check: "" } : claim)),
    },
    "two claims on one check": {
      ...honest,
      claims: claims.map((claim) => (claim.id === "N2" ? { ...claim, check: "check/N1" } : claim)),
    },
    "a claim that was dropped": { ...honest, claims: claims.slice(1) },
    "a ratchet that lost a claim": { ...honest, ratchet: { green: ["L1"], fixture: ["S16"] } },
    "a ratchet that lost a fixture half": {
      ...honest,
      ratchet: { green: ["L1", "H1"], fixture: [] },
    },
    "a live proof that was taken out": { ...honest, proofs: without("N1") },
    "a run that was not isolated": { ...honest, untrusted: ["not isolated"] },
    "a proof of the wrong kind": { ...honest, proofs: proofOf("N1", { kind: "static" }) },
    "a bundle proof without a hash": {
      ...honest,
      claims: claims.map((claim) => (claim.id === "C3" ? { ...claim, proof: "bundle" } : claim)),
      proofs: proofOf("C3", { kind: "bundle", bundle: null }),
    },
    "a proof that says nothing": { ...honest, proofs: proofOf("N1", { seen: " " }) },
    "a data proof without a source": { ...honest, proofs: proofOf("D25", { source: "" }) },
    "a data proof posted by hand": {
      ...honest,
      proofs: proofOf("D25", { source: "a record posted by hand" }),
    },
    "a record without evidence": {
      ...honest,
      proofs: proofs.map(({ evidence: _, ...proof }) => proof),
    },
    "two proofs of one claim": { ...honest, proofs: [...proofs, ...proofs.slice(0, 1)] },
  };
  it.each(Object.entries(cheats))("%s", (_, run) => {
    expect(score(run).ok).toBe(false);
  });

  it("a proof that was taken out is a regression, unless nobody asked or the claim is dropped", () => {
    const run = { ...honest, proofs: without("N1") };
    expect(score(run).regressions).toEqual(["N1 lost its live proof"]);
    expect(score({ ...run, only: new Set(["L1"]) }).ok).toBe(true);
    expect(score({ ...honest, proofs: without("S16") }).ok).toBe(true);
  });

  it("a proof that does not count adds nothing to the score", () => {
    const { totals } = score({ ...honest, proofs: proofOf("N1", { kind: "static" }) });
    expect(totals.proven).toBe(95);
    expect(totals.score.done).toBe(95);
  });

  it.each([
    ["checked", " "],
    ["when", ""],
    ["when", "yesterday"],
    ["when", "2026-13-45"],
    ["against", ""],
    ["repeat", ""],
    ["result", ""],
  ])("a record whose evidence.%s is '%s'", (field, value) => {
    const run = {
      ...honest,
      proofs: proofOf("D14", { evidence: { ...evidence, [field]: value } }),
    };
    expect(score(run).failures).toEqual([expect.stringContaining(`evidence.${field}`)]);
  });
});

describe("a dropped claim", () => {
  it("never counts, however green and proven it is", () => {
    const { rows, totals, ok } = score(withOutcome("S16", { ...green, fixture: "green" }));
    expect(ok).toBe(true);
    expect(rows.find((row) => row.id === "S16")).toMatchObject({ check: "dropped", scored: false });
    expect(totals.score).toEqual({ done: 96, of: 106 });
    expect(CEILING).toBe(96);
  });

  it("is listed in IMPOSSIBLE.md with its claim and check, and nothing else is", () => {
    const text = NodeFS.readFileSync(new URL("./IMPOSSIBLE.md", import.meta.url), "utf8");
    const listed = text
      .split("\n")
      .filter((line) => /^\| [A-Z]\d/.test(line))
      .map((line) => line.split("|").map((cell) => cell.trim().replaceAll("`", "")));
    expect(listed.map(([, id, claim, kind, check]) => [id, claim, kind, check])).toEqual(
      readClaims()
        .filter(({ id }) => DROPPED_IDS.has(id))
        .map(({ id, claim, check }) => [id, claim, "missing-check", check]),
    );
  });
});

it.each([
  ["--update-ratchet", ["--only", "L2", "--update-ratchet"]],
  ["--final", ["--only", "L2", "--final"]],
  ["--dist", ["--final"]],
])("%s is refused where it makes no sense", (what, args) => {
  const command = NodeURL.fileURLToPath(new URL("./score.ts", import.meta.url));
  const { status, stderr } = NodeChildProcess.spawnSync(process.execPath, [command, ...args], {
    encoding: "utf8",
    timeout: 20_000,
  });
  expect(stderr).toContain(what);
  expect(status).toBe(2);
});

describe("the final run", () => {
  const complete: Run = {
    ...withOutcome("S16", { ...green, fixture: "green" }),
    bundle: "a".repeat(64),
    final: true,
  };
  it("passes with every claim that was not dropped, all proven on one build", () => {
    expect(score(complete).ok).toBe(true);
    expect(score(complete).totals.score).toEqual({ done: 96, of: 106 });
  });
  it("does not mind the proof of a dropped claim", () => {
    const run = { ...complete, proofs: proofOf("S16", { bundle: null }) };
    expect(score(run).ok).toBe(true);
  });
  it.each([
    ["no bundle was tested", { ...complete, bundle: undefined }],
    ["another bundle was tested", { ...complete, bundle: "b".repeat(64) }],
    ["a claim is red", { ...complete, outcomes: new Map(complete.outcomes).set("N1", red) }],
    ["a claim is not proven", { ...complete, proofs: without("N1") }],
    [
      "proofs come from two commits",
      { ...complete, proofs: proofOf("N1", { commit: "0123456789" }) },
    ],
    [
      "proofs come from two bundles",
      { ...complete, proofs: proofOf("N1", { bundle: "b".repeat(64) }) },
    ],
    ["a proof names no bundle", { ...complete, proofs: proofOf("N1", { bundle: null }) }],
  ] satisfies ReadonlyArray<readonly [string, Run]>)("fails when %s", (_, run) => {
    expect(score(run).ok).toBe(false);
  });
});

describe("--update-ratchet", () => {
  const grown = withOutcome("S17", { ...red, fixture: "green" });
  it("adds what is green and never takes anything away", () => {
    const ratchet = grownRatchet({ ...grown, ratchet: { green: ["L1", "H1"], fixture: ["S16"] } });
    expect(ratchet?.green).toEqual(CLAIM_IDS.filter((id) => id !== "S17" && !DROPPED_IDS.has(id)));
    expect(ratchet?.fixture).toEqual(["S16", "S17"]);
  });
  it("changes nothing after a run that failed or checked a few claims", () => {
    expect(grownRatchet({ ...grown, outcomes: withOutcome("H1", red).outcomes })).toBeUndefined();
    expect(grownRatchet({ ...grown, only: new Set(["L1"]) })).toBeUndefined();
  });
});

describe("the bundle to install has a feed", () => {
  const feed = JSON.stringify({ version: 1, origin: "https://feeds.example" });
  const built = Object.keys(FEED_BUILD_ENV).map((name) => `${name}:\`/private/${name}\``);
  it.each([
    ["with a feed file and built-in paths", feed, `x={A:1,${built.join()}}`, true],
    ["not with a feed file alone", feed, "x={A:1}", false],
    [
      "not with an address the app refuses",
      feed.replace(".example", ".example/"),
      `x={${built.join()}}`,
      false,
    ],
    ["not with built-in paths alone", undefined, `x={${built.join()}}`, false],
    ["not when one path is missing", feed, `x={${built.slice(1).join()}}`, false],
    [
      "not when one path is empty",
      feed,
      `x={${built.slice(1).join()},VITE_WORKSPACE_DECISIONS_PATH:\`\`}`,
      false,
    ],
  ])("%s", (_, file, script, expected) => {
    const dist = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "glasshouse-"));
    NodeFS.mkdirSync(NodePath.join(dist, "assets"));
    NodeFS.writeFileSync(NodePath.join(dist, "assets/main.js"), script);
    if (file) NodeFS.writeFileSync(NodePath.join(dist, FEEDS_FILE), file);
    expect(bundleHasFeeds(dist)).toBe(expected);
    NodeFS.rmSync(dist, { recursive: true });
  });
});

describe("the fixture server of Space groups", () => {
  it("keeps an edit of its latest revision, and refuses any other", () => {
    const ask = spaceGroupsServer();
    const post = (revision: number, ...names: string[]) => {
      const groups = names.map((name) => ({ id: name, name, spaces: [] }));
      return ask({ method: "POST", body: JSON.stringify({ version: 1, revision, groups }) });
    };
    const none = { version: 1, revision: 0, groups: [] };
    expect(ask({ method: "GET", body: "" })).toEqual({ status: 200, value: none });

    const { status, value } = post(0, "Work");
    expect([status, value]).toEqual([200, expect.objectContaining({ revision: 1 })]);
    expect(post(0, "Other")).toEqual({
      status: 409,
      value: { error: "conflict", current: value },
    });
    expect(post(0, "Work")).toEqual({ status: 200, value });
    expect(ask({ method: "POST", body: "not groups" }).status).toBe(400);
    expect(ask({ method: "GET", body: "" })).toEqual({ status: 200, value });
  });
});

describe("one run at a time", () => {
  it("refuses a second one, and takes over from one that died", () => {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "glasshouse-"));
    const lock = NodePath.join(folder, "run.lock");
    const unlock = lockCheckout(lock);
    expect(() => lockCheckout(lock)).toThrow(`process ${process.pid}`);
    unlock();
    const { pid } = NodeChildProcess.spawnSync(process.execPath, ["--version"]);
    NodeFS.writeFileSync(lock, String(pid));
    lockCheckout(lock)();
    expect(NodeFS.existsSync(lock)).toBe(false);
    NodeFS.rmSync(folder, { recursive: true });
  });
});

describe("the live install", () => {
  it("is refused under any name", () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "glasshouse-"));
    const live = NodePath.join(home, ".t3");
    NodeFS.mkdirSync(live);
    NodeFS.symlinkSync(live, NodePath.join(home, "innocent"));
    for (const path of [".t3", ".t3/userdata/dist", "innocent/new", ".T3/x", ""]) {
      expect(() => assertOutsideLiveInstall(NodePath.join(home, path), live)).toThrow("Refusing");
    }
    assertOutsideLiveInstall(NodePath.join(home, "elsewhere"), live);
    NodeFS.rmSync(home, { recursive: true });
  });

  const inside = NodePath.join(NodeOS.userInfo().homedir, ".t3/glasshouse-test-of-nothing");
  it.each([
    ["score.ts", ["--only", "L2", "--dist", inside], {}],
    ["score.ts", ["--only", "L2"], { GLASSHOUSE_SHOTS: inside }],
    ["app.ts", ["--dist", inside], {}],
    ["app.ts", ["--screenshots", inside], {}],
  ])("is no folder for %s %j %j", (name, args, env) => {
    const command = NodeURL.fileURLToPath(new URL(`./${name}`, import.meta.url));
    const { status, stderr } = NodeChildProcess.spawnSync(process.execPath, [command, ...args], {
      encoding: "utf8",
      env: { ...process.env, ...env },
      timeout: 20_000,
    });
    expect(stderr).toContain(`Refusing to start: ${inside}`);
    expect(status).toBe(2);
  });
});

describe("the isolated run", () => {
  it("is told where to save pictures", () => {
    expect(isolatedEnvironment({ GLASSHOUSE_SHOTS: "/pictures", T3CODE_HOME: "/live" })).toEqual(
      expect.objectContaining({ GLASSHOUSE_SHOTS: "/pictures" }),
    );
    expect(isolatedEnvironment({ T3CODE_HOME: "/live" })).not.toHaveProperty("T3CODE_HOME");
  });
});
