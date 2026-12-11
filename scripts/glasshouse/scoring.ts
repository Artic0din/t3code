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
  /** Needed where no check can look: how another person repeats what was checked. */
  readonly evidence?: Evidence;
}

export interface Evidence {
  /** What was checked. */
  readonly checked: string;
  /** The day, or the day and time. */
  readonly when: string;
  /** The build or server it was checked on. */
  readonly against: string;
  /** The command or the steps to run again. */
  readonly repeat: string;
  /** What they showed. */
  readonly result: string;
}

export interface Ratchet {
  /** Claims whose check must stay green. */
  readonly green: ReadonlyArray<string>;
  /** Feed claims whose fixture half must stay green while no feed is configured. */
  readonly fixture: ReadonlyArray<string>;
}

/** What earlier commits held, so that taking something out shows. */
export interface History extends Ratchet {
  readonly proofs: ReadonlyArray<LiveProof>;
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

/** Claims that live outside this repository, where the record in live-proof.json is all there is. */
const RECORD_ONLY: ReadonlySet<string> = new Set(["D14", "D15", "D16", "D17", "D25", "L7"]);

/**
 * Claims the owner gave up, see IMPOSSIBLE.md. They never count, and their fixture halves stay in
 * the ratchet.
 */
export const DROPPED_IDS: ReadonlySet<string> = new Set([
  "S16",
  "U3",
  "U8",
  "U10",
  "U11",
  "U12",
  "U13",
  "U14",
  "U15",
  "U17",
]);
/** The highest score there can be. */
export const CEILING = CLAIM_IDS.length - DROPPED_IDS.size;

/** What a record lacks before somebody else could repeat it. It is still a note, not a check. */
export function evidenceProblem({ id, evidence }: LiveProof): string | undefined {
  for (const field of ["checked", "when", "against", "repeat", "result"] as const) {
    if (!evidence?.[field]?.trim()) return `live proof ${id} has no evidence.${field}`;
  }
  const { when = "" } = evidence ?? {};
  if (!/^\d{4}-\d{2}-\d{2}/.test(when) || Number.isNaN(Date.parse(when))) {
    return `live proof ${id} has no date in evidence.when`;
  }
  return undefined;
}

/** A proof only counts when it is of the claim's kind and says when, on what, and what was seen. */
export function proofProblem(proof: LiveProof, claims: ReadonlyArray<Claim>): string | undefined {
  const claim = claims.find((entry) => entry.id === proof.id);
  if (!claim) return `live proof ${proof.id} is for no claim`;
  if (proof.kind !== claim.proof) return `live proof ${proof.id} must be of kind ${claim.proof}`;
  if (!/^[0-9a-f]{10,40}$/.test(proof.commit)) return `live proof ${proof.id} names no commit`;
  if (proof.bundle === null ? proof.kind === "bundle" : !/^[0-9a-f]{64}$/.test(proof.bundle)) {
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
  return RECORD_ONLY.has(proof.id) ? evidenceProblem(proof) : undefined;
}

export interface Run {
  readonly claims: ReadonlyArray<Claim>;
  readonly proofs: ReadonlyArray<LiveProof>;
  readonly ratchet: Ratchet;
  /** Undefined where Git cannot tell. */
  readonly history: History | undefined;
  readonly checks: ReadonlySet<string>;
  readonly outcomes: ReadonlyMap<string, Outcome>;
  /** Reasons the run itself cannot be trusted, such as a broken isolation. */
  readonly untrusted: ReadonlyArray<string>;
  /** The claims asked for with --only. */
  readonly only?: ReadonlySet<string> | undefined;
  /** The hash of the built app that was given to test. */
  readonly bundle?: string | undefined;
  readonly final: boolean;
}

export const NO_HISTORY =
  "Git has no full history of ratchet.json here, so a full run proves nothing. Run it in a full clone of the fork, or check a few claims with --only.";

/** Everything wrong with the committed files. Each one fails the run. */
export function fileProblems(
  run: Pick<Run, "claims" | "proofs" | "ratchet" | "history" | "checks" | "only">,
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
  if (!run.history && !run.only) problems.push(NO_HISTORY);
  const proven = new Set<string>();
  for (const proof of run.proofs) {
    const problem = proofProblem(proof, run.claims);
    if (problem) problems.push(problem);
    if (proven.has(proof.id)) problems.push(`${proof.id} has two live proofs`);
    proven.add(proof.id);
  }
  for (const part of ["green", "fixture"] as const) {
    for (const id of run.history?.[part] ?? []) {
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
  readonly check: "green" | "red" | "dropped" | "ERROR" | "not run";
  readonly proven: boolean;
  readonly scored: boolean;
  readonly why: string;
}

export function score(run: Run) {
  const isAsked = (id: string) => run.only === undefined || run.only.has(id);
  const isValid = (proof: LiveProof) => proofProblem(proof, run.claims) === undefined;
  const isProven = (id: string) => run.proofs.some((proof) => proof.id === id && isValid(proof));
  const everProven = new Set(run.history?.proofs.filter(isValid).map((proof) => proof.id));
  const rows = run.claims.map((claim): Row => {
    const outcome = run.outcomes.get(claim.id);
    const dropped = DROPPED_IDS.has(claim.id);
    const verdict = outcome?.verdict === "error" ? "ERROR" : (outcome?.verdict ?? "not run");
    // A broken or skipped check still shows, since its fixture half is held.
    const check = dropped && (verdict === "green" || verdict === "red") ? "dropped" : verdict;
    const proven = !dropped && isProven(claim.id);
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
    if (everProven.has(row.id) && !DROPPED_IDS.has(row.id) && !isProven(row.id)) {
      return [`${row.id} lost its live proof`];
    }
    if (run.ratchet.green.includes(row.id)) {
      return row.check === "green" ? [] : [`${row.id} ${row.check}: ${row.why}`];
    }
    if (run.ratchet.fixture.includes(row.id)) {
      const { fixture } = run.outcomes.get(row.id) ?? {};
      return fixture === "green" ? [] : [`${row.id} broke on its fixture: ${row.why}`];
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
    if (totals.score.done !== CEILING) {
      failures.push(`final: the score is ${totals.score.done}/${CLAIM_IDS.length}, not ${CEILING}`);
    }
    const counted = run.proofs.filter(({ id }) => rows.some((row) => row.id === id && row.scored));
    const commits = new Set(counted.map((proof) => proof.commit));
    if (commits.size > 1) failures.push("final: the live proofs are not all from one build");
    const others = counted.filter(({ bundle }) => !run.bundle || bundle !== run.bundle);
    if (others.length > 0) {
      const ids = others.map((proof) => proof.id).join(" ");
      failures.push(`final: live proofs of another bundle than the one tested with --dist: ${ids}`);
    }
  }
  return { rows, regressions, failures, totals, ok: regressions.length + failures.length === 0 };
}

/** The ratchet with everything that is green now, after a full run that passed. It only ever grows. */
export function grownRatchet(run: Run): Ratchet | undefined {
  if (run.only || !score(run).ok) return undefined;
  const inOrder = (ids: Iterable<string>) => {
    const wanted = new Set(ids);
    return run.claims.map((claim) => claim.id).filter((id) => wanted.has(id));
  };
  const outcomes = [...run.outcomes];
  return {
    green: inOrder([
      ...run.ratchet.green,
      ...outcomes.flatMap(([id, outcome]) =>
        outcome.verdict === "green" && !DROPPED_IDS.has(id) ? [id] : [],
      ),
    ]),
    fixture: inOrder([
      ...run.ratchet.fixture,
      ...outcomes.flatMap(([id, outcome]) => (outcome.fixture === "green" ? [id] : [])),
    ]),
  };
}
