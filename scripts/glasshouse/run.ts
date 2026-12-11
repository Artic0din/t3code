// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalConsole:off -- A command-line script.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { chromium, type Browser } from "playwright-core";

import "./checks/plumbing.ts";
import "./checks/sidebar.ts";
import "./checks/home.ts";
import "./checks/cards.ts";
import "./checks/decisions.ts";
import "./checks/spaces.ts";
import "./checks/pulse.ts";
import "./checks/chats.ts";
import { connectBackend, type Backend } from "./backend.ts";
import { ratchetHistory, readClaims, readProofs, readRatchet, writeRatchet } from "./files.ts";
import { registeredChecks, runCheck } from "./harness.ts";
import { STATE_DIR, STOP_SIGNALS } from "./isolation.ts";
import { CEILING, DROPPED_IDS, grownRatchet, score, type Outcome } from "./scoring.ts";
import { seed, type World } from "./seed.ts";
import {
  buildBundle,
  bundleHash,
  bundleHasFeeds,
  changedStockFiles,
  git,
  LEAVE_SIGNALS,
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
  const started = performance.now();
  const claims = readClaims();
  const proofs = readProofs();
  const ratchet = readRatchet();
  const only = given.only ? new Set(given.only.split(",").map((id) => id.trim())) : undefined;
  const unknown = [...(only ?? [])].filter((id) => !claims.some((claim) => claim.id === id));
  if (unknown.length > 0 || (only && given.final)) {
    console.error(
      unknown.length > 0 ? `No such claim: ${unknown.join(", ")}` : "--final checks every claim.",
    );
    return 2;
  }

  const untrusted: string[] = [];
  const changed = changedStockFiles();
  if (changed.length > 0) {
    untrusted.push(
      `the installed server and desktop are stock, but this checkout changes ${changed[0]}`,
    );
  }

  let app: { browser: Browser; stack: Stack; backend: Backend; world: World } | undefined;
  let failed: unknown;
  let bundle: string | undefined;
  const start = async () => {
    if (app) return app;
    // One failed start fails every check that needs the app, without trying 80 more times.
    if (failed) throw failed;
    try {
      const dist = given.dist ? NodePath.resolve(given.dist) : undefined;
      const bundles = {
        fixture: dist ?? buildBundle("fixture"),
        plain: dist ?? buildBundle("plain"),
      };
      bundle = bundleHash(bundles.plain);
      const stack = await startStack(bundles);
      for (const signal of STOP_SIGNALS) {
        process.on(signal, () => void stack.stop().finally(() => process.exit(1)));
      }
      const browser = await chromium.launch(LEAVE_SIGNALS);
      const backend = await connectBackend(stack);
      app = { browser, stack, backend, world: await seed(backend) };
      return app;
    } catch (error) {
      failed = error;
      throw error;
    }
  };

  const outcomes = new Map<string, Outcome>();
  const feedsConfigured = bundleHasFeeds(given.dist);
  try {
    for (const { id, check: name } of claims) {
      const check = registeredChecks.get(name);
      if (!check || (only && !only.has(id))) continue;
      const mustBeGreen = ratchet.green.includes(id) || ratchet.fixture.includes(id);
      const from = performance.now();
      const outcome = await runCheck(check, { id, proofs, feedsConfigured }, start, mustBeGreen);
      outcomes.set(id, outcome);
      const took = ((performance.now() - from) / 1000).toFixed(1);
      process.stderr.write(
        `${id.padEnd(4)}${outcome.verdict.padEnd(7)}${took.padStart(5)} s  ${outcome.why}\n`,
      );
    }
  } finally {
    if (app) {
      await app.browser.close();
      await app.backend.close();
      await app.stack.stop();
      untrusted.push(...[...app.stack.watch.breaches].map((breach) => `not isolated: ${breach}`));
    }
  }

  const run = {
    claims,
    proofs,
    ratchet,
    everRatcheted: ratchetHistory(),
    checks: new Set(registeredChecks.keys()),
    outcomes,
    untrusted,
    only,
    final: given.final,
  };
  if (given["update-ratchet"] && untrusted.length === 0) {
    const grown = grownRatchet(run);
    writeRatchet(grown);
    run.ratchet = grown;
  }
  const result = score(run);
  const { totals } = result;
  const installed = [...new Set(proofs.map((proof) => proof.commit))].join(", ");
  const seconds = Math.round((performance.now() - started) / 1000);
  console.log(`
checks green  ${totals.green}/106
proven live   ${totals.proven}/106 (installed build ${installed})
SCORE         ${totals.score.done}/106, ceiling ${CEILING} (plain ${totals.plain.done}/${totals.plain.of}, feed ${totals.feed.done}/${totals.feed.of})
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
    `\n${result.ok ? "PASS" : "FAIL"} in ${seconds} s. Details: ${NodePath.relative(process.cwd(), REPORT)}`,
  );
  return result.ok ? 0 : 1;
}
