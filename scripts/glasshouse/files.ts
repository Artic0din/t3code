// oxlint-disable effecttsgo/node-builtin-import -- Standalone Node tooling; no Effect runtime is involved.
// The committed files the score is made from.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Claim, History, LiveProof, Ratchet } from "./scoring.ts";
import { git } from "./stack.ts";

const HERE = import.meta.dirname;
const read = (name: string): unknown =>
  JSON.parse(NodeFS.readFileSync(NodePath.join(HERE, name), "utf8"));

export const readClaims = () => read("claims.json") as ReadonlyArray<Claim>;
export const readProofs = () => read("live-proof.json") as ReadonlyArray<LiveProof>;
export const readRatchet = () => read("ratchet.json") as Ratchet;

export function writeRatchet(ratchet: Ratchet) {
  NodeFS.writeFileSync(
    NodePath.join(HERE, "ratchet.json"),
    `${JSON.stringify(ratchet, null, 2)}\n`,
  );
}

/** Every version of a committed file on the way to this checkout. */
function versions<T>(name: string): T[] {
  const path = `scripts/glasshouse/${name}`;
  const commits = git("log", "--format=%H", "--", path).split("\n").filter(Boolean);
  return commits.flatMap((commit) => {
    try {
      return [JSON.parse(git("show", `${commit}:${path}`)) as T];
    } catch {
      // The commit that deleted the file; the one before it still counts.
      return [];
    }
  });
}

/** What was committed before, or undefined in a shallow clone or a copied folder: it cannot tell. */
export function readHistory(): History | undefined {
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") return undefined;
  const ratchets = versions<Ratchet>("ratchet.json");
  if (ratchets.length === 0) return undefined;
  return {
    green: [...new Set(ratchets.flatMap((entry) => entry.green))],
    fixture: [...new Set(ratchets.flatMap((entry) => entry.fixture))],
    proofs: versions<ReadonlyArray<LiveProof>>("live-proof.json").flat(),
  };
}
