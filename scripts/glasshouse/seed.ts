// What the isolated app holds: several projects, pinned leads and their children, and one chat in
// every state a person has to deal with. All of it is made up.
import { PROMPTS } from "./fake-agent.ts";
import { InfrastructureError } from "./stack.ts";
import type { Backend, Project, Thread } from "./backend.ts";

export const PULL_REQUEST = {
  number: 50,
  title: "Beta landing page",
  additions: 412,
  deletions: 28,
};
export const OLD_PULL_REQUEST = {
  number: 48,
  title: "Beta sign-up form",
  additions: 30,
  deletions: 5,
};
export const AUTOMATION = "Nightly backup check";
/** What a lead last said, which a Space falls back to when no feed has a catch-up. */
export const LEAD_LINE = "Done: Summarise the launch";

async function providerReady(backend: Backend, project: Project) {
  const deadline = performance.now() + 60_000;
  for (;;) {
    let made: Thread | undefined;
    try {
      return await backend.thread(
        project,
        "Check the icons",
        "Check the icons",
        "idle",
        (thread) => {
          made = thread;
        },
      );
    } catch (error) {
      if (made) await backend.dispatch({ type: "thread.delete", threadId: made.threadId });
      if (!/not advertised/.test(String(error)) || performance.now() > deadline) {
        throw new InfrastructureError(`The scripted agent does not start: ${error}`);
      }
    }
  }
}

export async function seed(backend: Backend) {
  const [atlas, borealis, cobalt, dune] = [
    await backend.project("Atlas"),
    await backend.project("Borealis"),
    await backend.project("Cobalt"),
    await backend.project("Dune"),
  ];
  const plain = await providerReady(backend, atlas);

  const pin = (thread: Thread, orderKey: string) =>
    backend.dispatch({ type: "thread.pin", threadId: thread.threadId, orderKey });

  const atlasLead = await backend.thread(atlas, "Atlas lead", "Summarise the launch");
  const atlasChild = await backend.fork(atlasLead, "Draft the launch notes");
  const newer = await backend.thread(atlas, "Rename the buttons", "Rename the buttons");
  await pin(atlasLead, "a0");
  await backend.schedule(atlas, AUTOMATION);

  // Borealis has rolled its lead over: the first lead is retired and a fresh one took its place.
  const retiredLead = await backend.thread(borealis, "Borealis lead", "Start the beta");
  const retiredChild = await backend.fork(retiredLead, "Write the beta notes");
  await pin(retiredLead, "a1");
  await backend.linkPullRequest(retiredLead, OLD_PULL_REQUEST);
  const borealisLead = await backend.thread(borealis, "Borealis lead", "Take over the beta");
  await backend.dispatch({ type: "thread.unpin", threadId: retiredLead.threadId });
  await pin(borealisLead, "a1");
  const shipped = await backend.thread(borealis, "Open the beta", PROMPTS.change);
  await backend.linkPullRequest(shipped, PULL_REQUEST);

  // Cobalt's lead is one by name only: nobody pinned it.
  const namedLead = await backend.thread(cobalt, "Cobalt lead", "Plan the import");
  const failed = await backend.thread(cobalt, "Nightly import", PROMPTS.fail, "failed");
  const working = await backend.thread(cobalt, "Long import", PROMPTS.work, "working");

  const question = await backend.thread(
    atlas,
    "Group the release notes",
    PROMPTS.question,
    "asking",
  );
  const command = await backend.thread(atlas, "Run the reminder tests", PROMPTS.command, "asking");
  const file = await backend.thread(borealis, "Move the reminder time", PROMPTS.file, "asking");

  return {
    projects: { atlas, borealis, cobalt, dune },
    threads: {
      plain,
      atlasLead,
      atlasChild,
      newer,
      retiredLead,
      retiredChild,
      borealisLead,
      shipped,
      namedLead,
      failed,
      working,
      question,
      command,
      file,
    },
  };
}

export type World = Awaited<ReturnType<typeof seed>>;
