import { threadKey } from "@t3tools/client-runtime/state/entities";
import { deriveThreadCheckpointSummaries } from "@t3tools/client-runtime/state/thread-checkpoints";
import { repositoryFilePath } from "@t3tools/client-runtime/state/thread-repositories";
import type { OrchestrationV2ThreadProjection, ScopedThreadRef } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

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
          // Otherwise T3 sends HTML and SVG as a download of no particular type.
          resource: {
            _tag: "attachment",
            attachmentId,
            fileName: name,
            mimeType,
            disposition: "inline",
          },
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

/** Whether a turn changed more files than the server sends, in the chat's folder or a repository. */
export function leavesOutFiles({
  checkpoints,
}: Pick<OrchestrationV2ThreadProjection, "checkpoints">) {
  return checkpoints.some(
    ({ status, files, filesTotal }) =>
      status === "ready" && files.length < (filesTotal?.count ?? 0),
  );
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
