// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-fetch, effecttsgo/global-timers -- Promise-side driver of one isolated server.
// State for the isolated app, made through the server's own commands: real events, never inserted
// rows.
import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2Command,
  type OrchestrationV2ShellSnapshot,
} from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { makeState, rpcClient, runPromise } from "../scenarios/t3.ts";
import type { AgentLogEntry } from "./fake-agent.ts";
import { AGENT_LOG, FAKE_AGENT, InfrastructureError, type Stack } from "./stack.ts";

type Shell = OrchestrationV2ShellSnapshot["threads"][number];
type ProjectShell = OrchestrationV2ShellSnapshot["projects"][number];
type NewCommand<C = OrchestrationV2Command> = C extends unknown ? Omit<C, "commandId"> : never;

export interface Project {
  readonly environmentId: string;
  readonly projectId: ProjectShell["id"];
  readonly title: string;
  readonly path: string;
}

export interface Thread {
  readonly environmentId: string;
  readonly projectId: ProjectShell["id"];
  readonly threadId: ThreadId;
  readonly title: string;
}

/** When a started thread has got as far as the caller needs. */
const reached = {
  asking: (shell: Shell) => shell.pendingRuntimeRequest !== null,
  idle: (shell: Shell) => shell.status === "completed" || shell.status === "idle",
  failed: (shell: Shell) => shell.status === "failed",
  working: (shell: Shell) => shell.status === "running",
} as const;
export type ThreadState = keyof typeof reached;

export const modelSelection = {
  instanceId: ProviderInstanceId.make(FAKE_AGENT.instanceId),
  model: FAKE_AGENT.model,
};
const creation = { createdBy: "user", creationSource: "web" } as const;

const uuid = () => NodeCrypto.randomUUID();
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function connectBackend(stack: Stack) {
  const state = makeState(stack.home);
  const scope = Scope.makeUnsafe();
  const client = await runPromise(
    rpcClient(stack.home, stack.serverOrigin).pipe(Effect.provideService(Scope.Scope, scope)),
  );
  const environmentId = await fetch(`${stack.origin}/.well-known/t3/environment`, {
    signal: AbortSignal.timeout(10_000),
  })
    .then((response) => response.json() as Promise<{ environmentId: string }>)
    .then((environment) => environment.environmentId);

  async function snapshot(): Promise<OrchestrationV2ShellSnapshot> {
    const first = await runPromise(
      client["orchestration.subscribeShell"]({}).pipe(
        Stream.filter((item) => item.kind === "snapshot"),
        Stream.runHead,
        Effect.timeout("10 seconds"),
      ),
    );
    const item = Option.getOrThrow(first);
    if (item.kind !== "snapshot") throw new InfrastructureError("The server sent no snapshot.");
    return item.snapshot;
  }

  const shellOf = async (threadId: ThreadId) =>
    (await snapshot()).threads.find((shell) => shell.id === threadId);

  async function dispatch(command: NewCommand) {
    await runPromise(
      client["orchestration.dispatchCommand"]({
        ...command,
        commandId: CommandId.make(uuid()),
      } as OrchestrationV2Command),
    );
  }

  async function waitFor(thread: Thread, state: ThreadState, seconds = 25) {
    const deadline = performance.now() + seconds * 1000;
    for (;;) {
      const shell = await shellOf(thread.threadId);
      if (shell && reached[state](shell)) return;
      if (performance.now() > deadline) {
        throw new InfrastructureError(
          `"${thread.title}" was not ${state} after ${seconds} s (${shell?.status ?? "no thread"}).`,
        );
      }
      await pause(150);
    }
  }

  async function send(thread: Thread, text: string) {
    await dispatch({
      type: "message.dispatch",
      ...creation,
      threadId: thread.threadId,
      messageId: MessageId.make(uuid()),
      text,
      attachments: [],
      dispatchMode: { type: "start_immediately" },
    });
  }

  return {
    environmentId,
    snapshot,
    shellOf,
    dispatch,
    waitFor,
    send,

    async project(title: string): Promise<Project> {
      const path = await state.state.project(title, { "README.md": `# ${title}\n` });
      const projects = (await snapshot()).projects;
      const project = projects.findLast((entry) => entry.title === title);
      if (!project) throw new InfrastructureError(`Project ${title} was not created.`);
      return { environmentId, projectId: project.id, title, path };
    },

    /**
     * Starts a chat with the scripted agent and waits until it has got to `until`. `created` hears
     * of the chat first, since the rest can fail.
     */
    async thread(
      project: Project,
      title: string,
      prompt: string,
      until: ThreadState = "idle",
      created: (thread: Thread) => void = () => {},
    ): Promise<Thread> {
      const threadId = ThreadId.make(uuid());
      const thread = { environmentId, projectId: project.projectId, threadId, title };
      await dispatch({
        type: "thread.create",
        ...creation,
        threadId,
        projectId: project.projectId,
        title,
        titleRenamed: true,
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
      });
      created(thread);
      await send(thread, prompt);
      await waitFor(thread, until);
      return thread;
    },

    async fork(source: Thread, title: string): Promise<Thread> {
      const threadId = ThreadId.make(uuid());
      await dispatch({
        type: "thread.fork",
        ...creation,
        sourceThreadId: source.threadId,
        targetThreadId: threadId,
        sourcePoint: { type: "latest_stable" },
        title,
      });
      return { ...source, threadId, title };
    },

    async linkPullRequest(
      thread: Thread,
      pull: {
        readonly number: number;
        readonly title: string;
        readonly additions: number;
        readonly deletions: number;
      },
    ) {
      const { number, title, additions, deletions } = pull;
      const key = { host: "github.com", repository: "example/demo", number };
      await dispatch({
        type: "thread.pull-request.link",
        threadId: thread.threadId,
        ...key,
        url: `https://github.com/example/demo/pull/${number}`,
        source: "manual",
      });
      const now = new Date().toISOString();
      await dispatch({
        type: "thread.pull-request-link.sync",
        threadId: thread.threadId,
        ...key,
        snapshot: {
          state: "open",
          title,
          headBranch: `change-${number}`,
          baseBranch: "main",
          isDraft: false,
          updatedAt: now,
          syncedAt: now,
          additions,
          deletions,
          checksState: "passing",
        },
        stack: null,
      } as NewCommand);
    },

    async schedule(project: Project, title: string) {
      await runPromise(
        client["scheduledTasks.upsert"]({
          title,
          prompt: "Say hello",
          enabled: false,
          schedule: { type: "interval", everyMs: 86_400_000 },
          projectId: project.projectId,
          workspaceStrategy: { type: "root" },
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
        } as never),
      );
    },

    /** What reached the scripted agent, oldest first. */
    agentLog(): AgentLogEntry[] {
      return NodeFS.readFileSync(AGENT_LOG, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as AgentLogEntry);
    },

    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}

export type Backend = Awaited<ReturnType<typeof connectBackend>>;
