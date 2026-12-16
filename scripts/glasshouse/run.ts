// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-console -- A command-line script.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import type { Browser } from "playwright-core";

import "./checks/plumbing.ts";
import "./checks/sidebar.ts";
import "./checks/home.ts";
import "./checks/cards.ts";
import "./checks/decisions.ts";
import "./checks/spaces.ts";
import "./checks/pulse.ts";
import "./checks/chats.ts";
import { connectBackend, type Backend } from "./backend.ts";
import { launchBrowser } from "./browser.ts";
import { readClaims, readHistory, readProofs, readRatchet, writeRatchet } from "./files.ts";
import { registeredChecks, runCheck } from "./harness.ts";
import { givenFolder, lockCheckout, STATE_DIR, supervised } from "./isolation.ts";
import { CEILING, DROPPED_IDS, grownRatchet, NO_HISTORY, score, type Outcome } from "./scoring.ts";
import { seed, type World } from "./seed.ts";
import {
  buildBundle,
  bundleHash,
  bundleHasFeeds,
  changedStockFiles,
  git,
  startStack,
  type Stack,
} from "./stack.ts";

const REPORT = NodePath.join(STATE_DIR, "score.json");

const NEVER = "no data source, dropped by the owner, see IMPOSSIBLE.md";

const USAGE = `node scripts/glasshouse/score.ts [options]
  --only D6,D8       check only these claims
  --dist <folder>    test this built web app instead of building one
  --final            also require every claim that was not dropped, all proven on one installed build
  --update-ratchet   add everything that is green now to ratchet.json`;

function options(args: ReadonlyArray<string>) {
  const { values } = NodeUtil.parseArgs({
    args: [...args].filter((arg) => arg !== "--"),
    options: {
      only: { type: "string" },
      dist: { type: "string" },
      final: { type: "boolean", default: false },
      "update-ratchet": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  return values;
}

export async function main(args: ReadonlyArray<string>): Promise<number> {
  const given = options(args);
  if (given.help) {
    console.log(USAGE);
    return 0;
  }
  const dist = givenFolder(given.dist);
  givenFolder(process.env.GLASSHOUSE_SHOTS);
  const from = performance.now();
  const claims = readClaims();
  const proofs = readProofs();
  const ratchet = readRatchet();
  const only = given.only ? new Set(given.only.split(",").map((id) => id.trim())) : undefined;
  const unknown = [...(only ?? [])].filter((id) => !claims.some((claim) => claim.id === id));
  const history = readHistory();
  const misuse =
    (unknown.length > 0 && `No such claim: ${unknown.join(", ")}`) ||
    (only && given.final && "--final checks every claim.") ||
    (only && given["update-ratchet"] && "--update-ratchet checks every claim.") ||
    (given.final && !dist && "--final needs the installed build: --dist <folder>.") ||
    (!only && !history && NO_HISTORY);
  if (misuse) {
    console.error(misuse);
    return 2;
  }

  const untrusted: string[] = [];
  let changed: string[] = [];
  try {
    changed = changedStockFiles();
  } catch (error) {
    // A shallow clone does not have the release to compare with.
    if (!only) throw error;
  }
  if (changed.length > 0) {
    untrusted.push(
      `the installed server and desktop are stock, but this checkout changes ${changed[0]}`,
    );
  }

  let app: { browser: Browser; stack: Stack; backend: Backend; world: World } | undefined;
  let stack: Stack | undefined;
  let tested = "none, no check needed the app";
  const bundle = dist && bundleHash(dist);
  const outcomes = new Map<string, Outcome>();
  const feedsConfigured = bundleHasFeeds(dist);

  const finished = await supervised(async (started) => {
    started.defer(lockCheckout());
    let failed: unknown;
    const start = async () => {
      if (app) return app;
      // One failed start fails every check that needs the app, without trying 80 more times.
      if (failed) throw failed;
      try {
        const bundles = {
          fixture: dist ?? buildBundle("fixture"),
          plain: dist ?? buildBundle("plain"),
        };
        tested = bundle
          ? `${bundle}, given with --dist`
          : `${bundleHash(bundles.fixture)}, built here with fixture feeds, and ${bundleHash(bundles.plain)}, without`;
        stack = await startStack(bundles, started);
        const browser = await launchBrowser();
        started.defer(() => browser.close());
        const backend = await connectBackend(stack);
        started.defer(backend.close);
        app = { browser, stack, backend, world: await seed(backend) };
        return app;
      } catch (error) {
        failed = error;
        throw error;
      }
    };
    for (const { id, check: name } of claims) {
      const check = registeredChecks.get(name);
      if (!check || (only && !only.has(id))) continue;
      const mustBeGreen = ratchet.green.includes(id) || ratchet.fixture.includes(id);
      const checkFrom = performance.now();
      const outcome = await runCheck(check, { id, proofs, feedsConfigured }, start, mustBeGreen);
      outcomes.set(id, outcome);
      const took = ((performance.now() - checkFrom) / 1000).toFixed(1);
      process.stderr.write(
        `${id.padEnd(4)}${outcome.verdict.padEnd(7)}${took.padStart(5)} s  ${outcome.why}\n`,
      );
    }
    return true;
  });
  if (!finished) return 1;
  for (const breach of stack?.watch.breaches ?? []) untrusted.push(`not isolated: ${breach}`);

  const run = {
    claims,
    proofs,
    ratchet,
    history,
    checks: new Set(registeredChecks.keys()),
    outcomes,
    untrusted,
    only,
    bundle,
    final: given.final,
  };
  const result = score(run);
  const grown = given["update-ratchet"] ? grownRatchet(run) : undefined;
  if (grown) {
    writeRatchet(grown);
    run.ratchet = grown;
  }
  const partial = only ? ` (PARTIAL: only ${[...only].join(", ")})` : "";
  const { totals } = result;
  const installed = [...new Set(proofs.map((proof) => proof.commit))].join(", ");
  const seconds = Math.round((performance.now() - from) / 1000);
  console.log(`
tested bundle ${tested}
checks green  ${totals.green}/106
proven live   ${totals.proven}/106 (installed build ${installed})
SCORE         ${totals.score.done}/106, ceiling ${CEILING} (plain ${totals.plain.done}/${totals.plain.of}, feed ${totals.feed.done}/${totals.feed.of})${partial}
dropped       ${[...DROPPED_IDS].join(" ")} (${NEVER})
regressions   ${result.regressions.length || "none"}${result.regressions.map((line) => `\n  ${line}`).join("")}`);
  if (result.failures.length > 0) {
    console.log(
      `failures      ${result.failures.length}${result.failures.map((line) => `\n  ${line}`).join("")}`,
    );
  }
  const fresh = claims.filter(
    (claim) =>
      outcomes.get(claim.id)?.verdict === "green" &&
      !run.ratchet.green.includes(claim.id) &&
      !DROPPED_IDS.has(claim.id),
  );
  if (fresh.length > 0) {
    console.log(
      `newly green   ${fresh.map((claim) => claim.id).join(" ")} (--update-ratchet keeps them)`,
    );
  }
  console.log("\nid   check    live  claim");
  for (const row of result.rows) {
    if (only && !only.has(row.id)) continue;
    const reason = row.check === "dropped" ? NEVER : row.why;
    const why = row.check === "green" ? "" : `  [${reason}]`;
    console.log(
      `${row.id.padEnd(5)}${row.check.padEnd(9)}${(row.proven ? "yes" : "-").padEnd(6)}${row.claim}${why}`,
    );
  }
  NodeFS.writeFileSync(
    REPORT,
    `${JSON.stringify(
      {
        at: new Date().toISOString(),
        commit: git("rev-parse", "HEAD").trim(),
        bundle: bundle ?? null,
        tested,
        feedsConfigured,
        seconds,
        only: only ? [...only] : null,
        ...result,
        outcomes: Object.fromEntries(outcomes),
      },
      null,
      2,
    )}\n`,
  );
  console.log(
    `\n${result.ok ? "PASS" : "FAIL"}${partial} in ${seconds} s. Details: ${NodePath.relative(process.cwd(), REPORT)}`,
  );
  return result.ok ? 0 : 1;
}
