// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalFetch:off globalTimers:off extendsNativeError:off -- A process supervisor and proxy for one run.
// The isolated app: the stock T3 server on a throwaway home, and one web origin that serves a
// built bundle, proxies the server, and answers the fixture feeds.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { isDevProxiedPath } from "@t3tools/shared/devProxy";

import {
  FEED_BUILD_ENV,
  FEED_MEDIA,
  FEEDS_FILE,
  FIXTURE_FEED_ORIGIN,
  isFeedsFile,
  spaceGroupsServer,
} from "./feeds.ts";
import { assertOutsideLiveInstall, IsolationWatch, REPO, STATE_DIR } from "./isolation.ts";

/** The installed app's release. Its server and desktop shell are stock, so ours must be too. */
export const STOCK_COMMIT = "55b977f806d2c55731f7b7b85b34e3b2659b7580";
export const OWNER_NAME = "Alex";
const MACHINE = { T3CODE_ENVIRONMENT_LABEL: "Scenario", T3CODE_ENVIRONMENT_MACHINE_KIND: "laptop" };
export const AGENT_LOG = NodePath.join(STATE_DIR, "agent-log.jsonl");
export const FAKE_AGENT = { instanceId: "glasshouseAgent", model: "scripted" };

/** A problem with the machinery, not with a claim: it is reported as ERROR. */
export class InfrastructureError extends Error {}

export function git(...args: ReadonlyArray<string>): string {
  const result = NodeChildProcess.spawnSync("git", [...args], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new InfrastructureError(`git ${args[0]} failed: ${result.stderr.trim().slice(-400)}`);
  }
  return result.stdout;
}

/** Files of the stock server, desktop shell and their packages that this checkout changed. */
export function changedStockFiles(): string[] {
  // Of the packages, the fork edits only the web client's.
  const owned = ["apps/server", "apps/desktop", "packages", ":!packages/client-runtime"];
  return [
    ...git("diff", "--name-only", STOCK_COMMIT, "--", ...owned).split("\n"),
    ...git("ls-files", "--others", "--exclude-standard", "--", ...owned).split("\n"),
  ].filter(Boolean);
}

/** A build's identity: every served file, except the run-time feed file added afterwards. */
export function bundleHash(dist: string): string {
  const hash = NodeCrypto.createHash("sha256");
  for (const file of NodeFS.readdirSync(dist, { recursive: true, encoding: "utf8" }).sort()) {
    const path = NodePath.join(dist, file);
    if (file === FEEDS_FILE || !NodeFS.statSync(path).isFile()) continue;
    hash.update(`${file.split(NodePath.sep).join("/")}\0`);
    hash.update(NodeFS.readFileSync(path));
  }
  return hash.digest("hex");
}

/** The env files a web build reads. None is committed. */
const ENV_FILES = ["", "apps/web/"].flatMap((folder) =>
  [".env", ".env.local", ".env.production", ".env.production.local"].map((name) =>
    NodePath.join(REPO, folder, name),
  ),
);
const readEnvFiles = () =>
  ENV_FILES.map((file) =>
    NodeFS.existsSync(file) ? NodeUtil.parseEnv(NodeFS.readFileSync(file, "utf8")) : {},
  );

/**
 * Whether the bundle under test knows where its private feeds are: it needs both a run-time feeds
 * file and the paths it was built with. Without `dist` it is the one built here.
 */
export function bundleHasFeeds(dist: string | undefined): boolean {
  const file = NodePath.join(dist ?? STATE_DIR, FEEDS_FILE);
  if (!NodeFS.existsSync(file) || !isFeedsFile(NodeFS.readFileSync(file, "utf8"))) return false;
  const names = Object.keys(FEED_BUILD_ENV);
  if (!dist) {
    const built = Object.assign({}, ...readEnvFiles()) as Record<string, string>;
    return names.every((name) => built[name]?.trim());
  }
  // Vite writes every variable it was given into the scripts, as NAME:`value`.
  const assets = NodePath.join(dist, "assets");
  const scripts = NodeFS.readdirSync(assets)
    .filter((name) => name.endsWith(".js"))
    .map((name) => NodeFS.readFileSync(NodePath.join(assets, name), "utf8"));
  return names.every((name) => {
    const value = new RegExp(`\\b${name}["']?:\\s*["'\`][^"'\`\\s]`);
    return scripts.some((script) => value.test(script));
  });
}

/** The two builds of the same source: one that finds the fixture feeds, and one as it would ship. */
export type BuildKind = "fixture" | "plain";

/** Builds the web app, unless its sources are unchanged since the last build. */
export function buildBundle(kind: BuildKind): string {
  const dist = NodePath.join(STATE_DIR, `dist-${kind}`);
  const stamp = `${dist}.stamp`;
  const variables = kind === "fixture" ? FEED_BUILD_ENV : {};
  const sources = ["apps/web", "packages", "pnpm-lock.yaml"];
  const state = NodeCrypto.createHash("sha256");
  state.update(git("ls-tree", "HEAD", ...sources));
  state.update(git("diff", "HEAD", "--", ...sources));
  for (const file of git("ls-files", "--others", "--exclude-standard", "--", ...sources).split(
    "\n",
  )) {
    if (file) state.update(file).update(NodeFS.readFileSync(NodePath.join(REPO, file)));
  }
  state.update(JSON.stringify([variables, OWNER_NAME, readEnvFiles()]));
  const key = state.digest("hex");
  if (NodeFS.existsSync(stamp) && NodeFS.readFileSync(stamp, "utf8") === key) return dist;
  NodeFS.rmSync(stamp, { force: true });
  console.log(`Building the web app (${kind})…`);
  const result = NodeChildProcess.spawnSync("vp", ["build", "--outDir", dist, "--emptyOutDir"], {
    cwd: NodePath.join(REPO, "apps/web"),
    encoding: "utf8",
    env: {
      ...process.env,
      ...variables,
      VITE_WORKSPACE_OWNER: OWNER_NAME,
      T3CODE_WEB_SOURCEMAP: "0",
    },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new InfrastructureError(
      `The web build failed: ${(result.stderr || result.stdout).slice(-800)}`,
    );
  }
  NodeFS.writeFileSync(stamp, key);
  return dist;
}

/** The folders to serve. A given bundle is tested as it is, with and without its feeds. */
export interface Bundles {
  readonly fixture: string;
  readonly plain: string;
}
/** The name a bundle greets. One that was built elsewhere may hold any name. */
export const greetedName = ({ fixture, plain }: Bundles) =>
  fixture === plain ? "\\S.*" : OWNER_NAME;

const TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".mjs": "text/javascript",
  ".svg": "image/svg+xml",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
};

export interface FeedRequest {
  readonly method: string;
  readonly url: URL;
  readonly body: string;
}

export type FeedName = "decisions" | "feedback" | "friday" | "groups" | "space" | "pulse";

/** Which feed a path asks for. The fixture host answers any path that names one. */
export function feedName(pathname: string): FeedName | undefined {
  if (pathname === "/v1/friday") return "friday";
  if (pathname === "/v1/space-groups") return "groups";
  if (/feedback/.test(pathname)) return "feedback";
  if (/decision/.test(pathname)) return "decisions";
  if (/pulse/.test(pathname)) return "pulse";
  if (/space|files|meetings/.test(pathname)) return "space";
  return undefined;
}

/**
 * Fixture feeds, changed by each check. A feed that is not set answers 503, as a dead one does.
 * Friday's chat answers 404 then, and the Space groups are always there, with none at first.
 */
export class FixtureFeeds {
  #answers = new Map<FeedName, (request: FeedRequest) => unknown>();
  #groups = spaceGroupsServer();
  readonly requests: FeedRequest[] = [];

  set(name: Exclude<FeedName, "groups">, answer: (request: FeedRequest) => unknown) {
    this.#answers.set(name, answer);
  }

  reset() {
    this.#answers.clear();
    this.#groups = spaceGroupsServer();
    this.requests.length = 0;
  }

  answer(request: FeedRequest): { status: number; type: string; body: string | Buffer } {
    const media = FEED_MEDIA[request.url.pathname];
    if (media) return { status: 200, ...media };
    if (
      request.method === "POST" &&
      request.url.pathname === "/glasshouse-feeds/decisions/reserve"
    ) {
      const { requestId } = JSON.parse(request.body);
      return {
        status: 200,
        type: "application/json",
        body: JSON.stringify({ version: 1, requestId }),
      };
    }
    const name = feedName(request.url.pathname);
    if (!name) return { status: 404, type: "text/plain", body: "No such feed" };
    this.requests.push(request);
    if (name === "groups") {
      const { status, value } = this.#groups(request);
      return { status, type: "application/json", body: JSON.stringify(value) };
    }
    const answer = this.#answers.get(name);
    if (!answer && name === "friday")
      return { status: 404, type: "text/plain", body: "Not set up" };
    if (!answer) return { status: 503, type: "text/plain", body: "Offline" };
    return { status: 200, type: "application/json", body: JSON.stringify(answer(request) ?? {}) };
  }
}

const readBody = async (request: NodeHttp.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
};

/** One origin for the page: the bundle's files, the server's routes, and the fixture feeds. */
export function serveWeb(input: {
  served: { kind: BuildKind };
  bundles: Bundles;
  port: number;
  serverPort: number;
  feeds: FixtureFeeds;
}) {
  const { bundles, feeds, served, serverPort } = input;
  const server = NodeHttp.createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://127.0.0.1:${input.port}`);
    if (isDevProxiedPath(url.pathname)) {
      const upstream = NodeHttp.request(
        {
          host: "127.0.0.1",
          port: serverPort,
          method: request.method,
          path: request.url,
          headers: request.headers,
        },
        (answer) => {
          response.writeHead(answer.statusCode ?? 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.on("error", () => response.writeHead(502).end());
      request.pipe(upstream);
      return;
    }
    if (url.pathname.startsWith("/glasshouse-feeds/")) {
      if (served.kind === "plain") return response.writeHead(404).end();
      void readBody(request).then((body) => {
        const answer = feeds.answer({ method: request.method ?? "GET", url, body });
        response.writeHead(answer.status, { "content-type": answer.type }).end(answer.body);
      });
      return;
    }
    const dist = bundles[served.kind];
    const asked = NodePath.join(dist, NodePath.normalize(decodeURIComponent(url.pathname)));
    // However it is spelled: the bundle's own file would name the private feeds.
    if (NodePath.basename(asked).toLowerCase() === FEEDS_FILE) {
      if (served.kind === "plain") return response.writeHead(404).end();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version: 1, origin: FIXTURE_FEED_ORIGIN }));
      return;
    }
    const found =
      asked.startsWith(dist) && NodeFS.existsSync(asked) && NodeFS.statSync(asked).isFile();
    const file = found ? asked : NodePath.join(dist, "index.html");
    if (!found && url.pathname.startsWith("/assets/")) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      "content-type": TYPES[NodePath.extname(file)] ?? "application/octet-stream",
      "cache-control": url.pathname.startsWith("/assets/") ? "max-age=31536000" : "no-store",
    });
    NodeFS.createReadStream(file).pipe(response);
  });
  server.on("upgrade", (request, socket, head) => {
    const upstream = NodeNet.connect(serverPort, "127.0.0.1", () => {
      const headers = Object.entries(request.headers).flatMap(([name, value]) =>
        [value ?? []].flat().map((entry) => `${name}: ${entry}`),
      );
      upstream.write(
        `${request.method} ${request.url} HTTP/1.1\r\n${headers.join("\r\n")}\r\n\r\n`,
      );
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    for (const end of [upstream, socket]) {
      end.on("error", () => {
        upstream.destroy();
        socket.destroy();
      });
    }
  });
  return new Promise<NodeHttp.Server>((resolve, reject) => {
    server.once("error", reject);
    server.listen(input.port, "127.0.0.1", () => resolve(server));
  });
}

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = NodeNet.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as NodeNet.AddressInfo;
      probe.close(() => resolve(port));
    });
  });

export interface Stack {
  readonly origin: string;
  readonly serverOrigin: string;
  readonly home: string;
  /** This run's own servers, the only ones the page may reach. */
  readonly hosts: Set<string>;
  /** What to stop when the run ends. */
  readonly started: AsyncDisposableStack;
  /** Which bundle the page gets: one that finds the fixture feeds, or one that knows none. */
  readonly served: { kind: BuildKind };
  readonly bundles: Bundles;
  readonly feeds: FixtureFeeds;
  readonly watch: IsolationWatch;
  /** The cookies of a signed-in browser. */
  readonly signIn: () => Promise<ReadonlyArray<{ name: string; value: string; url: string }>>;
  /** Throws when the app is not answering, so a dead app is never mistaken for a failed claim. */
  readonly assertAlive: () => Promise<void>;
}

/** Starts a T3 server on the prepared `home`. `stop` ends it and every process it started. */
export function spawnServer(input: {
  readonly name: string;
  readonly home: string;
  readonly port: number;
  /** The web app that may talk to it. */
  readonly origin: string;
  readonly stdio: NodeChildProcess.StdioOptions;
  readonly env?: NodeJS.ProcessEnv;
  readonly watch: IsolationWatch;
}) {
  const { home, name, origin, port, watch } = input;
  const server = NodeChildProcess.spawn(
    process.execPath,
    [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      home,
      "--dev-url",
      origin,
    ],
    {
      cwd: REPO,
      detached: true,
      stdio: input.stdio,
      env: {
        ...process.env,
        ...MACHINE,
        PATH: `${NodePath.join(home, "bin")}${NodePath.delimiter}${process.env.PATH}`,
        T3CODE_HOME: home,
        T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
        ...input.env,
      },
    },
  );
  let exited: string | undefined;
  let stopping = false;
  const ended = new Promise<void>((resolve) => {
    server.once("error", resolve);
    server.once("exit", (code, signal) => {
      exited = `${name} ended (${signal ?? code}).`;
      if (!stopping) watch.exited(name, signal);
      resolve();
    });
  });
  const signal = (kind: NodeJS.Signals) => {
    try {
      if (server.pid !== undefined) process.kill(-server.pid, kind);
    } catch {
      // The group already ended.
    }
  };
  return {
    server,
    exited: () => exited,
    /** Also when the server has ended by itself, since its children may live on. */
    async stop() {
      stopping = true;
      signal("SIGTERM");
      const force = setTimeout(() => signal("SIGKILL"), 5_000);
      await ended;
      clearTimeout(force);
      signal("SIGKILL");
    },
  };
}

export async function startStack(bundles: Bundles, started: AsyncDisposableStack): Promise<Stack> {
  const home = NodePath.join(STATE_DIR, "t3-home");
  assertOutsideLiveInstall(home);
  const scenarios = await import("../scenarios/start-app.ts");
  const { runPromise } = await import("../scenarios/t3.ts");
  await runPromise(scenarios.prepareHome(home));
  NodeFS.writeFileSync(AGENT_LOG, "");
  const settingsFile = NodePath.join(home, "userdata/settings.json");
  const settings = JSON.parse(NodeFS.readFileSync(settingsFile, "utf8"));
  settings.defaultModelSelection = FAKE_AGENT;
  settings.defaultRuntimeMode = "approval-required";
  settings.providerInstances[FAKE_AGENT.instanceId] = {
    driver: "acpRegistry",
    displayName: "Scripted agent",
    config: {
      source: "local",
      commandPath: process.execPath,
      commandArgs: [NodePath.join(import.meta.dirname, "fake-agent.ts"), AGENT_LOG],
    },
  };
  NodeFS.writeFileSync(settingsFile, JSON.stringify(settings));

  const [serverPort, webPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${webPort}`;
  const devLogin = NodeCrypto.randomBytes(32).toString("hex");
  const watch = new IsolationWatch();
  const log = NodeFS.openSync(NodePath.join(STATE_DIR, "server.log"), "w");
  started.defer(() => NodeFS.closeSync(log));
  const { exited, stop } = spawnServer({
    name: "The app's server",
    home,
    port: serverPort,
    origin,
    stdio: ["ignore", log, log],
    env: {
      T3CODE_DEV_ALLOWED_ORIGINS: origin,
      T3CODE_DEV_AUTH_TOKEN: devLogin,
    },
    watch,
  });
  started.defer(stop);
  const feeds = new FixtureFeeds();
  const served: { kind: BuildKind } = { kind: "fixture" };
  const web = await serveWeb({ served, bundles, port: webPort, serverPort, feeds });
  started.defer(() => {
    web.closeAllConnections();
    web.close();
  });
  watch.start();
  started.defer(() => watch.stop());

  const assertAlive = async () => {
    const end = exited();
    if (end) throw new InfrastructureError(end);
    const response = await fetch(`${origin}/.well-known/t3/environment`, {
      signal: AbortSignal.timeout(5_000),
    }).catch((cause: unknown) => {
      throw new InfrastructureError("The app's server does not answer.", { cause });
    });
    if (!response.ok) throw new InfrastructureError(`The app's server answers ${response.status}.`);
  };
  const deadline = AbortSignal.timeout(90_000);
  for (;;) {
    const end = exited();
    if (end) throw new InfrastructureError(end);
    const up = await assertAlive().then(
      () => true,
      () => false,
    );
    if (up) break;
    if (deadline.aborted) throw new InfrastructureError("The app's server did not start in 90 s.");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  const signIn = async () => {
    const response = await fetch(`${origin}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ credential: devLogin }),
    });
    if (!response.ok) throw new InfrastructureError(`Sign-in answered ${response.status}.`);
    return response.headers.getSetCookie().flatMap((cookie) => {
      const [pair = ""] = cookie.split(";", 1);
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      return value ? [{ name, value, url: origin }] : [];
    });
  };
  return {
    origin,
    serverOrigin: `http://127.0.0.1:${serverPort}`,
    home,
    hosts: new Set([serverPort, webPort].map((port) => `127.0.0.1:${port}`)),
    started,
    served,
    bundles,
    feeds,
    watch,
    signIn,
    assertAlive,
  };
}
