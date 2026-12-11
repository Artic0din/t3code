// H: Home.
import { appCheck, assert, type Tools } from "../harness.ts";
import * as find from "../selectors.ts";
import { greetedName } from "../stack.ts";

const NUMBERS = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
];

/** How many things Home says are ready, in its own words. */
async function readyCount(t: Tools) {
  const line = find.main(t.page).getByText(/\bthings? (is|are) ready for you/i);
  await t.see(line, "how many things are ready");
  const [word = ""] =
    (await line.first().innerText())
      .trim()
      .toLowerCase()
      .match(/\S+(?= things?)/) ?? [];
  return NUMBERS.includes(word) ? NUMBERS.indexOf(word) : Number(word);
}

async function box(locator: ReturnType<Tools["page"]["locator"]>) {
  const found = await locator.first().boundingBox();
  assert(found, "something is not on the page");
  return found;
}

const cards = (t: Tools) => find.main(t.page).getByRole("article");

appCheck("home/greeting", async (t) => {
  await t.open();
  const heading = find.main(t.page).getByRole("heading", { level: 1 });
  await t.see(heading, "the greeting");
  const text = (await heading.innerText()).replaceAll(/\s+/g, " ").trim();
  assert(
    new RegExp(`^Good (morning|afternoon|evening), ?${greetedName(t.stack.bundles)}$`).test(text),
    `it says "${text}"`,
  );
});

appCheck("home/ready-count", async (t) => {
  const mine = await t.asks(t.world.projects.dune, "Pick a name");
  await t.open();
  const card = find.card(t.page, mine.title);
  await t.see(card, "a card");
  const before = await readyCount(t);
  assert(
    before === (await cards(t).count()),
    `it says ${before} but shows ${await cards(t).count()} cards`,
  );
  await t.click(card.getByRole("button", { name: "Mark handled" }), "Mark handled");
  await t.eventually(
    async () => (await readyCount(t)) === before - 1,
    "handling a card leaves the count",
  );
});

appCheck("home/handled-is-struck-through", async (t) => {
  const mine = await t.asks(t.world.projects.dune, "Pick a colour");
  await t.open();
  const card = find.card(t.page, mine.title);
  await t.click(card.getByRole("button", { name: "Mark handled" }), "Mark handled");
  await t.eventually(
    () => find.isStruck(find.main(t.page), mine.title),
    "a handled item is not crossed out in the list",
  );
});

appCheck("home/two-columns", async (t) => {
  await t.open();
  await t.see(cards(t), "a card");
  const greeting = await box(find.main(t.page).getByRole("heading", { level: 1 }));
  const list = await box(find.main(t.page).getByRole("list").first());
  const card = await box(cards(t));
  assert(card.x >= list.x + list.width, "the cards are not in a second column");
  assert(card.y < greeting.y + greeting.height + 100, "the cards start below the greeting");
});

appCheck("home/running-below", async (t) => {
  await t.open();
  await t.see(cards(t), "a card");
  const running = find
    .main(t.page)
    .getByRole("link")
    .filter({ hasText: t.world.threads.working.title });
  await t.see(running, "the running chat");
  const last = await box(cards(t).last());
  assert((await box(running)).y >= last.y + last.height, "running work is not below the cards");
});

appCheck("home/floating-composer", async (t) => {
  await t.page.setViewportSize({ width: 1280, height: 640 });
  await t.open();
  await t.see(cards(t), "a card");
  const composer = find.composer(t.page);
  const attach = find.composerForm(t.page).getByRole("button", { name: /attach/i });
  await t.see(attach, "the + button in the composer");
  const before = await box(composer);
  await t.page.mouse.move(700, 250);
  await t.page.mouse.wheel(0, 600);
  await t.pause(400);
  const after = await box(composer);
  assert(Math.abs(after.y - before.y) < 2, "the composer scrolls away");
  assert(after.y + after.height <= 640, "the composer is off the screen");
  await composer.fill("Plan my day");
  assert((await composer.inputValue()) === "Plan my day", "the composer takes no text");
});

appCheck("home/open-chat", async (t) => {
  const { command } = t.world.threads;
  await t.open();
  await t.click(find.card(t.page, command.title).getByText("Open chat"), "Open chat");
  await t.page.waitForURL(`**${t.threadPath(command)}`);
  await t.see(find.chatComposer(t.page), "the chat");
});

const lightness = ([red, green, blue]: [number, number, number]) =>
  (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;

appCheck("home/light-and-dark", async (t) => {
  const { atlas } = t.world.projects;
  for (const path of ["/", t.spacePath(atlas)]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await t.page.emulateMedia({ colorScheme });
      await t.open(path);
      const heading = find.main(t.page).getByRole("heading", { level: 1 });
      await t.see(heading, "a heading");
      const back = lightness(await find.background(heading));
      const text = await heading.evaluate((node) => {
        const context = document.createElement("canvas").getContext("2d")!;
        context.fillStyle = getComputedStyle(node).color;
        context.fillRect(0, 0, 1, 1);
        const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
        return [red, green, blue] as [number, number, number];
      });
      const isRight = colorScheme === "light" ? back > 0.85 : back < 0.2;
      assert(isRight, `${path === "/" ? "Home" : "a Space"} is not ${colorScheme}`);
      assert(Math.abs(lightness(text) - back) > 0.5, `${colorScheme} text is hard to read`);
    }
  }
});

appCheck("home/warm-serif-inset", async (t) => {
  await t.open();
  const heading = find.main(t.page).getByRole("heading", { level: 1 });
  await t.see(heading, "the greeting");
  const [red, green, blue] = await find.background(heading);
  assert(
    red >= green && green >= blue && red > blue,
    `the canvas is not warm: ${[red, green, blue]}`,
  );
  const font = await heading.evaluate((node) => getComputedStyle(node).fontFamily);
  assert(
    /(^|[\s,])serif\b/.test(font) && !/sans-serif/.test(font),
    `the greeting is set in ${font}`,
  );
  // The page is a rounded sheet with a margin around it.
  const isInset = await heading.evaluate((node) => {
    for (let at: Element | null = node; at; at = at.parentElement) {
      const { borderTopRightRadius, overflow } = getComputedStyle(at);
      const { top, right, bottom } = at.getBoundingClientRect();
      if (parseFloat(borderTopRightRadius) >= 6 && overflow !== "visible") {
        return top > 0 && right < innerWidth && bottom < innerHeight;
      }
    }
    return false;
  });
  assert(isInset, "the page is not an inset sheet");
});
