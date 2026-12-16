// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/extends-native-error -- Time limits of a browser-driving script.
// Named checks and the tools they run with. A check that throws `Red`, or waits in vain for
// something a person should see, is red; any other failure is an ERROR.
import * as NodeTimersPromises from "node:timers/promises";
import {
  errors,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
  type WebSocketRoute,
} from "playwright-core";

import type { Backend, Project, Thread, ThreadState } from "./backend.ts";
import { openContext } from "./browser.ts";
import { PROMPTS } from "./fake-agent.ts";
import type { World } from "./seed.ts";
import { evidenceProblem, type LiveProof, type Outcome } from "./scoring.ts";
import * as find from "./selectors.ts";
import { InfrastructureError, type FixtureFeeds, type Stack } from "./stack.ts";

/** The claim does not hold. */
export class Red extends Error {}

export function assert(holds: unknown, otherwise: string): asserts holds {
  if (!holds) throw new Red(otherwise);
}

/** What a check needs besides the app. */
export interface Records {
  readonly id: string;
  readonly proofs: ReadonlyArray<LiveProof>;
  /** Whether the bundle to install knows where its private feeds are. */
  readonly feedsConfigured: boolean;
}

interface AppOptions {
  /** The claim also needs a feed in the bundle to install: without one it is red. */
  readonly feed?: boolean;
  readonly colorScheme?: "light" | "dark";
}

export type Check =
  | { readonly kind: "source" | "record"; readonly run: (records: Records) => unknown }
  | {
      readonly kind: "app";
      readonly options: AppOptions;
      readonly run: (t: Tools) => Promise<void>;
    };

const registry = new Map<string, Check>();
export const registeredChecks: ReadonlyMap<string, Check> = registry;

function register(name: string, check: Check) {
  if (registry.has(name)) throw new Error(`Two checks are called ${name}.`);
  registry.set(name, check);
}

/** A fact about the source or its Git history. */
export const sourceCheck = (name: string, run: () => unknown) =>
  register(name, { kind: "source", run });

/** Something a person sees or does in the running app. */
export const appCheck = (
  name: string,
  run: (t: Tools) => Promise<void>,
  options: AppOptions = {},
) => register(name, { kind: "app", options, run });

/** A fixture-fed screen, which a person only gets when the installed bundle has that feed. */
export const feedCheck = (name: string, run: (t: Tools) => Promise<void>) =>
  appCheck(name, run, { feed: true });

/** Something proven outside this repository, by a record in live-proof.json. */
export const recordCheck = (name: string, alsoNeeds?: (records: Records) => void) =>
  register(name, {
    kind: "record",
    run: (records) => {
      alsoNeeds?.(records);
      const proof = records.proofs.find((entry) => entry.id === records.id);
      assert(proof, "no evidence record in live-proof.json");
      const problem = evidenceProblem(proof);
      assert(!problem, problem ?? "");
    },
  });

/** Longest wait for something the app should already be doing. */
export const PATIENCE = 4_000;
const CHECK_LIMIT = 90_000;

type Frame = Record<string, unknown>;

/** What a check does to the app's traffic. Both see one RPC frame and may return a changed one. */
export interface Wire {
  /**
   * A frame from the server, with the request it answers. `null` drops it, and `later` still
   * gives it to the page.
   */
  readonly down?:
    | ((frame: Frame, request: Frame | undefined, later: () => void) => Frame | null | undefined)
    | undefined;
  /** A frame from the page. `null` drops it. */
  readonly up?: (frame: Frame) => Frame | null | undefined;
}

let serial = 0;

export class Tools {
  readonly page: Page;
  readonly context: BrowserContext;
  readonly stack: Stack;
  readonly backend: Backend;
  readonly world: World;
  readonly feeds: FixtureFeeds;
  #made: Thread[] = [];
  #others: BrowserContext[] = [];
  #sockets: WebSocketRoute[] = [];
  #cutUntil = 0;

  constructor(input: { page: Page; stack: Stack; backend: Backend; world: World }) {
    this.page = input.page;
    this.context = input.page.context();
    this.stack = input.stack;
    this.backend = input.backend;
    this.world = input.world;
    this.feeds = input.stack.feeds;
  }

  /** Opens a screen and waits until the dashboard's sidebar and the server's threads are there. */
  async open(path = "/") {
    await this.page.goto(this.stack.origin + path);
    await find.sidebar(this.page).waitFor({ timeout: 20_000 });
    await find.spaceRow(this.page, "Atlas").waitFor({ timeout: 20_000 });
  }

  /** A second browser, as on another machine: it shares nothing with this one but the servers. */
  async elsewhere() {
    const page = await newPage(this.context.browser()!, this.stack);
    this.#others.push(page.context());
    return new Tools({ ...this, page });
  }

  readonly spacePath = (project: Project) =>
    `/spaces/${project.environmentId}/${project.projectId}`;
  readonly threadPath = (thread: Thread) => `/${thread.environmentId}/${thread.threadId}`;

  /** Waits until a person can see `locator`. */
  async see(locator: Locator, what: string, timeout = PATIENCE) {
    await this.#unless(locator.first().waitFor({ timeout }), `not shown: ${what}`);
  }

  /** Waits until `locator` is not on the screen. */
  async gone(locator: Locator, what: string, timeout = PATIENCE) {
    await this.eventually(
      async () => !(await locator.first().isVisible()),
      `still shown: ${what}`,
      timeout,
    );
  }

  async click(locator: Locator, what: string) {
    await this.#unless(locator.first().click({ timeout: PATIENCE }), `cannot click: ${what}`);
  }

  /** Waits until `holds` answers true. */
  async eventually(holds: () => unknown, otherwise: string, timeout = PATIENCE) {
    const deadline = performance.now() + timeout;
    while (!(await holds())) {
      assert(performance.now() < deadline, otherwise);
      await NodeTimersPromises.setTimeout(100);
    }
  }

  async #unless(waiting: Promise<unknown>, otherwise: string) {
    try {
      await waiting;
    } catch (error) {
      if (error instanceof errors.TimeoutError) throw new Red(otherwise, { cause: error });
      throw error;
    }
  }

  pause = (ms: number) => NodeTimersPromises.setTimeout(ms);

  /** Watches or changes what the page and the server say. Call it before `open`. */
  async wire({ down, up }: Wire) {
    const requests = new Map<unknown, Frame>();
    const change = (text: string, by: (frame: Frame) => Frame | null | undefined) => {
      const parsed: unknown = JSON.parse(text);
      const frames = (Array.isArray(parsed) ? parsed : [parsed]) as Frame[];
      const kept = frames.flatMap((frame) => {
        const next = by(frame);
        return next === null ? [] : [next ?? frame];
      });
      return kept.length === 0 ? null : JSON.stringify(Array.isArray(parsed) ? kept : kept[0]);
    };
    const isOwn = ({ host }: URL) => this.stack.hosts.has(host);
    await this.page.routeWebSocket(isOwn, (socket) => {
      if (performance.now() < this.#cutUntil) return socket.close({ code: 1001 });
      const server = socket.connectToServer();
      this.#sockets.push(socket);
      const relay = (
        message: string | Buffer,
        by: (frame: Frame) => Frame | null | undefined,
        send: (text: string | Buffer) => void,
      ) => {
        if (typeof message !== "string") return send(message);
        const changed = change(message, by);
        if (changed !== null) send(changed);
      };
      socket.onMessage((message) =>
        relay(
          message,
          (frame) => {
            if (frame._tag === "Request") requests.set(frame.id, frame);
            return up?.(frame);
          },
          (text) => server.send(text),
        ),
      );
      server.onMessage((message) =>
        relay(
          message,
          (frame) =>
            down?.(frame, requests.get(frame.requestId), () => socket.send(JSON.stringify(frame))),
          (text) => socket.send(text),
        ),
      );
    });
  }

  /** Cuts the page off from the server for `ms`. It reconnects by itself. Needs `wire`. */
  async loseConnection(ms: number) {
    this.#cutUntil = performance.now() + ms;
    for (const socket of this.#sockets.splice(0)) await socket.close({ code: 1001 });
  }

  /** Gives the page the bundle that knows no feed. Call it before `open`. */
  withoutFeeds() {
    this.stack.served.kind = "plain";
  }

  /** A chat of this check's own, deleted when the check ends. The agent gets `prompt`. */
  async thread(project: Project, title: string, prompt: string, until: ThreadState = "idle") {
    const name = `${title} ${++serial}`;
    return this.backend.thread(project, name, `${prompt} [${name}]`, until, this.adopt);
  }

  /** A chat that asks for approval and then keeps working on the answer. */
  readonly asks = (
    project: Project,
    title: string,
    kind: "command" | "file" | "question" = "command",
  ) => this.thread(project, title, `${PROMPTS[kind]}, then ${PROMPTS.work}`, "asking");

  /** What the scripted agent was told in `thread`. */
  readonly answers = (thread: Thread) =>
    this.backend
      .agentLog()
      .filter((entry) => entry.type === "answer" && entry.prompt.includes(`[${thread.title}]`))
      .map((entry) => entry.value);

  /** Has `thread` deleted when the check ends. */
  readonly adopt = (thread: Thread) => void this.#made.push(thread);

  async cleanUp() {
    for (const context of this.#others.splice(0)) await context.close();
    for (const { threadId } of this.#made.splice(0)) {
      await this.backend.dispatch({ type: "thread.delete", threadId }).catch(() => undefined);
    }
  }
}

const reason = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n", 1)[0] ?? "";

async function newPage(browser: Browser, stack: Stack, colorScheme: "light" | "dark" = "light") {
  const context = await openContext(browser, stack, {
    viewport: { width: 1440, height: 900 },
    colorScheme,
    timezoneId: "Australia/Melbourne",
    locale: "en-US",
  });
  context.setDefaultTimeout(PATIENCE);
  return context.newPage();
}

async function attempt(
  check: Extract<Check, { kind: "app" }>,
  app: { browser: Browser; stack: Stack; backend: Backend; world: World },
): Promise<Outcome> {
  const { browser, stack } = app;
  stack.feeds.reset();
  stack.served.kind = "fixture";
  const page = await newPage(browser, stack, check.options.colorScheme);
  const t = new Tools({ ...app, page });
  let crashed = false;
  t.page.on("crash", () => (crashed = true));
  const limit = new AbortController();
  try {
    await Promise.race([
      check.run(t),
      NodeTimersPromises.setTimeout(CHECK_LIMIT, undefined, { signal: limit.signal }).then(() => {
        throw new InfrastructureError(`the check took longer than ${CHECK_LIMIT / 1000} s`);
      }),
    ]);
    return { verdict: "green", why: "" };
  } catch (error) {
    if (process.env.GLASSHOUSE_SHOTS) {
      await t.page.screenshot({ path: `${process.env.GLASSHOUSE_SHOTS}/${Date.now()}.png` });
    }
    const isRed = error instanceof Red || error instanceof errors.TimeoutError;
    if (!isRed || crashed) return { verdict: "error", why: reason(error) };
    try {
      await stack.assertAlive();
    } catch (dead) {
      return { verdict: "error", why: reason(dead) };
    }
    return { verdict: "red", why: reason(error) };
  } finally {
    limit.abort();
    await t.context.close();
    await t.cleanUp();
  }
}

/** Runs one claim's check. `mustBeGreen` gives a red one a second chance to be called flaky. */
export async function runCheck(
  check: Check,
  records: Records,
  app: () => Promise<{ browser: Browser; stack: Stack; backend: Backend; world: World }>,
  mustBeGreen: boolean,
): Promise<Outcome> {
  try {
    if (check.kind !== "app") {
      await check.run(records);
      return { verdict: "green", why: "" };
    }
    const running = await app();
    let outcome = await attempt(check, running);
    if (outcome.verdict === "red" && mustBeGreen) {
      const second = await attempt(check, running);
      if (second.verdict === "green") outcome = { verdict: "error", why: `flaky: ${outcome.why}` };
    }
    if (!check.options.feed || outcome.verdict === "error") return outcome;
    const fixture = outcome.verdict;
    if (fixture === "green" && !records.feedsConfigured) {
      return { verdict: "red", why: "the bundle to install has no feed", fixture };
    }
    return { ...outcome, fixture };
  } catch (error) {
    return { verdict: error instanceof Red ? "red" : "error", why: reason(error) };
  }
}
