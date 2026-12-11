import { expect, it } from "vite-plus/test";

import { createFriday } from "./friday";

function friday(saved = new Map<string, string>()) {
  let answer: () => Response = () => Response.json({});
  let address: string | null = "https://friday.example";
  const asked: string[] = [];
  const store = createFriday({
    storage: {
      getItem: (key) => saved.get(key) ?? null,
      setItem: (key, value) => void saved.set(key, value),
      removeItem: (key) => void saved.delete(key),
    },
    origin: async () => address,
    request: async (url) => {
      asked.push(url);
      return answer();
    },
  });
  return {
    ...store,
    saved,
    asked,
    answers: (next: () => Response) => (answer = next),
    loseAddress: () => (address = null),
  };
}
const chat = { environmentId: "home", threadId: "thread:friday" };

it("follows the assistant to its current chat", async () => {
  const app = friday();
  expect(app.read()).toBeNull();
  app.answers(() => Response.json({ ...chat, startedAt: "today" }));
  await app.sync();
  expect(app.asked).toEqual(["https://friday.example/v1/friday"]);
  expect(app.read()).toEqual(chat);
  app.answers(() => Response.json({ ...chat, threadId: "thread:next" }));
  await app.sync();
  expect(app.read()?.threadId).toBe("thread:next");
});

it.each([
  [
    "no connection",
    () => {
      throw new TypeError("offline");
    },
  ],
  ["a broken server", () => new Response("down", { status: 503 })],
  ["no sign-in", () => new Response("", { status: 401 })],
  ["a page instead of an answer", () => new Response("<!doctype html>")],
  ["half an answer", () => Response.json({ environmentId: "home" })],
])("keeps the last good answer through %s, and after a restart", async (_name, fault) => {
  const app = friday();
  app.answers(() => Response.json(chat));
  await app.sync();
  app.answers(fault);
  await app.sync();
  expect(app.read()).toEqual(chat);
  expect(friday(app.saved).read()).toEqual(chat);
});

it("keeps the last good answer while the server's address can't be read", async () => {
  const app = friday();
  app.answers(() => Response.json(chat));
  await app.sync();
  app.loseAddress();
  await app.sync();
  expect(app.read()).toEqual(chat);
  expect(app.asked).toHaveLength(1);
});

it("forgets the chat once the assistant is not set up", async () => {
  const app = friday();
  app.answers(() => Response.json(chat));
  await app.sync();
  app.answers(() => new Response("", { status: 404 }));
  await app.sync();
  expect(app.read()).toBeNull();
  expect(friday(app.saved).read()).toBeNull();
});
