// C: T3's own chat, under a custom theme and the dashboard's canvas.
import type { Locator } from "playwright-core";
import { PNG } from "pngjs";

import { appCheck, assert, type Tools } from "../harness.ts";
import * as find from "../selectors.ts";
import { InfrastructureError } from "../stack.ts";

const BUBBLE = "rgb(52, 199, 89)";
/** Loud, so that whatever takes the theme's background for the canvas shows. */
const LOUD = { hex: "#ff2bd6", rgb: "rgb(255, 43, 214)" };

/** A bubble theme as a person would load it in T3's theme editor. Its colours are its own. */
const THEME = {
  id: "bubbles",
  label: "Bubbles",
  appearance: "light",
  colors: { background: LOUD.hex, accent: "#34c759" },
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
  assert(chat !== LOUD.rgb, "the theme's background covers the canvas");
});

/** Looks at what is painted beside the foot of a bubble, where its tail is. */
async function tailOf(t: Tools, bubble: Locator) {
  const ink = await find.background(bubble);
  const box = await bubble.boundingBox();
  assert(box, "the message is not on the screen");
  const x = Math.floor(box.x) - 16;
  const clip = {
    x,
    y: Math.floor(box.y + box.height) - 16,
    width: Math.ceil(box.x + box.width) + 16 - x,
    height: 18,
  };
  const { data, width, height } = PNG.sync.read(
    await t.page.screenshot({ clip, animations: "disabled" }),
  );
  const pixel = (column: number, line: number) =>
    [0, 1, 2].map((part) => data[(line * width + column) * 4 + part] ?? 0);
  const canvas = pixel(width - 1, 0);
  const span = canvas.map((value, part) => (ink[part] ?? 0) - value);
  const reach = span.reduce((sum, value) => sum + value * value, 0) || 1;
  let size = 0;
  const foreign = new Set<string>();
  for (let line = 0; line < height; line++) {
    for (let column = 1; column < width - 1; column++) {
      if (column > 14 && column < width - 15) continue;
      // Every pixel is the canvas, the bubble's colour, or a soft edge between the two.
      const shown = pixel(column, line);
      const off = shown.map((value, part) => value - (canvas[part] ?? 0));
      const along = off.reduce((sum, value, part) => sum + value * (span[part] ?? 0), 0) / reach;
      const share = Math.min(1, Math.max(0, along));
      const stray = Math.max(...off.map((value, part) => Math.abs(value - share * span[part]!)));
      if (stray > 24) foreign.add(rgb(shown));
      else if (share > 0.9) size++;
    }
  }
  return { canvas: rgb(canvas), size, foreign: [...foreign] };
}

appCheck("chats/tails-match-canvas", async (t) => {
  for (const theme of [undefined, THEME]) {
    await openChat(t, theme);
    const mine = conversation(t)
      .locator("[data-user-message-bubble]")
      .filter({ hasText: "Check the icons" });
    const { canvas, foreign, size } = await tailOf(t, mine.first());
    assert(!theme || size >= 5, "my message's bubble has no tail");
    assert(
      foreign.length === 0,
      `on a canvas of ${canvas}, the tail is cut out with ${foreign[0]}`,
    );
  }
});

appCheck("chats/spaces-breadcrumb", async (t) => {
  const { atlas } = t.world.projects;
  await openChat(t);
  const trail = t.page.getByRole("navigation", { name: /breadcrumb/i });
  await t.click(trail.getByText("Spaces", { exact: true }), "Spaces in the chat's header");
  await t.eventually(
    () => new URL(t.page.url()).pathname === "/spaces",
    "Spaces in the chat's header does not open all Spaces",
  );
  await t.see(
    find.main(t.page).getByRole("heading", { name: "Spaces", level: 1 }),
    "the All-Spaces page",
  );
  await openChat(t);
  await t.click(trail.getByText("Atlas", { exact: true }), "the Space's name");
  await t.eventually(
    () => new URL(t.page.url()).pathname === t.spacePath(atlas),
    "the Space's name does not open the Space",
  );
});
