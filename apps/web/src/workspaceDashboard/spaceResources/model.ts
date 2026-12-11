import { ScopedProjectRef } from "@t3tools/contracts";
import type {
  AssetResource,
  EnvironmentId,
  RunId,
  ProjectId,
  ScopedThreadRef,
  ScopedProjectRef as ProjectRef,
} from "@t3tools/contracts";
import { filePreviewDelimiter } from "@t3tools/shared/delimitedPreview";
import { filePreviewKind } from "@t3tools/shared/filePreview";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const SPACE_PREVIEW_TEXT_LIMIT = 128 * 1024;

const text = (max: number) => Schema.String.check(Schema.isMaxLength(max));
const id = text(256).check(Schema.isMinLength(1));
const date = text(64);
const preview = Schema.Union([
  Schema.Struct({ type: Schema.Literal("text"), text: text(SPACE_PREVIEW_TEXT_LIMIT) }),
  Schema.Struct({ type: Schema.Literal("path"), path: text(2_048) }),
]);
const file = Schema.Struct({
  id,
  name: id,
  mimeType: Schema.optionalKey(text(128)),
  pinned: Schema.optionalKey(Schema.Boolean),
  description: Schema.optionalKey(text(512)),
  sizeBytes: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  updatedAt: Schema.optionalKey(date),
  preview: Schema.optionalKey(preview),
});
const meeting = Schema.Struct({
  id,
  title: id,
  heldAt: date,
  recap: text(8_192),
  decisions: Schema.Array(text(2_048)).check(Schema.isMaxLength(32)),
});
const data = Schema.Struct({
  project: ScopedProjectRef,
  files: Schema.Array(file).check(Schema.isMaxLength(256)),
  meetings: Schema.Array(meeting).check(Schema.isMaxLength(128)),
  notConnected: Schema.optionalKey(Schema.Array(Schema.String)),
  catchUp: Schema.optionalKey(Schema.Struct({ text: text(8_192), updatedAt: date })),
});

export type SpaceResourceData = typeof data.Type;
export type SpaceFile = typeof file.Type & {
  readonly thread?: {
    readonly ref: ScopedThreadRef;
    readonly projectId: ProjectId;
    readonly title: string;
  };
  readonly asset?: { readonly environmentId: EnvironmentId; readonly resource: AssetResource };
  readonly change?: { readonly ref: ScopedThreadRef; readonly runId: RunId; readonly path: string };
};
export type SpaceMeeting = typeof meeting.Type;

export type SpaceResourceState = {
  readonly project: ProjectRef;
  readonly retry?: () => void;
} & (
  | { readonly status: "loading" | "unavailable" | "offline" | "disconnected" }
  | {
      readonly status: "ready";
      readonly data: SpaceResourceData;
      readonly refreshing?: boolean;
      readonly trouble?: "partial" | "unavailable" | "offline";
    }
);

export function sameProject(left: ProjectRef, right: ProjectRef) {
  return left.environmentId === right.environmentId && left.projectId === right.projectId;
}

export function scopedResources(project: ProjectRef, input: unknown): SpaceResourceData | null {
  const decoded = Option.getOrNull(Schema.decodeUnknownOption(data)(input));
  if (!decoded || !sameProject(project, decoded.project)) return null;
  if (new Set(decoded.files.map(({ id }) => id)).size !== decoded.files.length) return null;
  if (new Set(decoded.meetings.map(({ id }) => id)).size !== decoded.meetings.length) return null;
  return decoded;
}

const fileCategories = ["pictures", "video", "audio", "docs", "html", "tables", "other"] as const;
export type FileCategory = (typeof fileCategories)[number];
export type FileFilter = "all" | FileCategory;

export function describeFile(file: SpaceFile) {
  const delimiter = filePreviewDelimiter(file);
  if (delimiter !== null) return { category: "tables", kind: "table", delimiter } as const;

  const kind = filePreviewKind(file);
  switch (kind) {
    case "image":
      return { category: "pictures", kind } as const;
    case "video":
      return { category: "video", kind } as const;
    case "audio":
      return { category: "audio", kind } as const;
    case "html":
      return { category: "html", kind } as const;
    case "pdf":
      return { category: "docs", kind } as const;
    case "text":
    case "markdown":
      return { category: "docs", kind: "text" } as const;
    case "docx":
    case "odt":
    case "pptx":
    case "odp":
    case "rtf":
    case "epub":
      return { category: "docs", kind: "unsupported" } as const;
    case "xlsx":
    case "ods":
      return { category: "tables", kind: "unsupported" } as const;
    default:
      return { category: "other", kind: "unsupported" } as const;
  }
}

export function fileGroups(files: readonly SpaceFile[]) {
  const pinned: SpaceFile[] = [];
  const gallery: SpaceFile[] = [];
  const recent: SpaceFile[] = [];
  const counts = new Map<FileCategory, number>();
  for (const file of files) {
    if (file.pinned) {
      pinned.push(file);
      continue;
    }
    (file.change ? recent : gallery).push(file);
    const { category } = describeFile(file);
    counts.set(category, (counts.get(category) ?? 0) + 1);
  }
  const filters = [
    { value: "all" as const, count: gallery.length + recent.length },
    ...fileCategories.flatMap((value) => {
      const count = counts.get(value);
      return count === undefined ? [] : [{ value, count }];
    }),
  ];
  return { pinned, gallery, recent, filters };
}
