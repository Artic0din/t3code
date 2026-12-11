/* oxlint-disable t3code/no-global-process-runtime -- Runs before any Effect runtime exists. */
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalDate:off globalTimers:off extendsNativeError:off -- The isolation guard runs before any Effect runtime.
// Keeps every process the scorer starts out of the live T3 install (`~/.t3`).
// The command runs itself again under a throwaway HOME, with no T3 variables, inside a kernel
// sandbox (macOS) that kills any process that opens or changes a file in the live install.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const REPO = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "../..",
);
/** Everything a run writes. `.t3` in a checkout is gitignored and is not the live install. */
export const STATE_DIR = NodePath.join(REPO, ".t3/glasshouse");
const FAKE_USER_HOME = NodePath.join(STATE_DIR, "user-home");
const CANARY = NodePath.join(STATE_DIR, "sandbox-canary");
const MARKER = "GLASSHOUSE_ISOLATED";

/** The account's real home folder: HOME is replaced inside a run, so it cannot be asked. */
const accountHome = () => NodeOS.userInfo().homedir;

function realPath(path: string): string {
  let existing = NodePath.resolve(path);
  const missing: string[] = [];
  while (!NodeFS.existsSync(existing)) {
    missing.unshift(NodePath.basename(existing));
    existing = NodePath.dirname(existing);
  }
  return NodePath.join(NodeFS.realpathSync(existing), ...missing);
}

export class NotIsolated extends Error {}

/** Throws when `home` is the live install, is inside it, or holds it. */
export function assertOutsideLiveInstall(
  home: string,
  liveInstall = NodePath.join(accountHome(), ".t3"),
): void {
  const target = realPath(home).toLowerCase();
  const live = realPath(liveInstall).toLowerCase();
  const within = (inner: string, outer: string) =>
    inner === outer || inner.startsWith(outer + NodePath.sep);
  if (within(target, live) || within(live, target)) {
    throw new NotIsolated(
      `Refusing to start: ${home} overlaps the live T3 install ${liveInstall}.`,
    );
  }
}

const sandboxProfile = () => {
  const denied = [NodePath.join(accountHome(), ".t3"), CANARY]
    .map((path) => `(subpath ${JSON.stringify(realPath(path))})`)
    .join(" ");
  return `(version 1)(allow default)(deny file-read-data file-write* ${denied} (with send-signal SIGKILL))`;
};

/** Variables a run inherits. No T3, VITE or agent variable is one of them. */
const INHERITED = ["LANG", "LC_ALL", "LOGNAME", "SHELL", "TERM", "TMPDIR", "USER", "NO_COLOR"];

function isolatedEnvironment(): NodeJS.ProcessEnv {
  const browsers =
    process.env.PLAYWRIGHT_BROWSERS_PATH ??
    NodePath.join(
      accountHome(),
      process.platform === "darwin" ? "Library/Caches/ms-playwright" : ".cache/ms-playwright",
    );
  return {
    ...Object.fromEntries(
      INHERITED.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
    ),
    PATH: [
      NodePath.dirname(process.execPath),
      NodePath.join(REPO, "node_modules/.bin"),
      process.env.PATH ?? "",
    ].join(NodePath.delimiter),
    HOME: FAKE_USER_HOME,
    PLAYWRIGHT_BROWSERS_PATH: browsers,
    [MARKER]: "1",
  };
}

/** They stop a run, which then stops its app. Ctrl-C arrives twice: from the terminal and forwarded. */
export const STOP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** Runs the calling script again in isolation and exits with its code. Returns inside that run. */
export function runIsolated(): void {
  if (process.env[MARKER] === "1") {
    proveIsolated();
    return;
  }
  assertOutsideLiveInstall(STATE_DIR);
  NodeFS.mkdirSync(FAKE_USER_HOME, { recursive: true });
  NodeFS.mkdirSync(CANARY, { recursive: true });
  const script = [process.execPath, ...process.execArgv, ...process.argv.slice(1)];
  const [command = "", ...args] =
    process.platform === "darwin"
      ? ["/usr/bin/sandbox-exec", "-p", sandboxProfile(), ...script]
      : script;
  const child = NodeChildProcess.spawn(command, args, {
    env: isolatedEnvironment(),
    stdio: "inherit",
  });
  for (const signal of STOP_SIGNALS) {
    process.on(signal, () => child.kill(signal));
  }
  child.on("exit", (code, signal) => {
    if (signal === "SIGKILL") {
      console.error(
        "NOT ISOLATED: the run was killed, which is what opening the live install does.",
      );
    }
    process.exit(code ?? 1);
  });
}

export const isIsolatedRun = () => process.env[MARKER] === "1";

/** Shows that the guard is on: a process that writes the canary must not survive. */
function proveIsolated(): void {
  assertOutsideLiveInstall(STATE_DIR);
  assertOutsideLiveInstall(NodeOS.homedir());
  for (const name of Object.keys(process.env)) {
    if (/^(T3|T3CODE|VITE)_/.test(name)) {
      throw new NotIsolated(`Refusing to start: ${name} is set inside the isolated run.`);
    }
  }
  if (process.platform !== "darwin") return;
  const probe = NodeChildProcess.spawnSync("/usr/bin/touch", [NodePath.join(CANARY, "probe")]);
  if (probe.signal !== "SIGKILL") {
    throw new NotIsolated("Refusing to start: the sandbox that guards the live install is off.");
  }
}

/**
 * Fails the run when a process it started is killed by the guard or, on Linux, holds a file of
 * the live install. Only this run's own processes count: the live app writes there all the time.
 */
export class IsolationWatch {
  readonly breaches = new Set<string>();
  #timer: NodeJS.Timeout | undefined;

  start() {
    if (process.platform !== "linux") return;
    this.#timer = setInterval(() => this.#scan(), 500);
    this.#timer.unref();
  }

  stop() {
    clearInterval(this.#timer);
  }

  /** Called with every child exit the scorer did not ask for. */
  exited(name: string, signal: NodeJS.Signals | null) {
    if (signal === "SIGKILL")
      this.breaches.add(`${name} was killed while opening the live install`);
  }

  #scan() {
    const live = realPath(NodePath.join(accountHome(), ".t3")) + NodePath.sep;
    for (const pid of descendants(process.pid)) {
      let files: string[];
      try {
        files = NodeFS.readdirSync(`/proc/${pid}/fd`);
      } catch {
        continue;
      }
      for (const file of files) {
        try {
          const target = NodeFS.readlinkSync(`/proc/${pid}/fd/${file}`);
          if (target.startsWith(live)) this.breaches.add(`process ${pid} opened ${target}`);
        } catch {
          // The file was closed between the listing and the read.
        }
      }
    }
  }
}

function descendants(root: number): number[] {
  const parents = new Map<number, number>();
  for (const entry of NodeFS.readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = NodeFS.readFileSync(`/proc/${entry}/stat`, "utf8");
      parents.set(Number(entry), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]));
    } catch {
      // The process ended.
    }
  }
  const found = [root];
  for (const pid of found) {
    for (const [child, parent] of parents) if (parent === pid) found.push(child);
  }
  return found;
}
