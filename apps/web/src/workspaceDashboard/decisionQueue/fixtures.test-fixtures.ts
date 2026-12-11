import type { DecisionCandidate, DecisionScope } from "./model";

export const fixtureNow = Date.UTC(2026, 10, 14, 0, 0);
export const fixtureScope: DecisionScope = {
  environmentId: "fixture-environment",
  projectId: "fixture-project",
  threadId: "fixture-thread",
};

export function decisionFixture(overrides: Partial<DecisionCandidate> = {}): DecisionCandidate {
  return {
    id: "design-choice",
    scope: fixtureScope,
    kind: "decision",
    owner: "agent",
    source: "agent",
    title: "Choose a cover layout",
    summary: "Both layouts are ready to review.",
    askedAt: fixtureNow - 120_000,
    updatedAt: fixtureNow - 60_000,
    options: [{ label: "Use the short cover", instruction: "Please use the short cover layout." }],
    ...overrides,
  };
}

export function decisionStorageFixture(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => {
      values.delete(key);
    },
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
}
