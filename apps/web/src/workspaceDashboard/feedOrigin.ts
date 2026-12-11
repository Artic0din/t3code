import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const decodeSettings = Schema.decodeUnknownOption(
  Schema.Struct({ version: Schema.Literal(1), origin: Schema.String }),
);

/** The address in `/workspace-feeds.json`, the app's `own` without a valid one, or null if unknown. */
export async function readFeedOrigin(own: string, request = fetch): Promise<string | null> {
  try {
    const response = await request("/workspace-feeds.json", {
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (response.status >= 500) return null;
    if (!response.ok) return own;
    const settings: unknown = await response.json().catch(() => null);
    const origin = Option.getOrNull(decodeSettings(settings))?.origin ?? "";
    const url = URL.parse(origin);
    return url?.protocol === "https:" && url.origin === origin ? origin : own;
  } catch {
    return null;
  }
}

let reading: Promise<string | null> | undefined;

/**
 * Where the workspace feeds are. An install names a private server by adding
 * `workspace-feeds.json` to its build folder, so the address is never in git or the bundle.
 */
export async function feedOrigin(): Promise<string> {
  const own = window.location.origin;
  const origin = await (reading ??= readFeedOrigin(own));
  if (origin === null) reading = undefined;
  return origin ?? own;
}
