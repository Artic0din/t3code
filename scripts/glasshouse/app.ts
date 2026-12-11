#!/usr/bin/env node
// `vp run glasshouse:app`: the isolated app with made-up projects and chats, for people and for
// agents that build dashboard features. See README.md.
import { isIsolatedRun, runIsolated } from "./isolation.ts";

runIsolated();
if (isIsolatedRun()) {
  const { main } = await import("./run-app.ts");
  process.exit(await main(process.argv.slice(2)));
}
