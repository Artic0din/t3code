// oxlint-disable effecttsgo/global-date -- Fixture times are relative to the run.
// Fixture feeds in exactly the shapes the dashboard decodes (decisionQueue/feed.ts,
// spaceResources/model.ts, pulseFeed.ts, spaceGroups.ts). Every name in here is made up: the repo
// is public.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export interface ThreadScope {
  readonly environmentId: string;
  readonly projectId: string;
  readonly threadId: string;
}

/** Where a fixture bundle finds its feeds, by build variable and by run-time file. */
export const FEED_BUILD_ENV = {
  VITE_WORKSPACE_DECISIONS_PATH: "/glasshouse-feeds/decisions",
  VITE_WORKSPACE_DECISION_FEEDBACK_PATH: "/glasshouse-feeds/decisions/feedback",
  VITE_WORKSPACE_SPACE_FEED_PATH: "/glasshouse-feeds/space",
  VITE_WORKSPACE_PULSE_PATH: "/glasshouse-feeds/pulse",
};
export const FEEDS_FILE = "workspace-feeds.json";
export const FIXTURE_FEED_ORIGIN = "https://feeds.glasshouse.invalid";

/** Whether the app takes `text` for a run-time feed file, as feedOrigin.ts decides. */
export function isFeedsFile(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null) return false;
    const { version, origin } = value as { version?: unknown; origin?: unknown };
    if (version !== 1 || typeof origin !== "string") return false;
    const url = URL.parse(origin);
    return url?.protocol === "https:" && url.origin === origin;
  } catch {
    return false;
  }
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export interface Candidate {
  readonly id: string;
  readonly scope: ThreadScope;
  readonly source: "agent" | "sweep";
  readonly kind: "decision" | "review" | "follow-up" | "draft" | "personal-action";
  readonly owner: "agent" | "personal";
  readonly title: string;
  readonly summary?: string;
  readonly options?: ReadonlyArray<{ readonly label: string; readonly instruction: string }>;
  readonly threadAnchor?: string;
  readonly links?: ReadonlyArray<string>;
  readonly askedAt: number;
  readonly updatedAt: number;
  readonly score?: number;
  readonly draftText?: string;
  readonly latestReplyAt?: number;
  readonly stillOpenScore?: number;
  readonly resolvedAt?: number;
  readonly deadlineAt?: number;
  readonly urgency?: number;
  readonly projectImportance?: number;
  readonly security?: boolean;
  readonly money?: boolean;
}

/** An agent's open decision, asked an hour ago, with `over` on top. */
export function candidate(
  scope: ThreadScope,
  over: Partial<Candidate> & { readonly id: string; readonly title: string },
): Candidate {
  const askedAt = Date.now() - HOUR;
  return {
    scope,
    source: "agent",
    kind: "decision",
    owner: "agent",
    askedAt,
    updatedAt: askedAt,
    ...over,
  };
}

export const decisionFeed = (candidates: ReadonlyArray<Candidate>) => ({ version: 1, candidates });

export const CATCH_UP = "Beta notes are drafted and waiting for your pick.";
export const MEETING = {
  id: "meeting-1",
  title: "Launch review",
  heldAt: new Date(Date.now() - 2 * DAY).toISOString(),
  recap: "The team walked through the launch checklist.",
  decisions: ["Ship the beta on Monday"],
};
export const FILES = {
  doc: "Launch brief.md",
  picture: "poster.svg",
  table: "signups.csv",
  html: "preview.html",
  audio: "jingle.wav",
  pdf: "contract.pdf",
  video: "walkthrough.mp4",
};

/** Two seconds of a 1 kHz tone: 8-bit samples, 8,000 a second. */
const SAMPLES = Buffer.alloc(16_000, Uint8Array.of(96, 96, 96, 96, 160, 160, 160, 160));
const WAV_HEAD = Buffer.from(
  "UklGRgAAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=",
  "base64",
);
WAV_HEAD.writeUInt32LE(36 + SAMPLES.length, 4);
WAV_HEAD.writeUInt32LE(SAMPLES.length, 40);
const WAV = Buffer.concat([WAV_HEAD, SAMPLES]);
export const PDF_WORDS = "Signed by the whole team";
const PDF_PAGE = `BT /F1 14 Tf 20 100 Td (${PDF_WORDS}) Tj ET`;
const PDF = Buffer.from(`%PDF-1.1
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Resources<</Font<</F1 5 0 R>>>>/Contents 4 0 R>>endobj
4 0 obj<</Length ${PDF_PAGE.length}>>stream
${PDF_PAGE}
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
trailer<</Root 1 0 R>>
%%EOF`);
export const FEED_MEDIA: Readonly<
  Record<string, { readonly type: string; readonly body: Buffer }>
> = {
  "/glasshouse-feeds/media/jingle.wav": { type: "audio/wav", body: WAV },
  "/glasshouse-feeds/media/contract.pdf": { type: "application/pdf", body: PDF },
};

export const spaceFeed = (project: { environmentId: string; projectId: string }) => {
  const updatedAt = new Date(Date.now() - HOUR).toISOString();
  const text = (value: string) => ({ type: "text", text: value });
  return {
    project,
    catchUp: { text: CATCH_UP, updatedAt },
    meetings: [MEETING],
    files: [
      {
        id: "doc",
        name: FILES.doc,
        mimeType: "text/markdown",
        pinned: true,
        description: "Pinned by the lead",
        updatedAt,
        preview: text("# Launch brief\n\nThe brief in one line."),
      },
      {
        id: "picture",
        name: FILES.picture,
        mimeType: "image/svg+xml",
        updatedAt,
        preview: text(
          '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="teal"/></svg>',
        ),
      },
      {
        id: "table",
        name: FILES.table,
        mimeType: "text/csv",
        updatedAt,
        preview: text("plan,signups\nPro,42\n"),
      },
      {
        id: "html",
        name: FILES.html,
        mimeType: "text/html",
        updatedAt,
        preview: text("<h1>Preview heading</h1>"),
      },
      {
        id: "audio",
        name: FILES.audio,
        mimeType: "audio/wav",
        updatedAt,
        preview: { type: "path", path: "/glasshouse-feeds/media/jingle.wav" },
      },
      {
        id: "pdf",
        name: FILES.pdf,
        mimeType: "application/pdf",
        updatedAt,
        preview: { type: "path", path: "/glasshouse-feeds/media/contract.pdf" },
      },
    ],
  };
};

const groups = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Int,
  groups: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      spaces: Schema.Array(Schema.String),
    }),
  ),
});
const decodeGroups = Schema.decodeUnknownOption(Schema.fromJsonString(groups));

/** A server of Space groups. It starts with none, and refuses an edit of an old revision. */
export function spaceGroupsServer() {
  let kept: typeof groups.Type = { version: 1, revision: 0, groups: [] };
  return ({ method, body }: { readonly method: string; readonly body: string }) => {
    if (method !== "POST") return { status: 200, value: kept };
    const sent = Option.getOrNull(decodeGroups(body));
    if (!sent) return { status: 400, value: { error: "invalid" } };
    // Sending again what is already kept is no conflict: its first answer may have been lost.
    if (JSON.stringify(sent.groups) !== JSON.stringify(kept.groups)) {
      if (sent.revision !== kept.revision) {
        return { status: 409, value: { error: "conflict", current: kept } };
      }
      kept = { ...sent, revision: kept.revision + 1 };
    }
    return { status: 200, value: kept };
  };
}

export const pulseFeed = (owner: { environmentId: string; threadId: string }) => ({
  version: 1,
  phone: {
    name: "Test phone",
    system: "Android 17",
    locked: true,
    batteryPercent: 83,
    currentApp: "Notes",
    lastRun: "Smoke test passed",
  },
  ledger: [
    { id: "slot-1", title: "Login smoke test", device: "Phone A", state: "active", owner },
    { id: "slot-2", title: "Paywall check", device: "Phone B", state: "queued" },
    { id: "slot-3", title: "Old onboarding run", device: "Phone A", state: "recent" },
  ],
  sites: [
    {
      domain: "alpha.example",
      visitors: 120,
      pageviews: 340,
      today: 17,
      days: [10, 12, 9, 20, 25, 27, 17],
    },
    {
      domain: "beta.example",
      visitors: 31,
      pageviews: 44,
      today: 3,
      days: [4, 4, 5, 6, 5, 4, 3],
    },
    { domain: "quiet.example", visitors: 0, pageviews: 0, today: 0, days: [0, 0, 0, 0, 0, 0, 0] },
  ],
  wallets: [
    {
      name: "Example API",
      description: "Prepaid credits",
      low: true,
      billingUrl: "https://billing.example/api",
    },
    { name: "Example Hosting", description: "Pay as you go", low: false },
  ],
  subscriptions: [
    { name: "Example Suite", description: "Monthly", billingUrl: "https://billing.example/suite" },
  ],
  services: [
    { name: "indexer", healthy: true },
    { name: "mailer", healthy: false },
  ],
  gateway: [
    {
      fingerprint: "1a2b3c4d",
      machine: "Desk",
      route: "fast-route",
      requests: 40,
      cap: 500,
      errors: 2,
      models: [
        { model: "swift-one", requests: 22 },
        { model: "swift-two", requests: 18 },
      ],
    },
    {
      fingerprint: "1a2b3c4d",
      machine: "Shelf",
      route: "deep-route",
      requests: 12,
      cap: 500,
      errors: 0,
      models: [
        { model: "deep-one", requests: 3 },
        { model: "deep-two", requests: 9 },
      ],
    },
    {
      fingerprint: "9f8e7d6c",
      machine: "Cabin",
      route: "fast-route",
      requests: 7,
      cap: 100,
      errors: 1,
      // Only with these does this model lead its route.
      models: [{ model: "swift-two", requests: 7 }],
    },
  ],
});
