// The score itself: what the claims, the checks' outcomes, the live proofs and the ratchet add up
// to. Nothing here touches the app, so scoring.test.ts can try to cheat it.

export type ProofKind = "static" | "view" | "bundle" | "data";

export interface Claim {
  readonly id: string;
  readonly section: string;
  readonly claim: string;
  readonly source: "plain" | "feed";
  readonly baseline: string;
  readonly knownGap: boolean;
  readonly note: string;
  /** The one check that decides whether the claim holds. */
  readonly check: string;
  /** How the claim is proven in the installed app. */
  readonly proof: ProofKind;
}

export interface LiveProof {
  readonly id: string;
  /** The commit the installed build was made from. */
  readonly commit: string;
  /** `bundleHash` of the installed build, or null where the audit recorded none. */
  readonly bundle: string | null;
  readonly date: string;
  readonly kind: ProofKind;
  readonly seen: string;
  /** The real source of `data`: a feed or service, never a record posted by hand. */
  readonly source?: string;
}

export interface Ratchet {
  /** Claims whose check must stay green. */
  readonly green: ReadonlyArray<string>;
  /** Feed claims whose fixture half must stay green while no feed is configured. */
  readonly fixture: ReadonlyArray<string>;
}

export interface Outcome {
  /** `error` is trouble with the machinery. It is never a verdict about the claim. */
  readonly verdict: "green" | "red" | "error";
  readonly why: string;
  readonly fixture?: "green" | "red";
}

const SECTIONS = { L: 8, N: 15, H: 9, D: 25, S: 23, U: 22, C: 4 };
/** The 106 claims of the audit. None can be added, renamed or dropped. */
export const CLAIM_IDS = Object.entries(SECTIONS).flatMap(([section, count]) =>
  Array.from({ length: count }, (_, index) => `${section}${index + 1}`),
);

/** A proof only counts when it is of the claim's kind and says when, on what, and what was seen. */
export function proofProblem(proof: LiveProof, claims: ReadonlyArray<Claim>): string | undefined {
  const claim = claims.find((entry) => entry.id === proof.id);
  if (!claim) return `live proof ${proof.id} is for no claim`;
  if (proof.kind !== claim.proof) return `live proof ${proof.id} must be of kind ${claim.proof}`;
  if (!/^[0-9a-f]{10,40}$/.test(proof.commit)) return `live proof ${proof.id} names no commit`;
  if (proof.bundle !== null && !/^[0-9a-f]{64}$/.test(proof.bundle)) {
    return `live proof ${proof.id} has no valid bundle hash`;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(proof.date)) return `live proof ${proof.id} has no date`;
  if (!proof.seen?.trim()) return `live proof ${proof.id} does not say what was seen`;
  if (proof.kind === "data" && !proof.source?.trim()) {
    return `live proof ${proof.id} does not name its real source`;
  }
  if (/\bby hand\b|\bmanual/i.test(proof.source ?? "")) {
    return `live proof ${proof.id} rests on a record posted by hand`;
  }
  return undefined;
}

export interface Run {
  readonly claims: ReadonlyArray<Claim>;
  readonly proofs: ReadonlyArray<LiveProof>;
  readonly ratchet: Ratchet;
  /** Every id that any committed ratchet has held, so that removing one shows. */
  readonly everRatcheted: Ratchet;
  readonly checks: ReadonlySet<string>;
  readonly outcomes: ReadonlyMap<string, Outcome>;
  /** Reasons the run itself cannot be trusted, such as a broken isolation. */
  readonly untrusted: ReadonlyArray<string>;
  /** The claims asked for with --only. */
  readonly only?: ReadonlySet<string> | undefined;
  readonly final: boolean;
}

/** Everything wrong with the committed files. Each one fails the run. */
export function fileProblems(
  run: Pick<Run, "claims" | "proofs" | "ratchet" | "everRatcheted" | "checks">,
): string[] {
  const problems: string[] = [];
  const ids = run.claims.map((claim) => claim.id);
  if (ids.toSorted().join() !== CLAIM_IDS.toSorted().join()) {
    problems.push("claims.json does not hold exactly the 106 claims");
  }
  const owners = new Map<string, string>();
  for (const { id, check } of run.claims) {
    if (!check) problems.push(`${id} has no check`);
    else if (!run.checks.has(check)) problems.push(`${id}'s check "${check}" does not exist`);
    else if (owners.has(check)) problems.push(`${id} shares its check with ${owners.get(check)}`);
    owners.set(check, id);
  }
  const proven = new Set<string>();
  for (const proof of run.proofs) {
    const problem = proofProblem(proof, run.claims);
    if (problem) problems.push(problem);
    if (proven.has(proof.id)) problems.push(`${proof.id} has two live proofs`);
    proven.add(proof.id);
  }
  for (const part of ["green", "fixture"] as const) {
    for (const id of run.everRatcheted[part]) {
      // A fixture half that is ratcheted as a whole claim is still held.
      const held = run.ratchet[part].includes(id) || run.ratchet.green.includes(id);
      if (!held) problems.push(`${id} was removed from the ratchet (${part})`);
    }
    for (const id of run.ratchet[part]) {
      if (!ids.includes(id)) problems.push(`the ratchet names ${id}, which is no claim`);
    }
  }
  return problems;
}

export interface Row {
  readonly id: string;
  readonly claim: string;
  readonly source: Claim["source"];
  readonly check: "green" | "red" | "ERROR" | "not run";
  readonly proven: boolean;
  readonly scored: boolean;
  readonly why: string;
}

export function score(run: Run) {
  const isAsked = (id: string) => run.only === undefined || run.only.has(id);
  const isProven = (id: string) => {
    const proof = run.proofs.find((entry) => entry.id === id);
    return proof !== undefined && proofProblem(proof, run.claims) === undefined;
  };
  const rows = run.claims.map((claim): Row => {
    const outcome = run.outcomes.get(claim.id);
    const check = outcome?.verdict === "error" ? "ERROR" : (outcome?.verdict ?? "not run");
    const proven = isProven(claim.id);
    return {
      id: claim.id,
      claim: claim.claim,
      source: claim.source,
      check,
      proven,
      scored: check === "green" && proven,
      why: outcome?.why ?? "",
    };
  });
  const regressions = rows.flatMap((row) => {
    if (!isAsked(row.id)) return [];
    if (run.ratchet.green.includes(row.id)) {
      return row.check === "green" ? [] : [`${row.id} ${row.check}: ${row.why}`];
    }
    if (run.ratchet.fixture.includes(row.id)) {
      const { fixture } = run.outcomes.get(row.id) ?? {};
      return fixture === "green" ? [] : [`${row.id} ${row.check} on its fixture: ${row.why}`];
    }
    return [];
  });
  const failures = [...run.untrusted, ...fileProblems(run)];
  for (const row of rows) {
    if (!isAsked(row.id)) continue;
    if (row.check === "not run") failures.push(`${row.id} was not checked`);
    if (row.check === "ERROR") failures.push(`${row.id} ended in an ERROR: ${row.why}`);
  }
  const count = (list: ReadonlyArray<Row>) => ({
    done: list.filter((row) => row.scored).length,
    of: list.length,
  });
  const totals = {
    green: rows.filter((row) => row.check === "green").length,
    proven: rows.filter((row) => row.proven).length,
    score: count(rows),
    plain: count(rows.filter((row) => row.source === "plain")),
    feed: count(rows.filter((row) => row.source === "feed")),
  };
  if (run.final) {
    if (totals.score.done !== CLAIM_IDS.length) {
      failures.push(`final: the score is ${totals.score.done}, not ${CLAIM_IDS.length}`);
    }
    const builds = new Set(run.proofs.map((proof) => `${proof.commit} ${proof.bundle}`));
    if (builds.size !== 1 || run.proofs.some((proof) => proof.bundle === null)) {
      failures.push("final: the live proofs are not all from one build");
    }
  }
  return { rows, regressions, failures, totals, ok: regressions.length + failures.length === 0 };
}

/** The ratchet with everything that is green now. It only ever grows. */
export function grownRatchet(run: Pick<Run, "ratchet" | "outcomes" | "claims">): Ratchet {
  const inOrder = (ids: Iterable<string>) => {
    const wanted = new Set(ids);
    return run.claims.map((claim) => claim.id).filter((id) => wanted.has(id));
  };
  const outcomes = [...run.outcomes];
  return {
    green: inOrder([
      ...run.ratchet.green,
      ...outcomes.flatMap(([id, outcome]) => (outcome.verdict === "green" ? [id] : [])),
    ]),
    fixture: inOrder([
      ...run.ratchet.fixture,
      ...outcomes.flatMap(([id, outcome]) => (outcome.fixture === "green" ? [id] : [])),
    ]),
  };
}
