import {
  OrchestrationV2DispatchCommandError,
  type CommandId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import "../index.css";
import "./workspaceDashboard.css";

import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import type { PendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";

import * as Effect from "effect/Effect";
import { AsyncResult, Atom } from "effect/reactivity";

import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { beforeEach, vi } from "vite-plus/test";
import { environmentThreadDetails } from "../state/threads";

const state = vi.hoisted(() => ({
  threads: [] as readonly EnvironmentThreadShell[],
  projects: [] as readonly EnvironmentProject[],
  useThreads: vi.fn<() => readonly EnvironmentThreadShell[]>(),
  approve: vi.fn(),
  detailStream: vi.fn(),
  answer: vi.fn(),
  dismissOnHost: vi.fn(),
  reply: vi.fn(),
  snooze: vi.fn(),
  openDraft: vi.fn(),
}));

// Browser mode resolves importOriginal from this helper using Vite’s root URL.
vi.mock("/src/workspaceDashboard/everyChatListKnown.ts", async () => {
  const { Atom } = await import("effect/reactivity");
  return { everyChatListKnownAtom: Atom.make(true) };
});
vi.mock("/src/env.ts", () => ({ isElectron: true }));
vi.mock("/src/state/entities.ts", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useQuietThreadShells: () => state.useThreads(),
  useProjects: () => state.projects,
  useAllEnvironmentShellsBootstrapped: () => true,
  readProject: () => state.projects[0] ?? null,
  readThreadShell: ({ environmentId, threadId }: ScopedThreadRef) =>
    state.threads.find(
      (thread) => thread.environmentId === environmentId && thread.id === threadId,
    ) ?? null,
}));
vi.mock("/src/state/environments.ts", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  useEnvironments: () => ({ isReady: true, environments: [] }),
}));
vi.mock("/src/state/session.ts", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock("/src/state/threads.ts", async (original) => {
  const actual = await original<typeof import("~/state/threads")>();
  return {
    ...actual,
    environmentThreadStateAtom: state.detailStream,
    threadEnvironment: {
      ...actual.threadEnvironment,
      respondToApproval: {
        ...actual.threadEnvironment.respondToApproval,
        run: (_registry: unknown, target: unknown) => state.approve(target),
      },
      respondToUserInput: {
        ...actual.threadEnvironment.respondToUserInput,
        run: (_registry: unknown, target: unknown) => state.answer(target),
      },
      dismissUserInput: {
        ...actual.threadEnvironment.dismissUserInput,
        run: (_registry: unknown, target: unknown) => state.dismissOnHost(target),
      },
      startTurn: {
        ...actual.threadEnvironment.startTurn,
        run: (_registry: unknown, target: unknown) => state.reply(target),
      },
    },
  };
});
vi.mock("/src/hooks/useHandleNewThread.ts", () => ({ useNewThreadHandler: () => state.openDraft }));
vi.mock("/src/hooks/useThreadActions.ts", () => ({
  useThreadActions: () => ({ snoozeThread: state.snooze }),
}));
vi.mock("/src/components/ui/sidebar.tsx", async (original) => ({
  ...(await original<typeof import("~/components/ui/sidebar")>()),
  useSidebar: () => ({ setOpenMobile: vi.fn() }),
}));
vi.mock("/src/components/ProjectFavicon.tsx", () => ({ ProjectFavicon: () => null }));
vi.mock("/src/components/NoProjectsHero.tsx", () => ({ NoProjectsHero: () => null }));
vi.mock("/src/components/HostedEmptyState.tsx", () => ({ HostedEmptyState: () => null }));

// Browser tests in one file share storage.
beforeEach(() => window.localStorage.clear());

export function setup(
  threads: readonly EnvironmentThreadShell[],
  projects: readonly EnvironmentProject[],
) {
  const atoms = new Map<string, Atom.Writable<PendingThreadRequests | null>>();
  const subscribed = new Set<string>();
  const sources = new Map<string, Atom.Atom<PendingThreadRequests | null>>();
  const registry = AtomRegistry.make();
  const unavailable = Atom.make(AsyncResult.success(EMPTY_ENVIRONMENT_THREAD_STATE));
  state.detailStream.mockReset().mockReturnValue(unavailable);
  const detail = (ref: ScopedThreadRef) => {
    const key = threadKey(ref);
    let existing = atoms.get(key);
    if (!existing) {
      existing = Atom.make<PendingThreadRequests | null>(null).pipe(Atom.keepAlive);
      atoms.set(key, existing);
    }
    return existing;
  };
  state.threads = threads;
  state.useThreads.mockReset().mockImplementation(() => state.threads);
  state.projects = projects;
  const detailSubscription = vi
    .spyOn(environmentThreadDetails, "pendingRequestsAtom")
    .mockImplementation((ref) => {
      const key = threadKey(ref);
      const known = sources.get(key);
      if (known) return known;
      const data = detail(ref);
      const source = Atom.make((get) => {
        subscribed.add(key);
        return get(data);
      });
      sources.set(key, source);
      return source;
    });
  state.approve.mockReset().mockReturnValue(Effect.void);
  state.answer.mockReset().mockReturnValue(Effect.void);
  state.dismissOnHost.mockReset().mockReturnValue(Effect.void);
  state.reply.mockReset().mockReturnValue(Effect.void);
  state.snooze.mockReset().mockResolvedValue(AsyncResult.success(undefined));
  state.openDraft.mockReset().mockResolvedValue({ draftId: "draft", threadId: "new" });
  return { detail, subscribed, registry, detailSubscription, state };
}

/**
 * A host that keeps a receipt for each command, as T3 does. Each of `faults` is what goes wrong
 * with a command it has no receipt for: it refuses it, accepts it but can't say so, or never
 * handles it. The error reads the same every time.
 */
export function receiptHost(...faults: ("refused" | "accepted" | "unhandled")[]) {
  const receipts = new Map<CommandId, "refused" | "accepted">();
  const run = Effect.fn("receiptHost")(function* ({
    input: { commandId },
  }: {
    readonly input: { readonly commandId: CommandId };
  }) {
    const known = receipts.get(commandId);
    const fault = known === undefined ? faults.shift() : undefined;
    if (fault !== "unhandled") receipts.set(commandId, known ?? fault ?? "accepted");
    if (fault === undefined && known !== "refused") return;
    const cause = new Error("The cause differs.");
    if (known) cause.name = "OrchestratorCommandPreviouslyRejectedError";
    return yield* new OrchestrationV2DispatchCommandError({
      commandId,
      commandType: "any",
      message: "The command failed.",
      cause,
    });
  });
  return { run, receipts: () => [...receipts.values()] };
}
