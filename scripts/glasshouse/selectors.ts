// Where things are on the screen, by role and text. A builder who renames something changes it
// here, and only here.
import type { Locator, Page } from "playwright-core";

export const escape = (text: string) => text.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);

/** The whole left sidebar. */
export const sidebar = (page: Page) => page.locator("[data-sidebar=sidebar]").first();
export const sidebarFooter = (page: Page) => sidebar(page).locator("[data-sidebar=footer]");
export const workspaceNav = (page: Page) => page.getByRole("navigation", { name: "Workspace" });
export const main = (page: Page) => page.getByRole("main");

/** A collapsible part of the sidebar: "Needs me" or "Spaces". */
export const sidebarSection = (page: Page, name: string) =>
  sidebar(page)
    .getByRole("group")
    .filter({ hasText: new RegExp(`^\\s*${escape(name)}`) })
    .first();

/** One item of the sidebar's Needs me list. */
export const needsMeItem = (page: Page, title: string) =>
  sidebarSection(page, "Needs me").getByRole("link").filter({ hasText: title });

/** A Space's row in the sidebar, or in one of the owner's groups there. */
export const spaceRow = (page: Page, name: string, group?: string) => {
  const section = sidebarSection(page, "Spaces");
  return (group ? section.getByRole("list", { name: group, exact: true }) : section).getByRole(
    "link",
    { name: new RegExp(`^${escape(name)}\\b`) },
  );
};

/** A chat's row in the sidebar's Recents, whose name starts with the chat's title. */
export const recentRow = (page: Page, title: string) => {
  const name = new RegExp(`^${escape(title)}(,|$)`);
  return sidebar(page).getByRole("button", { name }).or(sidebar(page).getByRole("link", { name }));
};

/** A card that waits on me, on Home or in a Space. */
export const card = (page: Page, title: string) =>
  main(page)
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: title, exact: true }) });

/** The composer of Home or of a Space. */
export const composer = (page: Page) => main(page).getByRole("textbox", { name: /^Ask / });
export const composerForm = (page: Page): Locator =>
  main(page)
    .locator("form")
    .filter({ has: page.getByRole("textbox", { name: /^Ask / }) });

/** The composer of a T3 chat. */
export const chatComposer = (page: Page) => page.locator('[data-testid="composer-editor"]');

export const spaceTab = (page: Page, name: string) =>
  main(page)
    .getByRole("navigation", { name: "Space sections" })
    .getByRole("button", { name: new RegExp(escape(name)) });

export const pulseTab = (page: Page, name: string) =>
  main(page)
    .getByRole("navigation", { name: "Pulse sections" })
    .getByRole("button", { name: new RegExp(escape(name)) });

/** The titles of the cards that wait on me, from the top. */
export const cardTitles = (page: Page) =>
  main(page).getByRole("article").getByRole("heading", { level: 3 }).allInnerTexts();

/** The names of everything to click inside `locator`, from the top. */
export const controlNames = (locator: Locator) =>
  locator
    .locator("a, button")
    .evaluateAll((nodes) =>
      (nodes as HTMLElement[])
        .filter((node) => node.checkVisibility())
        .map((node) => (node.getAttribute("aria-label") ?? node.innerText).trim()),
    );

/** The colour a person sees behind `locator`, as red, green and blue. */
export const background = (locator: Locator): Promise<[number, number, number]> =>
  locator.first().evaluate((start) => {
    const context = document.createElement("canvas").getContext("2d")!;
    for (let node: Element | null = start; node; node = node.parentElement) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = getComputedStyle(node).backgroundColor;
      context.fillRect(0, 0, 1, 1);
      const [red = 0, green = 0, blue = 0, alpha = 0] = context.getImageData(0, 0, 1, 1).data;
      if (alpha === 255) return [red, green, blue];
    }
    return [255, 255, 255];
  });

/** Whether anything inside `locator` that says `text` is crossed out. */
export const isStruck = (locator: Locator, text: string) =>
  locator.evaluateAll(
    (roots, wanted) =>
      roots.some((root) =>
        [...root.querySelectorAll("*")].some((node) => {
          if (node.textContent?.trim() !== wanted) return false;
          for (let at: Element | null = node; at && at !== root; at = at.parentElement) {
            if (getComputedStyle(at).textDecorationLine.includes("line-through")) return true;
          }
          return false;
        }),
      ),
    text,
  );
