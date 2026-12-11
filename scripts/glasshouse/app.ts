#!/usr/bin/env node
// `node scripts/glasshouse/app.ts`: the isolated app with made-up projects and chats, for people and for
// agents that build dashboard features. See README.md.
import { isIsolatedRun, runCommand, runIsolated } from "./isolation.ts";

runIsolated();
if (isIsolatedRun()) {
  const { main } = await import("./run-app.ts");
  await runCommand(main);
}
