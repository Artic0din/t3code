// @effect-diagnostics nodeBuiltinImport:off -- Standalone Node tooling; no Effect runtime is involved.
// The committed files the score is made from.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Claim, LiveProof, Ratchet } from "./scoring.ts";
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

/** Every id a committed ratchet has ever held on the way to this checkout. */
export function ratchetHistory(): Ratchet {
  const path = "scripts/glasshouse/ratchet.json";
  const commits = git("log", "--format=%H", "--", path).split("\n").filter(Boolean);
  const past = commits.flatMap((commit) => {
    try {
      return [JSON.parse(git("show", `${commit}:${path}`)) as Ratchet];
    } catch {
      // The commit that deleted the file; the one before it still counts.
      return [];
    }
  });
  return {
    green: [...new Set(past.flatMap((entry) => entry.green))],
    fixture: [...new Set(past.flatMap((entry) => entry.fixture))],
  };
}
