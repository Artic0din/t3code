#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off -- A command-line script.
// Breaks a feature in a copy of the built app and expects the scorer to notice. About a minute:
// `node scripts/glasshouse/self-test.ts`. scoring.test.ts covers the cheats that need no app.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { isIsolatedRun, REPO, runIsolated, STATE_DIR } from "./isolation.ts";
import { buildBundle } from "./stack.ts";

/** Scores one claim on a built app. */
function scoreOf(dist: string, id: string) {
  const { status, stdout, stderr } = NodeChildProcess.spawnSync(
    process.execPath,
    [NodePath.join(REPO, "scripts/glasshouse/score.ts"), "--dist", dist, "--only", id],
    { encoding: "utf8" },
  );
  return { status, report: `${stdout}\n${stderr}` };
}

function expect(what: string, holds: boolean, report: string) {
  console.log(`${holds ? "ok  " : "FAIL"} ${what}`);
  if (holds) return;
  console.error(report);
  process.exit(1);
}

if (process.argv.includes("--help")) {
  console.log(
    "node scripts/glasshouse/self-test.ts: breaks a feature, expects the score to notice",
  );
  process.exit(0);
}
runIsolated();
if (isIsolatedRun()) {
  const working = buildBundle("fixture");
  const broken = NodePath.join(STATE_DIR, "dist-broken");
  NodeFS.rmSync(broken, { recursive: true, force: true });
  NodeFS.cpSync(working, broken, { recursive: true });
  const scripts = NodePath.join(broken, "assets");
  for (const file of NodeFS.readdirSync(scripts).filter((name) => name.endsWith(".js"))) {
    const path = NodePath.join(scripts, file);
    const source = NodeFS.readFileSync(path, "utf8");
    const changed = source.replaceAll(/Good (?=morning|afternoon|evening)/g, "Bad ");
    if (changed !== source) NodeFS.writeFileSync(path, changed);
  }

  const before = scoreOf(working, "H1");
  expect("a working greeting is green and exits 0", before.status === 0, before.report);
  const after = scoreOf(broken, "H1");
  expect("a broken greeting exits 1", after.status === 1, after.report);
  expect("... as a regression", /^ {2}H1 red: it says "Bad /m.test(after.report), after.report);
  NodeFS.rmSync(broken, { recursive: true, force: true });
}
