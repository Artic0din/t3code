// C: T3's own chat, under a custom theme and the dashboard's canvas.
import { appCheck, assert, type Tools } from "../harness.ts";
import * as find from "../selectors.ts";
import { InfrastructureError } from "../stack.ts";

const BUBBLE = "rgb(52, 199, 89)";

/** A bubble theme as a person would load it in T3's theme editor. Its colours are its own. */
const THEME = {
  id: "bubbles",
  label: "Bubbles",
  appearance: "light",
  colors: { background: "#dfe9ff", accent: "#34c759" },
  css: `
    :root { --bubble-theme: on; }
    [data-user-message-bubble] { position: relative; background: ${BUBBLE}; }
    [data-user-message-bubble]::after {
      content: ""; position: absolute; right: -6px; bottom: 0; width: 12px; height: 12px;
      background: radial-gradient(circle at 100% 0, var(--chat-canvas, var(--background)) 8px, ${BUBBLE} 8.6px);
    }`,
};

async function openChat(t: Tools, theme?: typeof THEME) {
  if (theme) {
    await t.context.addInitScript((value) => {
      localStorage.setItem("t3code:themes:v1", JSON.stringify([value]));
      localStorage.setItem("t3code:theme", value.id);
      localStorage.setItem("t3code:theme-follow-system", "false");
    }, theme);
  }
  await t.open(t.threadPath(t.world.threads.plain));
  await t.see(conversation(t).getByText("Done: Check the icons"), "the chat");
  const isOn = await t.page.evaluate(
    () =>
      getComputedStyle(document.documentElement).getPropertyValue("--bubble-theme").trim() === "on",
  );
  if (isOn !== Boolean(theme)) throw new InfrastructureError("T3 does not load the test's theme.");
}

const conversation = (t: Tools) => t.page.getByRole("region", { name: "Conversation" });

/** The message I wrote, which a bubble theme draws as a bubble. */
const myMessage = (t: Tools) =>
  conversation(t).getByText("Check the icons", { exact: true }).first();

const rgb = (colour: ReadonlyArray<number>) => `rgb(${colour.join(", ")})`;

appCheck("chats/theme-decides-bubbles", async (t) => {
  await openChat(t, THEME);
  const shown = rgb(await find.background(myMessage(t)));
  assert(shown === BUBBLE, `the bubble stays ${shown} under a theme that makes it ${BUBBLE}`);
});

appCheck("chats/canvas-holds-under-theme", async (t) => {
  await openChat(t, THEME);
  const chat = rgb(await find.background(conversation(t)));
  await t.open("/");
  const home = rgb(await find.background(find.main(t.page).getByRole("heading", { level: 1 })));
  assert(chat === home, `the chat sits on ${chat}, the rest of the app on ${home}`);
  const own = "rgb(223, 233, 255)";
  assert(chat !== own, "the theme's background covers the canvas");
});

appCheck("chats/tails-match-canvas", async (t) => {
  for (const theme of [undefined, THEME]) {
    await openChat(t, theme);
    const canvas = rgb(await find.background(conversation(t)));
    const tails = await conversation(t).evaluate((root) =>
      [...root.querySelectorAll("*")].flatMap((node) =>
        ["::before", "::after"]
          .map((part) => getComputedStyle(node, part).backgroundImage)
          .filter((image) => image.startsWith("radial-gradient")),
      ),
    );
    assert(!theme || tails.length > 0, "the bubbles have no tails");
    const wrong = tails.filter((image) => !image.includes(canvas));
    assert(wrong.length === 0, `a tail is cut out against another colour than ${canvas}`);
  }
});

appCheck("chats/spaces-breadcrumb", async (t) => {
  const { atlas } = t.world.projects;
  await openChat(t);
  const trail = t.page.getByRole("navigation", { name: /breadcrumb/i });
  await t.see(trail.getByText("Spaces", { exact: true }), "Spaces in the chat's header");
  await t.click(trail.getByText("Atlas", { exact: true }), "the Space's name");
  await t.eventually(
    () => new URL(t.page.url()).pathname === t.spacePath(atlas),
    "the Space's name does not open the Space",
  );
});
