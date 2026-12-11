// Ways to cheat the scorer, each of which has to fail.
import { describe, expect, it } from "vite-plus/test";

import {
  CLAIM_IDS,
  grownRatchet,
  score,
  type Claim,
  type LiveProof,
  type Outcome,
  type Run,
} from "./scoring.ts";

const green: Outcome = { verdict: "green", why: "" };
const red: Outcome = { verdict: "red", why: "not shown" };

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
}));
const honest: Run = {
  claims,
  proofs,
  ratchet: { green: ["L1", "H1"], fixture: ["S16"] },
  everRatcheted: { green: ["L1", "H1"], fixture: ["S16"] },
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
    const result = score({ ...honest, proofs: without("N1") });
    expect(result.ok).toBe(true);
    expect(result.totals).toEqual({
      green: 105,
      proven: 105,
      score: { done: 104, of: 106 },
      plain: { done: 104, of: 105 },
      feed: { done: 0, of: 1 },
    });
  });

  it("may be red where nothing was promised", () => {
    expect(score(withOutcome("N1", red)).ok).toBe(true);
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
    "a run that was not isolated": { ...honest, untrusted: ["not isolated"] },
    "a proof of the wrong kind": { ...honest, proofs: proofOf("N1", { kind: "static" }) },
    "a proof that says nothing": { ...honest, proofs: proofOf("N1", { seen: " " }) },
    "a data proof without a source": { ...honest, proofs: proofOf("D25", { source: "" }) },
    "a data proof posted by hand": {
      ...honest,
      proofs: proofOf("D25", { source: "a record posted by hand" }),
    },
    "two proofs of one claim": { ...honest, proofs: [...proofs, ...proofs.slice(0, 1)] },
  };
  it.each(Object.entries(cheats))("%s", (_, run) => {
    expect(score(run).ok).toBe(false);
  });

  it("a proof that does not count adds nothing to the score", () => {
    const { totals } = score({ ...honest, proofs: proofOf("N1", { kind: "static" }) });
    expect(totals.proven).toBe(105);
    expect(totals.score.done).toBe(104);
  });
});

describe("the final run", () => {
  const complete: Run = { ...withOutcome("S16", { ...green, fixture: "green" }), final: true };
  it("passes with 106 of 106, all proven on one build", () => {
    expect(score(complete).ok).toBe(true);
    expect(score(complete).totals.score).toEqual({ done: 106, of: 106 });
  });
  it.each([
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
  it("adds what is green and never takes anything away", () => {
    const run = {
      ...honest,
      outcomes: new Map([
        ["H1", red],
        ["N1", green],
        ["S17", { ...red, fixture: "green" as const }],
      ]),
    };
    expect(grownRatchet(run)).toEqual({ green: ["L1", "N1", "H1"], fixture: ["S16", "S17"] });
  });
});
