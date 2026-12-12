import { expect, it } from "vite-plus/test";

import { createSpaceGroups, type SpaceGroup } from "./spaceGroups";

interface Stored {
  revision: number;
  groups: readonly SpaceGroup[];
}

/** A server that keeps groups by revision, and any number of machines using it. */
function world() {
  const server: Stored & {
    /** What happens to the next requests, in order: none, an outage, a status, or a lost reply. */
    faults: ("none" | "offline" | "lost" | number)[];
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
    const groups = createSpaceGroups({
      storage: {
        getItem: (key) => saved.get(key) ?? null,
        setItem: (key, value) => void saved.set(key, value),
      },
      origin: async () => server.address,
      request,
      newId: () => `${saved.size}-${(id += 1)}-${machines}`,
    });
    machines += 1;
    return Object.assign(groups, {
      saved,
      /** The names and Spaces on screen. */
      shown: () => groups.read().map(({ name, spaces }) => [name, ...spaces]),
      idOf: (name: string) => groups.read().find((group) => group.name === name)!.id,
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
  here.place(["example/c", "repo/c"], ["repo/a"]);
  here.place(["repo/a"], ["repo/b"]);
  expect(here.shown()).toEqual([["Garden", "repo/c", "repo/b", "repo/a"]]);

  await here.sync();
  expect(server.groups.map(({ id }) => id)).toEqual([garden]);
  const laptop = machine();
  await laptop.sync();
  for (const other of [laptop, machine(here.saved)]) expect(other.shown()).toEqual(here.shown());
});

it("keeps moves out of the edits an older build reads", async () => {
  const { server, machine } = world();
  const here = machine();
  const garden = here.create("Garden");
  here.assign(["repo/a"], garden);
  here.assign(["repo/b"], garden);
  server.faults.push("offline");
  await here.sync();
  here.place(["repo/b"], ["repo/a"]);
  const { edits } = JSON.parse(here.saved.get("t3code:workspace-space-groups:v1")!);
  const older = ["create", "rename", "remove", "move", "assign"];
  expect(edits.map(({ change }: { change: { type: string } }) => change.type)).toEqual(
    expect.arrayContaining(["create"]),
  );
  for (const { change } of edits) expect(older).toContain(change.type);
  expect(machine(here.saved).shown()).toEqual([["Garden", "repo/b", "repo/a"]]);
});

it("keeps the feed's order when a move's reply was lost and another machine moved on", async () => {
  const { server, machine } = world();
  const [desk, laptop] = [machine(), machine()];
  const garden = desk.create("Garden");
  for (const space of ["repo/a", "repo/b", "repo/c", "repo/d"]) desk.assign([space], garden);
  await desk.sync();
  await laptop.sync();
  desk.place(["repo/a"], ["repo/b"]);
  server.faults.push("none", "lost");
  expect(await desk.sync()).toBe("again");
  await laptop.sync();
  laptop.place(["repo/a"], ["repo/d"]);
  expect(await laptop.sync()).toBe("done");
  expect(await desk.sync()).toBe("done");
  const order = [["Garden", "repo/b", "repo/c", "repo/d", "repo/a"]];
  expect(desk.shown()).toEqual(order);
  expect(laptop.shown()).toEqual(order);
});

it("sends a move again when its reply was lost before it landed", async () => {
  const { server, machine } = world();
  const here = machine();
  const garden = here.create("Garden");
  for (const space of ["repo/a", "repo/b"]) here.assign([space], garden);
  await here.sync();
  here.place(["repo/a"], ["repo/b"]);
  server.faults.push("none", "offline");
  expect(await here.sync()).toBe("again");
  expect(await machine(here.saved).sync()).toBe("done");
  expect(server.groups[0]?.spaces).toEqual(["repo/b", "repo/a"]);
});

it("moves a Space next to the Space it was dropped on when others change around it", async () => {
  const { machine } = world();
  const [desk, laptop] = [machine(), machine()];
  const garden = desk.create("Garden");
  for (const space of ["repo/a", "repo/b", "repo/c", "repo/d"]) desk.assign([space], garden);
  await desk.sync();
  await laptop.sync();
  desk.place(["repo/a"], ["repo/b"]);
  // Another machine takes away the Space after the target, and moves one to the top.
  laptop.assign(["repo/c"], null);
  laptop.place(["repo/d"], ["repo/a"]);
  await laptop.sync();
  await desk.sync();
  expect(desk.shown()).toEqual([["Garden", "repo/d", "repo/b", "repo/a"]]);
});

it("drops a move whose Space or target left the group", async () => {
  const { machine } = world();
  const [desk, laptop] = [machine(), machine()];
  const garden = desk.create("Garden");
  for (const space of ["repo/a", "repo/b", "repo/c"]) desk.assign([space], garden);
  await desk.sync();
  await laptop.sync();
  desk.place(["repo/a"], ["repo/c"]);
  laptop.assign(["repo/c"], null);
  await laptop.sync();
  expect(await desk.sync()).toBe("done");
  expect(desk.shown()).toEqual([["Garden", "repo/a", "repo/b"]]);
});

it("moves a Space once, when its reply was lost and when another machine moved it too", async () => {
  const { server, machine } = world();
  const [desk, laptop] = [machine(), machine()];
  const garden = desk.create("Garden");
  for (const space of ["repo/a", "repo/b", "repo/c"]) desk.assign([space], garden);
  await desk.sync();
  await laptop.sync();
  desk.place(["repo/a"], ["repo/c"]);
  laptop.place(["repo/a"], ["repo/c"]);
  server.faults.push("none", "lost");
  expect(await desk.sync()).toBe("again");
  expect(await desk.sync()).toBe("done");
  expect(await laptop.sync()).toBe("done");
  expect(desk.shown()).toEqual([["Garden", "repo/b", "repo/c", "repo/a"]]);
  expect(laptop.shown()).toEqual(desk.shown());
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

it("moves a Space only next to another Space of its own group", () => {
  const here = world().machine();
  const garden = here.create("Garden");
  here.assign(["repo/a"], garden);
  here.assign(["repo/b"], garden);
  here.assign(["repo/c"], here.create("Boats"));
  here.place(["repo/a"], ["repo/c"]);
  here.place(["repo/a"], ["repo/a"]);
  here.place(["repo/x"], ["repo/a"]);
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
