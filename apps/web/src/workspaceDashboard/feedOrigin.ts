import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeSettings = Schema.decodeUnknownOption(
  Schema.Struct({ version: Schema.Literal(1), origin: Schema.String }),
);

/** The address in `/workspace-feeds.json`, the app's `own` without that file, or null if unknown. */
export async function readFeedOrigin(own: string, request = fetch): Promise<string | null> {
  try {
    const response = await request("/workspace-feeds.json", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    const missing =
      response.status === 404 || response.headers.get("content-type")?.startsWith("text/html");
    if (missing) return own;
    if (!response.ok) return null;
    const settings: unknown = await response.json();
    const origin = Option.getOrNull(decodeSettings(settings))?.origin ?? "";
    const url = URL.parse(origin);
    return url?.protocol === "https:" && url.origin === origin ? origin : null;
  } catch {
    return null;
  }
}

let reading: Promise<string | null> | undefined;

/**
 * Where the workspace feeds are, or null while that can't be read. An install names a private server by adding
 * `workspace-feeds.json` to its build folder, so the address is never in git or the bundle.
 */
export async function feedOrigin(): Promise<string | null> {
  const origin = await (reading ??= readFeedOrigin(window.location.origin));
  if (origin === null) reading = undefined;
  return origin;
}
