import { expect, it } from "vite-plus/test";

import { createSpaceGroups, type SpaceGroup } from "./spaceGroups";

interface Stored {
  revision: number;
  groups: readonly SpaceGroup[];
}

/** A server that keeps groups by revision, and any number of machines using it. */
function world() {
  const server: Stored & {
    /**
     * What happens to the next requests, in order: none, an outage, a status, a lost reply, or a
     * status sent only once the promise gives it.
     */
    faults: ("none" | "offline" | "lost" | number | Promise<number>)[];
    address: string | null;
    writes: number;
    onWrite?: () => void;
  } = {
    revision: 0,
    groups: [],
    faults: [],
    address: "https://groups.example",
    writes: 0,
  };
  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  async function request(url: string, init: RequestInit = {}) {
    expect(url).toBe("https://groups.example/v1/space-groups");
    const fault = server.faults.shift();
    if (fault === "offline") throw new TypeError("offline");
    if (typeof fault === "number") return reply(fault, {});
    if (fault instanceof Promise) return reply(await fault, {});
    const stored = () => ({ version: 1, revision: server.revision, groups: server.groups });
    if (init.method !== "POST") return reply(200, stored());
    expect(new Headers(init.headers).get("content-type")).toBe("application/json");
    const sent = JSON.parse(String(init.body)) as Stored & { version: number };
    expect(sent.version).toBe(1);
    // The feed refuses any field it does not know.
    expect(Object.keys(sent).toSorted()).toEqual(["groups", "revision", "version"]);
    for (const group of sent.groups) {
      expect(Object.keys(group).toSorted()).toEqual(["id", "name", "spaces"]);
      expect(new Set(group.spaces).size).toBe(group.spaces.length);
    }
    const same = JSON.stringify(sent.groups) === JSON.stringify(server.groups);
    if (sent.revision !== server.revision && !same)
      return reply(409, { error: "conflict", current: stored() });
    if (!same) {
      server.revision += 1;
      server.groups = sent.groups;
      server.writes += 1;
    }
    server.onWrite?.();
    if (fault === "lost") throw new TypeError("the connection dropped");
    return reply(200, stored());
  }
  function machine(saved = new Map<string, string>()) {
    let id = 0;
    let lost = 0;
    const invalid: string[] = [];
    const groups = createSpaceGroups({
      storage: {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => void saved.set(key, value),
      },
      origin: async () => server.address,
      request,
      newId: () => `${saved.size}-${(id += 1)}-${machines}`,
      onInvalidName: (name) => invalid.push(name),
      onMoveLost: () => void (lost += 1),
    });
    machines += 1;
    return Object.assign(groups, {
      saved,
      invalid,
      /** The names and Spaces on screen. */
      shown: () => groups.read().map(({ name, spaces }) => [name, ...spaces]),
      idOf: (name: string) => groups.read().find((group) => group.name === name)!.id,
      /** How many moves this machine said were not saved. */
      lost: () => lost,
    });
  }
  let machines = 0;
  return { server, machine };
}

const names = (groups: readonly SpaceGroup[]) => groups.map((group) => group.name);

it("creates, renames, reorders, deletes and assigns, and keeps them after a restart", async () => {
  const { server, machine } = world();
  const here = machine();
  const garden = here.create("Garden");
  const boats = here.create("Boats");
  here.assign(["repo/a"], garden);
  here.assign(["repo/b"], garden);
  here.assign(["repo/b"], boats);
  here.rename(garden, "Allotment");
  here.move(boats, -1);
  expect(here.shown()).toEqual([
    ["Boats", "repo/b"],
    ["Allotment", "repo/a"],
  ]);
  await here.sync();
  expect(names(server.groups)).toEqual(["Boats", "Allotment"]);

  expect(machine(here.saved).shown()).toEqual(here.shown());

  here.assign(["repo/a"], null);
  here.remove(boats);
  await here.sync();
  expect(here.shown()).toEqual([["Allotment"]]);
  expect(names(server.groups)).toEqual(["Allotment"]);
});

it("keeps the order of Spaces in a group, here and on every machine", async () => {
  const { server, machine } = world();
  const here = machine();
  const garden = here.create("Garden");
  for (const space of ["repo/a", "repo/b", "repo/c"]) here.assign([space], garden);
  // Dropped onto a Space above, it goes before it; onto one below, after it.
  await here.place(["example/c", "repo/c"], ["repo/a"]);
  await here.place(["repo/a"], ["repo/b"]);
  expect(here.shown()).toEqual([["Garden", "repo/c", "repo/b", "repo/a"]]);
  expect(server.groups.map(({ id }) => id)).toEqual([garden]);
  expect(await here.sync()).toBe("done");
  const laptop = machine();
  await laptop.sync();
  for (const other of [laptop, machine(here.saved)]) expect(other.shown()).toEqual(here.shown());
  expect(here.lost()).toBe(0);
});

/** A desk and a laptop that both show Garden with these Spaces, in this order. */
async function twoMachines(spaces: readonly string[]) {
  const { server, machine } = world();
  const [desk, laptop] = [machine(), machine()];
  const garden = desk.create("Garden");
  for (const space of spaces) desk.assign([space], garden);
  await desk.sync();
  await laptop.sync();
  return { server, desk, laptop };
}

it("keeps a move whose reply was lost once the feed shows it, and never sends it again", async () => {
  const { server, desk, laptop } = await twoMachines(["repo/b", "repo/a", "repo/c", "repo/d"]);
  server.faults.push("lost");
  await desk.place(["repo/a"], ["repo/c"]);
  expect(desk.shown()).toEqual([["Garden", "repo/b", "repo/c", "repo/a", "repo/d"]]);
  expect(desk.lost()).toBe(0);

  await laptop.sync();
  await laptop.place(["repo/a"], ["repo/d"]);
  const writes = server.writes;
  expect(await desk.sync()).toBe("done");
  expect(server.writes).toBe(writes);
  expect(desk.shown()).toEqual([["Garden", "repo/b", "repo/c", "repo/d", "repo/a"]]);
});

it("says a move was not saved, and shows the feed's order, when it can't be confirmed", async () => {
  const { server, desk, laptop } = await twoMachines(["repo/b", "repo/a", "repo/c", "repo/d"]);
  const before = [["Garden", "repo/b", "repo/a", "repo/c", "repo/d"]];
  // An answer that can't say whether the write landed, then no connection at all.
  for (const faults of [[502], ["offline", "offline"]] as const) {
    server.faults.push(...faults);
    await desk.place(["repo/a"], ["repo/c"]);
    expect(desk.shown()).toEqual(before);
  }
  expect(desk.lost()).toBe(2);

  await laptop.place(["repo/a"], ["repo/d"]);
  const writes = server.writes;
  expect(await desk.sync()).toBe("done");
  expect(server.writes).toBe(writes);
  expect(desk.shown()).toEqual([["Garden", "repo/b", "repo/c", "repo/d", "repo/a"]]);
});

it("keeps a move out of other edits' writes while it waits for its reply", async () => {
  const { server, desk } = await twoMachines(["repo/a", "repo/b"]);
  let answer = (_status: number) => {};
  server.faults.push(new Promise((resolve) => (answer = resolve)));
  const moving = desk.place(["repo/b"], ["repo/a"]);
  desk.create("Boats");
  expect(await desk.sync()).toBe("done");
  expect(server.groups[0]?.spaces).toEqual(["repo/a", "repo/b"]);
  answer(502);
  await moving;
  expect(desk.lost()).toBe(1);
  expect(desk.shown()).toEqual([["Garden", "repo/a", "repo/b"], ["Boats"]]);
});

it("does not write over another machine's change when a move meets it", async () => {
  const { server, desk, laptop } = await twoMachines(["repo/a", "repo/b"]);
  laptop.create("Boats");
  expect(await laptop.sync()).toBe("done");
  const onServer = structuredClone(server.groups);
  await desk.place(["repo/b"], ["repo/a"]);
  expect(desk.lost()).toBe(1);
  expect(server.groups).toEqual(onServer);
  expect(desk.shown()).toEqual([["Garden", "repo/a", "repo/b"], ["Boats"]]);
});

it("applies group edits made after a move on top of it", async () => {
  const { server, desk } = await twoMachines(["repo/a", "repo/b", "repo/c"]);
  const garden = desk.idOf("Garden");
  await desk.place(["repo/a"], ["repo/b"]);
  desk.assign(["repo/a"], null);
  desk.assign(["repo/a"], garden);
  expect(await desk.sync()).toBe("done");
  expect(desk.shown()).toEqual([["Garden", "repo/b", "repo/c", "repo/a"]]);
  expect(server.groups[0]?.spaces).toEqual(["repo/b", "repo/c", "repo/a"]);
  expect([...desk.saved.keys()]).toEqual(["t3code:workspace-space-groups:v1"]);
});

it("keeps and sends groups this machine has no room to save", async () => {
  const { server, machine } = world();
  const saved = new Map<string, string>();
  saved.set = () => {
    throw new DOMException("full", "QuotaExceededError");
  };
  const here = machine(saved);
  here.create("Garden");
  // Another tab saved something.
  here.reload();
  expect(here.shown()).toEqual([["Garden"]]);
  expect(await here.sync()).toBe("done");
  expect(here.shown()).toEqual([["Garden"]]);
  expect(names(server.groups)).toEqual(["Garden"]);
});

it("ignores a blank name and a move past the ends", () => {
  const here = world().machine();
  const garden = here.create("  Garden ");
  expect(here.create("   ")).toBeNull();
  here.rename(garden, " ");
  here.move(garden, -1);
  here.move(garden, 1);
  expect(here.shown()).toEqual([["Garden"]]);
});

it("moves a Space only next to another Space of its own group", async () => {
  const here = world().machine();
  const garden = here.create("Garden");
  here.assign(["repo/a"], garden);
  here.assign(["repo/b"], garden);
  here.assign(["repo/c"], here.create("Boats"));
  await here.place(["repo/a"], ["repo/c"]);
  await here.place(["repo/a"], ["repo/a"]);
  await here.place(["repo/x"], ["repo/a"]);
  expect(here.shown()).toEqual([
    ["Garden", "repo/a", "repo/b"],
    ["Boats", "repo/c"],
  ]);
});

it("shows the same groups on every machine", async () => {
  const { machine } = world();
  const [desk, laptop] = [machine(), machine()];
  desk.assign(["repo/a"], desk.create("Garden"));
  await desk.sync();
  await laptop.sync();
  expect(laptop.shown()).toEqual([["Garden", "repo/a"]]);
});

it("keeps edits made offline, on screen and after a restart, and sends them later", async () => {
  const { server, machine } = world();
  const here = machine();
  server.faults.push("offline");
  here.create("Garden");
  await here.sync();
  expect(here.shown()).toEqual([["Garden"]]);
  expect(here.unsent()).toBe("again");
  expect(server.groups).toEqual([]);

  const restarted = machine(here.saved);
  expect(restarted.shown()).toEqual([["Garden"]]);
  await restarted.sync();
  expect(restarted.unsent()).toBeNull();
  expect(names(server.groups)).toEqual(["Garden"]);
});

it("keeps both machines' edits when they conflict", async () => {
  const { server, machine } = world();
  const [desk, laptop] = [machine(), machine()];
  desk.create("Garden");
  await desk.sync();
  await laptop.sync();

  desk.rename(desk.idOf("Garden"), "Allotment");
  desk.assign(["repo/a"], desk.idOf("Allotment"));
  laptop.create("Boats");
  laptop.assign(["repo/b"], laptop.idOf("Boats"));
  await Promise.all([desk.sync(), laptop.sync()]);
  await desk.sync();

  const both = [
    ["Allotment", "repo/a"],
    ["Boats", "repo/b"],
  ];
  expect(desk.shown()).toEqual(both);
  expect(laptop.shown().length).toBe(2);
  await laptop.sync();
  expect(laptop.shown()).toEqual(both);
  expect(server.revision).toBe(3);
});

it("puts the groups back on a feed that was reset", async () => {
  const { server, machine } = world();
  const here = machine();
  here.assign(["repo/a"], here.create("Garden"));
  await here.sync();
  server.revision = 8;
  await here.sync();

  Object.assign(server, { revision: 0, groups: [] });
  server.faults.push("none", "offline");
  expect(await here.sync()).toBe("again");
  const restarted = machine(here.saved);
  expect(restarted.shown()).toEqual([["Garden", "repo/a"]]);
  expect(await restarted.sync()).toBe("done");
  expect(restarted.shown()).toEqual([["Garden", "repo/a"]]);
  expect(names(server.groups)).toEqual(["Garden"]);
  expect(server.revision).toBe(1);
});

it("ends with one list when two machines put their groups back at once", async () => {
  const { server, machine } = world();
  const [desk, laptop] = [machine(), machine()];
  desk.create("Garden");
  await desk.sync();
  await laptop.sync();
  laptop.create("Boats");
  await laptop.sync();

  Object.assign(server, { revision: 0, groups: [] });
  await Promise.all([desk.sync(), laptop.sync()]);
  await Promise.all([desk.sync(), laptop.sync()]);
  expect(names(server.groups)).toEqual(["Garden"]);
  expect(desk.read()).toEqual(server.groups);
  expect(laptop.read()).toEqual(server.groups);
});

it("takes an older feed that has groups as it is, with unsent edits on top", async () => {
  const { server, machine } = world();
  const here = machine();
  here.create("Garden");
  await here.sync();
  server.revision = 8;
  await here.sync();

  Object.assign(server, { revision: 5, groups: [{ id: "old", name: "Orchard", spaces: [] }] });
  here.create("Boats");
  expect(await here.sync()).toBe("done");
  expect(here.shown()).toEqual([["Orchard"], ["Boats"]]);
  expect(names(server.groups)).toEqual(["Orchard", "Boats"]);
});

it("says so when a reset feed refuses the groups", async () => {
  const { server, machine } = world();
  const here = machine();
  here.create("Garden");
  await here.sync();
  Object.assign(server, { revision: 0, groups: [] });
  server.faults.push("none", 403);
  expect(await here.sync()).toBe("refused");
  expect(here.unsent()).toBe("refused");
  expect(await here.sync()).toBe("done");
  expect(here.unsent()).toBeNull();
  expect(names(server.groups)).toEqual(["Garden"]);
});

it("drops an edit to a group another machine deleted", async () => {
  const { machine } = world();
  const [desk, laptop] = [machine(), machine()];
  desk.create("Garden");
  await desk.sync();
  await laptop.sync();
  desk.remove(desk.idOf("Garden"));
  await desk.sync();
  const gone = laptop.idOf("Garden");
  laptop.rename(gone, "Allotment");
  laptop.assign(["repo/a"], gone);
  await laptop.sync();
  expect(laptop.shown()).toEqual([]);
});

it("keeps the groups, and edits to them, while the server's address can't be read", async () => {
  const { server, machine } = world();
  const here = machine();
  here.create("Garden");
  await here.sync();
  server.address = null;
  here.create("Boats");
  expect(await here.sync()).toBe("again");
  expect(here.shown()).toEqual([["Garden"], ["Boats"]]);
  server.address = "https://groups.example";
  expect(await here.sync()).toBe("done");
  expect(names(server.groups)).toEqual(["Garden", "Boats"]);
});

it("does not repeat an edit whose reply was lost", async () => {
  const { server, machine } = world();
  const here = machine();
  here.create("Garden");
  server.faults.push("none", "lost");
  expect(await here.sync()).toBe("again");
  expect(await here.sync()).toBe("done");
  expect(server.writes).toBe(1);
  expect(here.shown()).toEqual([["Garden"]]);
  expect(here.unsent()).toBeNull();
});

it.each([[408], [503], ["none", 429], ["none", 500], ["none", "offline"]] as const)(
  "tries again after %s %s",
  async (...faults) => {
    const { server, machine } = world();
    const here = machine();
    here.create("Garden");
    server.faults.push(...faults);
    expect(await here.sync()).toBe("again");
    expect(await here.sync()).toBe("done");
    expect(names(server.groups)).toEqual(["Garden"]);
  },
);

it.each([
  { faults: [401], found: "refused" },
  { faults: [404], found: "off" },
  { faults: ["none", 400], found: "refused" },
  { faults: ["none", 403], found: "refused" },
  { faults: ["none", 404], found: "refused" },
  { faults: ["none", 413], found: "refused" },
] as const)("keeps the edit here, and says so, after $faults", async ({ faults, found }) => {
  const { server, machine } = world();
  const here = machine();
  here.create("Garden");
  const seen: unknown[] = [];
  here.subscribe(() => seen.push(here.unsent()));
  server.faults.push(...faults);
  expect(await here.sync()).toBe(found);
  expect(here.shown()).toEqual([["Garden"]]);
  expect(seen.at(-1)).toBe(found);
  await here.sync();
  expect(seen.at(-1)).toBeNull();
});

it("keeps an edit made while another is on its way", async () => {
  const { server, machine } = world();
  const here = machine();
  here.create("Garden");
  server.onWrite = () => {
    delete server.onWrite;
    here.create("Boats");
  };
  expect(await here.sync()).toBe("done");
  expect(here.shown()).toEqual([["Garden"], ["Boats"]]);
  expect(names(server.groups)).toEqual(["Garden", "Boats"]);
});

it("starts empty from damaged storage or an answer that is not groups", async () => {
  const saved = new Map([["t3code:workspace-space-groups:v1", "{"]]);
  const here = createSpaceGroups({
    storage: { getItem: (key) => saved.get(key) ?? null, setItem: () => undefined },
    origin: async () => "https://groups.example",
    request: async () => new Response("<!doctype html>"),
    newId: () => "id",
  });
  expect(here.read()).toEqual([]);
  // An app with no feed answers with its own page.
  expect(await here.sync()).toBe("off");
  expect(here.read()).toEqual([]);
});

it("preserves a later rename and assignment when another device missed its save receipt", async () => {
  const { server, machine } = world();
  const a = machine(),
    b = machine();
  const first = a.create("One"),
    second = a.create("Two");
  await a.sync();
  a.rename(first, "Before");
  a.assign(["repo"], first);
  server.faults.push("none", "lost");
  expect(await a.sync()).toBe("again");
  await b.sync();
  b.rename(first, "After");
  b.assign(["repo"], second);
  await b.sync();
  const restarted = machine(a.saved);
  restarted.create("Unrelated");
  expect(await restarted.sync()).toBe("done");
  expect(restarted.shown()).toEqual([["After"], ["Two", "repo"], ["Unrelated"]]);
  expect(server.groups).toEqual(restarted.read());
});
it("does not queue a name the server would refuse", async () => {
  const { server, machine } = world();
  const a = machine();
  expect(a.create("x".repeat(257))).toBeNull();
  const valid = a.create("x".repeat(256));
  a.rename(valid, "bad\u0007");
  await a.sync();
  expect(names(server.groups)).toEqual(["x".repeat(256)]);
});

it("keeps local edits made after an earlier write lost its reply", async () => {
  const { server, machine } = world();
  const a = machine();
  const first = a.create("One"),
    second = a.create("Two");
  await a.sync();
  a.rename(first, "Before");
  a.assign(["repo"], first);
  server.faults.push("none", "lost");
  expect(await a.sync()).toBe("again");
  a.rename(first, "After");
  a.assign(["repo"], second);
  const restarted = machine(a.saved);
  expect(await restarted.sync()).toBe("done");
  expect(restarted.shown()).toEqual([["After"], ["Two", "repo"]]);
  expect(server.groups).toEqual(restarted.read());
});

it("identifies a bad name from an older version and syncs the other edits", async () => {
  const { machine, server } = world();
  const first = machine();
  first.create("Broken");
  first.create("Kept");
  const key = "t3code:workspace-space-groups:v1";
  const invalid = "Broken".repeat(50);
  first.saved.set(key, first.saved.get(key)!.replace("Broken", invalid));
  const restored = machine(first.saved);
  await restored.sync();
  await restored.sync();
  expect(restored.invalid).toEqual([invalid]);
  expect(names(server.groups)).toEqual(["Kept"]);
});

it("doesn't delete a group renamed elsewhere or replay an older group order", async () => {
  const { machine, server } = world();
  const a = machine(),
    b = machine();
  const one = a.create("One");
  const two = a.create("Two");
  const three = a.create("Three");
  await a.sync();
  await b.sync();
  a.remove(one);
  a.move(three, -1);
  b.rename(one, "First");
  b.move(two, -1);
  await b.sync();
  await a.sync();
  expect(names(server.groups)).toEqual(["Two", "First", "Three"]);
  expect(a.read()).toEqual(server.groups);
});
