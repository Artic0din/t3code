import { threadKey } from "@t3tools/client-runtime/state/entities";

import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  MessageId,
  NodeId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import { makeThreadProjectionFixture } from "../../test-fixtures";
import { fixtureTime, local } from "../fixtures.test-support";
import { filesFromThread, mergeFileIndex } from "./spaceInventory";

it("S19: indexes stored attachments and links the newest checkpoint's changed file to its turn", () => {
  const threadId = ThreadId.make("release");
  const runId = RunId.make("verification");
  const timestamp = DateTime.makeUnsafe(fixtureTime);
  const projection = makeThreadProjectionFixture();
  const files = filesFromThread(
    { environmentId: local, threadId },
    {
      ...projection,
      messages: [
        {
          id: MessageId.make("handoff"),
          threadId,
          runId,
          nodeId: null,
          role: "user",
          createdBy: "user",
          creationSource: "web",
          text: "",
          streaming: false,
          createdAt: timestamp,
          updatedAt: timestamp,
          attachments: [
            {
              type: "file",
              id: "document",
              name: "handoff.pdf",
              mimeType: "application/pdf",
              sizeBytes: 128,
            },
          ],
        },
      ],
      checkpoints: [
        {
          id: CheckpointId.make("checkpoint"),
          threadId,
          scopeId: CheckpointScopeId.make("scope"),
          runId,
          nodeId: NodeId.make("node"),
          appRunOrdinal: 1,
          ordinalWithinScope: 1,
          parentCheckpointId: null,
          ref: CheckpointRef.make("refs/checkpoints/verification"),
          status: "ready",
          capturedAt: timestamp,
          files: [{ path: "notes/changes.md", kind: "modified", additions: 2, deletions: 1 }],
        },
      ],
    },
  );
  expect(files).toEqual([
    expect.objectContaining({
      name: "handoff.pdf",
      asset: {
        environmentId: local,
        resource: expect.objectContaining({ _tag: "attachment", attachmentId: "document" }),
      },
    }),
    expect.objectContaining({
      name: "notes/changes.md",
      change: { ref: { environmentId: local, threadId }, runId, path: "notes/changes.md" },
    }),
  ]);
});

it("retains the older file after the bounded snapshot moves on and prunes only removed chats", () => {
  const ref = { environmentId: local, threadId: ThreadId.make("lead") };
  const peer = { environmentId: local, threadId: ThreadId.make("peer") };
  const first = { id: "archive", name: "archive.csv", updatedAt: fixtureTime };
  const next = { id: "recent", name: "recent.csv", updatedAt: "2026-02-01T00:00:00.000Z" };
  const index = mergeFileIndex(
    {},
    [
      { ref, files: [first] },
      { ref: peer, files: [next] },
    ],
    [],
  );
  const after = mergeFileIndex(index, [{ ref, files: [next] }], []);
  expect(after[threadKey(ref)]).toEqual([next, first]);
  expect(mergeFileIndex(after, [{ ref, files: [] }], [])).toBe(after);
  expect(mergeFileIndex(after, [], [threadKey(ref)])).toEqual({ [threadKey(peer)]: [next] });
});
