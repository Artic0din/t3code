// H: Home.
import type { Locator } from "playwright-core";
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

async function box(locator: Locator) {
  const found = await locator.first().boundingBox();
  assert(found, "something is not on the page");
  return found;
}

const cards = (t: Tools) => find.main(t.page).getByRole("article");
const shortcuts = (t: Tools) => find.main(t.page).getByRole("list", { name: "Needs me" });
const desktop = { width: 1280, height: 640 };
const narrow = { width: 390, height: 640 };

type Bounds = Awaited<ReturnType<typeof box>>;
const withinColumn = (item: Bounds, column: Bounds) =>
  item.x >= column.x && item.x + item.width <= column.x + column.width;

async function requestViewport(card: Locator) {
  const area = await card.evaluate((node) => {
    for (let at = node.parentElement; at; at = at.parentElement) {
      if (
        ["auto", "scroll"].includes(getComputedStyle(at).overflowY) &&
        at.scrollHeight > at.clientHeight
      ) {
        const { top, bottom } = at.getBoundingClientRect();
        return { top, bottom, scrollTop: at.scrollTop };
      }
    }
    return null;
  });
  assert(area, "the requests have no scrolling area");
  return area;
}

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

appCheck("home/requests-and-shortcuts", async (t) => {
  const main = find.main(t.page);
  const { title } = t.world.threads.question;
  const card = find.card(t.page, title);
  const jump = shortcuts(t).getByRole("button", { name: title });
  for (const viewport of [desktop, narrow]) {
    await t.open();
    await t.page.setViewportSize(viewport);
    await t.see(card, "the pending question");
    await t.see(jump, "its request shortcut");
    const greeting = await box(main.getByRole("heading", { level: 1 }));
    const requests = await box(main.getByRole("region", { name: "Needs me" }));
    const first = await box(cards(t));
    const list = await box(shortcuts(t));
    assert(
      [requests, list].every(({ x, width }) => x >= 0 && x + width <= viewport.width),
      "requests or shortcuts extend beyond the window",
    );
    assert(
      requests.y >= greeting.y + greeting.height && requests.y < greeting.y + greeting.height + 100,
      "requests do not start just below the greeting",
    );
    assert(
      first.y >= requests.y && first.y < requests.y + 100 && withinColumn(first, requests),
      "the first card is not just below the Needs me heading",
    );
    if (viewport === desktop) {
      assert(
        list.x >= requests.x + requests.width &&
          list.y >= requests.y &&
          list.y < requests.y + requests.height,
        "shortcuts are not alongside the requests on the right",
      );
    } else {
      assert(
        list.y >= requests.y + requests.height && withinColumn(list, requests),
        "narrow Home does not stack shortcuts below requests",
      );
    }
    await t.click(jump, "Jump to request");
    assert(
      await card.evaluate((node) => node === document.activeElement),
      "the shortcut did not focus its request",
    );
    const target = await box(card);
    const area = await requestViewport(card);
    assert(withinColumn(target, requests), "the focused request extends beyond its column");
    assert(
      target.y >= area.top && target.y + target.height <= area.bottom,
      "the shortcut left its request out of view",
    );
  }
});

appCheck("home/running-chats", async (t) => {
  const main = find.main(t.page);
  const { working } = t.world.threads;
  const section = (name: string) =>
    main.locator("section").filter({ has: t.page.getByRole("heading", { name }) });
  const spaces = section("Active spaces");
  const running = section("Running chats").getByRole("link").filter({ hasText: working.title });
  for (const viewport of [desktop, narrow]) {
    await t.open();
    await t.page.setViewportSize(viewport);
    await t.see(
      spaces.getByRole("link").filter({ hasText: t.world.projects.cobalt.title }),
      "the running chat's Space",
    );
    await t.see(running, "the running chat");
    const list = await box(shortcuts(t));
    const active = await box(spaces);
    const chat = await box(running);
    assert(
      active.y >= list.y + list.height && chat.y >= active.y + active.height,
      "running chats do not follow shortcuts and active Spaces",
    );
    assert(
      withinColumn(active, list) && withinColumn(chat, list),
      "active Spaces or running chats are outside the shortcuts column",
    );
    await t.click(running, "the running chat");
    await t.page.waitForURL(`**${t.threadPath(working)}`);
    await t.see(find.chatComposer(t.page), "the running conversation");
  }
});

appCheck("home/composer-row", async (t) => {
  const composer = t.page.getByRole("textbox", { name: /^(New chat|Ask Friday)/ });
  const form = find.main(t.page).locator("form").filter({ has: composer });
  const attach = form.getByRole("button", { name: "Attach files" });
  const remove = form.getByRole("button", { name: "Remove plan.txt" });
  const last = cards(t).last();

  async function position(viewport: typeof desktop) {
    const row = await box(form);
    const input = await box(composer);
    const area = await requestViewport(last);
    assert(area.bottom <= row.y, "the composer overlaps requests");
    assert(
      row.y >= 0 &&
        row.y + row.height <= viewport.height &&
        row.x >= 0 &&
        row.x + row.width <= viewport.width,
      "the composer is off the screen",
    );
    assert(
      withinColumn(input, row) && input.y >= row.y && input.y + input.height <= row.y + row.height,
      "the textbox is outside the composer",
    );
    return { row, input, area };
  }

  async function scrollRequests(viewport: typeof desktop) {
    const before = await position(viewport);
    const { area } = before;
    const start = await box(last);
    const center = (area.top + area.bottom) / 2;
    await t.page.mouse.move(start.x + start.width / 2, center);
    await t.page.mouse.wheel(0, start.y + start.height / 2 - center);
    await t.eventually(async () => {
      const end = await box(last);
      return end.y < start.y && end.y >= area.top && end.y + end.height <= area.bottom;
    }, "cannot scroll the last request fully into view");
    const after = await position(viewport);
    assert(
      Math.abs(after.row.y - before.row.y) < 2 && Math.abs(after.input.y - before.input.y) < 2,
      "the composer scrolls away",
    );
    return after;
  }

  for (const viewport of [desktop, narrow]) {
    await t.open();
    await t.page.setViewportSize(viewport);
    await t.see(find.card(t.page, t.world.threads.question.title), "the pending question");
    await t.see(attach, "the + button in the empty composer");
    assert(await attach.isEnabled(), "cannot attach a file before typing");
    const empty = await scrollRequests(viewport);
    await t.page.mouse.wheel(0, -empty.area.scrollTop);
    await t.eventually(
      async () => (await requestViewport(last)).scrollTop === 0,
      "cannot scroll back to the first request",
    );
    await composer.fill("Plan my day");
    const [chooser] = await Promise.all([
      t.page.waitForEvent("filechooser"),
      t.click(attach, "the + button"),
    ]);
    await chooser.setFiles({
      name: "plan.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("Plan"),
    });
    await t.see(remove, "the attached file");
    const { row, input } = await scrollRequests(viewport);
    const attachment = await box(remove);
    assert(
      attachment.y >= input.y + input.height &&
        withinColumn(attachment, row) &&
        attachment.y + attachment.height <= row.y + row.height,
      "the attachment overlaps the draft or escapes the composer",
    );
    await t.click(remove, "Remove plan.txt");
    await t.gone(remove, "the removed attachment");
    assert((await composer.inputValue()) === "Plan my day", "the composer lost the draft");
    await composer.fill("");
  }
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

const matchesScheme = (scheme: "light" | "dark", back: number) =>
  scheme === "light" ? back > 0.85 : back < 0.2;

async function textContrast(label: Locator, background: [number, number, number]) {
  const text = await label.evaluate((node, behind) => {
    const context = document.createElement("canvas").getContext("2d")!;
    context.fillStyle = `rgb(${behind.join(",")})`;
    context.fillRect(0, 0, 1, 1);
    for (let at: Element | null = node; at; at = at.parentElement) {
      context.globalAlpha *= Number(getComputedStyle(at).opacity);
    }
    context.fillStyle = getComputedStyle(node).color;
    context.fillRect(0, 0, 1, 1);
    const [red = 0, green = 0, blue = 0] = context.getImageData(0, 0, 1, 1).data;
    return [red, green, blue] as [number, number, number];
  }, background);
  return Math.abs(lightness(text) - lightness(background));
}

appCheck("home/light-and-dark", async (t) => {
  const { atlas } = t.world.projects;
  for (const path of ["/", t.spacePath(atlas)]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await t.page.emulateMedia({ colorScheme });
      await t.open(path);
      const heading = find.main(t.page).getByRole("heading", { level: 1 });
      await t.see(heading, "a heading");
      const background = await find.background(heading);
      assert(
        matchesScheme(colorScheme, lightness(background)),
        `${path === "/" ? "Home" : "a Space"} is not ${colorScheme}`,
      );
      assert(
        (await textContrast(heading, background)) > 0.5,
        `${colorScheme} text is hard to read`,
      );
    }
  }
});

async function checkCanvas(main: Locator, heading: Locator, viewport: typeof desktop) {
  const canvas = await box(main.locator("[data-workspace-home-canvas]"));
  assert(
    canvas.y === 0 &&
      canvas.height === viewport.height &&
      canvas.x === (await box(main)).x &&
      canvas.x + canvas.width === viewport.width,
    "Home is inset from the window edges",
  );
  const size = await heading.evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  assert(size >= 24 && size <= 32, `the greeting is ${size}px`);
}

appCheck("home/system-type-and-contrast", async (t) => {
  await t.open();
  const main = find.main(t.page);
  const heading = main.getByRole("heading", { level: 1 });
  await t.see(heading, "the greeting");
  for (const viewport of [desktop, narrow]) {
    await t.page.setViewportSize(viewport);
    for (const colorScheme of ["light", "dark"] as const) {
      await t.page.emulateMedia({ colorScheme });
      await t.eventually(async () => {
        return matchesScheme(colorScheme, lightness(await find.background(heading)));
      }, `Home did not switch to ${colorScheme}`);
      await checkCanvas(main, heading, viewport);
      const [red, green, blue] = await find.background(heading);
      assert(
        red <= green && green <= blue && red < blue,
        `the canvas is not cool: ${[red, green, blue]}`,
      );
      for (const label of [heading, shortcuts(t).getByRole("button").first()]) {
        const font = await label.evaluate((node) => getComputedStyle(node).fontFamily);
        assert(
          /^(-apple-system|BlinkMacSystemFont|system-ui)(,|$)/i.test(font),
          `Home uses ${font}`,
        );
        assert(
          (await textContrast(label, await find.background(label))) > 0.5,
          `${colorScheme} Home text is hard to read`,
        );
      }
    }
  }
});
