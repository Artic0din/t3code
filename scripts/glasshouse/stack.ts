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
  const owned = ["apps/server", "apps/desktop", "packages/contracts", "packages/shared"];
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
 * Whether the bundle to install knows where its private feeds are: from a run-time feeds file, or
 * from the variables it was built with.
 */
export function bundleHasFeeds(dist: string | undefined): boolean {
  const built = Object.assign({}, ...readEnvFiles()) as Record<string, string>;
  if (!dist && Object.keys(FEED_BUILD_ENV).every((name) => built[name]?.trim())) return true;
  const files = [
    NodePath.join(STATE_DIR, FEEDS_FILE),
    ...(dist ? [NodePath.join(dist, FEEDS_FILE)] : []),
  ];
  return files.some(
    (file) => NodeFS.existsSync(file) && isFeedsFile(NodeFS.readFileSync(file, "utf8")),
  );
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

/** For a browser: Playwright would exit on a signal, and leave the app's server behind. */
export const LEAVE_SIGNALS = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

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

export type FeedName = "decisions" | "feedback" | "space" | "pulse";

/** Which feed a path asks for. The fixture host answers any path that names one. */
export function feedName(pathname: string): FeedName | undefined {
  if (/feedback/.test(pathname)) return "feedback";
  if (/decision/.test(pathname)) return "decisions";
  if (/pulse/.test(pathname)) return "pulse";
  if (/space|files|meetings/.test(pathname)) return "space";
  return undefined;
}

/** Fixture feeds, changed by each check. A feed that is not set answers 503, as a dead one does. */
export class FixtureFeeds {
  #answers = new Map<FeedName, (request: FeedRequest) => unknown>();
  readonly requests: FeedRequest[] = [];

  set(name: FeedName, answer: (request: FeedRequest) => unknown) {
    this.#answers.set(name, answer);
  }

  reset() {
    this.#answers.clear();
    this.requests.length = 0;
  }

  answer(request: FeedRequest): { status: number; type: string; body: string | Buffer } {
    const media = FEED_MEDIA[request.url.pathname];
    if (media) return { status: 200, ...media };
    const name = feedName(request.url.pathname);
    if (!name) return { status: 404, type: "text/plain", body: "No such feed" };
    this.requests.push(request);
    const answer = this.#answers.get(name);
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
function serveWeb(input: {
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
      void readBody(request).then((body) => {
        const answer = feeds.answer({ method: request.method ?? "GET", url, body });
        response.writeHead(answer.status, { "content-type": answer.type }).end(answer.body);
      });
      return;
    }
    const dist = bundles[served.kind];
    if (url.pathname === `/${FEEDS_FILE}`) {
      if (served.kind === "plain") return response.writeHead(404).end();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ version: 1, origin: FIXTURE_FEED_ORIGIN }));
      return;
    }
    const asked = NodePath.join(dist, NodePath.normalize(decodeURIComponent(url.pathname)));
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

const freePort = () =>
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
  /** Which bundle the page gets: one that finds the fixture feeds, or one that knows none. */
  readonly served: { kind: BuildKind };
  readonly bundles: Bundles;
  readonly feeds: FixtureFeeds;
  readonly watch: IsolationWatch;
  /** The cookies of a signed-in browser. */
  readonly signIn: () => Promise<ReadonlyArray<{ name: string; value: string; url: string }>>;
  /** Throws when the app is not answering, so a dead app is never mistaken for a failed claim. */
  readonly assertAlive: () => Promise<void>;
  readonly stop: () => Promise<void>;
}

export async function startStack(bundles: Bundles): Promise<Stack> {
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
  const server = NodeChildProcess.spawn(
    process.execPath,
    [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(serverPort),
      "--base-dir",
      home,
      "--dev-url",
      origin,
    ],
    {
      cwd: REPO,
      detached: true,
      stdio: ["ignore", log, log],
      env: {
        ...process.env,
        ...MACHINE,
        PATH: `${NodePath.join(home, "bin")}${NodePath.delimiter}${process.env.PATH}`,
        T3CODE_HOME: home,
        T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
        T3CODE_DEV_ALLOWED_ORIGINS: origin,
        T3CODE_DEV_AUTH_TOKEN: devLogin,
      },
    },
  );
  let exited: string | undefined;
  let stopping = false;
  server.on("exit", (code, signal) => {
    exited = `The app's server ended (${signal ?? code}).`;
    if (!stopping) watch.exited("The app's server", signal);
  });
  const feeds = new FixtureFeeds();
  const served: { kind: BuildKind } = { kind: "fixture" };
  const web = await serveWeb({ served, bundles, port: webPort, serverPort, feeds });
  watch.start();

  const stop = async () => {
    stopping = true;
    watch.stop();
    web.closeAllConnections();
    web.close();
    if (exited === undefined && server.pid !== undefined) {
      const ended = new Promise((resolve) => server.once("exit", resolve));
      const signal = (name: NodeJS.Signals) => {
        try {
          process.kill(-server.pid!, name);
        } catch {
          // The group already ended.
        }
      };
      signal("SIGTERM");
      const force = setTimeout(() => signal("SIGKILL"), 5_000);
      await ended;
      clearTimeout(force);
      signal("SIGKILL");
    }
    NodeFS.closeSync(log);
  };
  const assertAlive = async () => {
    if (exited) throw new InfrastructureError(exited);
    const response = await fetch(`${origin}/.well-known/t3/environment`, {
      signal: AbortSignal.timeout(5_000),
    }).catch((cause: unknown) => {
      throw new InfrastructureError("The app's server does not answer.", { cause });
    });
    if (!response.ok) throw new InfrastructureError(`The app's server answers ${response.status}.`);
  };
  try {
    const deadline = AbortSignal.timeout(90_000);
    for (;;) {
      if (exited) throw new InfrastructureError(exited);
      const up = await assertAlive().then(
        () => true,
        () => false,
      );
      if (up) break;
      if (deadline.aborted)
        throw new InfrastructureError("The app's server did not start in 90 s.");
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  } catch (error) {
    await stop();
    throw error;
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
    served,
    bundles,
    feeds,
    watch,
    signIn,
    assertAlive,
    stop,
  };
}
