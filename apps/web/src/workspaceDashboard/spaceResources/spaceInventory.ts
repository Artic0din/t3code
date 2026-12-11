import { threadKey } from "@t3tools/client-runtime/state/entities";
import { deriveThreadCheckpointSummaries } from "@t3tools/client-runtime/state/thread-checkpoints";
import { repositoryFilePath } from "@t3tools/client-runtime/state/thread-repositories";
import {
  AssetResource,
  EnvironmentId,
  ProjectId,
  RunId,
  ScopedThreadRef,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { SpaceFile } from "./model";

export function filesFromThread(
  ref: ScopedThreadRef,
  projection: Pick<
    OrchestrationV2ThreadProjection,
    "messages" | "checkpoints" | "checkpointScopes"
  >,
): SpaceFile[] {
  const { environmentId, threadId } = ref;
  const files: SpaceFile[] = [];
  for (const message of projection.messages) {
    if (message.threadId !== threadId) continue;
    for (const attachment of message.attachments) {
      const { id: attachmentId, name, mimeType, sizeBytes } = attachment;
      const file: SpaceFile = {
        id: JSON.stringify([environmentId, attachmentId]),
        name,
        mimeType,
        sizeBytes,
        updatedAt: DateTime.formatIso(message.createdAt),
        asset: {
          environmentId,
          resource: { _tag: "attachment", attachmentId, fileName: name, mimeType },
        },
      };
      files.push(file);
    }
  }
  for (const turn of deriveThreadCheckpointSummaries(projection)) {
    const paths = [
      ...(turn.status === "ready" ? turn.files.map((file) => file.path) : []),
      ...(turn.repositories ?? []).flatMap((repository) =>
        repository.files.map((file) =>
          repositoryFilePath(repository.relativePath ?? "", file.path),
        ),
      ),
    ];
    for (const path of paths) {
      if (path.trim() === "") continue;
      files.push({
        id: JSON.stringify([threadKey(ref), path]),
        name: path,
        updatedAt: turn.completedAt,
        change: { ref, runId: turn.runId, path },
      });
    }
  }
  return files;
}

export function distinctSpaceFiles(files: readonly SpaceFile[]): SpaceFile[] {
  const seen = new Set<string>();
  return [...files]
    .sort(
      (left, right) =>
        Number(right.pinned === true) - Number(left.pinned === true) ||
        (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""),
    )
    .filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    });
}

const storedFile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  mimeType: Schema.optionalKey(Schema.String),
  sizeBytes: Schema.optionalKey(Schema.Number),
  updatedAt: Schema.optionalKey(Schema.String),
  thread: Schema.optionalKey(
    Schema.Struct({
      ref: ScopedThreadRef,
      projectId: ProjectId,
      title: Schema.String,
    }),
  ),
  asset: Schema.optionalKey(
    Schema.Struct({ environmentId: EnvironmentId, resource: AssetResource }),
  ),
  change: Schema.optionalKey(
    Schema.Struct({ ref: ScopedThreadRef, runId: RunId, path: Schema.String }),
  ),
});

const storedIndex = Schema.Record(Schema.String, Schema.Array(storedFile));
export type SpaceFileIndex = typeof storedIndex.Type;
const storageKey = "t3-workspace-space-files-v1";

export function readFileIndex(): SpaceFileIndex {
  try {
    const value = JSON.parse(window.localStorage.getItem(storageKey) ?? "{}");
    return Option.getOrElse(Schema.decodeUnknownOption(storedIndex)(value), () => ({}));
  } catch {
    return {};
  }
}

export function saveFileIndex(index: SpaceFileIndex) {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(Schema.encodeSync(storedIndex)(index)));
  } catch {
    // Storage can be disabled or full. The mounted Space still keeps its observed files.
  }
}

export function mergeFileIndex(
  index: SpaceFileIndex,
  observations: readonly { readonly ref: ScopedThreadRef; readonly files: readonly SpaceFile[] }[],
  removed: readonly string[],
): SpaceFileIndex {
  const next = { ...index };
  let changed = false;
  for (const { ref, files } of observations) {
    if (files.length === 0) continue;
    const key = threadKey(ref);
    const previous = next[key] ?? [];
    const merged = distinctSpaceFiles([...files, ...previous]);
    if (JSON.stringify(merged) === JSON.stringify(previous)) continue;
    next[key] = merged;
    changed = true;
  }
  for (const key of removed) {
    if (next[key] === undefined) continue;
    delete next[key];
    changed = true;
  }
  return changed ? next : index;
}
