#!/usr/bin/env node
// `node scripts/glasshouse/score.ts`: checks all 106 Glasshouse claims against the isolated app and fails
// when one that worked before no longer does. See README.md.
import { isIsolatedRun, runIsolated } from "./isolation.ts";

runIsolated();
if (isIsolatedRun()) {
  const { main } = await import("./run.ts");
  process.exit(await main(process.argv.slice(2)));
}
