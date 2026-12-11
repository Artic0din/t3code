import { initializeGT } from "gt-react";

import { loadWorkspaceTranslations } from "../workspaceDashboard/loadWorkspaceTranslations";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "./locales";

// English is the source text, so it never loads a chunk.
async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  const [module, workspace]: [{ default: Record<string, unknown> }, Record<string, unknown>] =
    await Promise.all([import(`./translations/${locale}.json`), loadWorkspaceTranslations(locale)]);
  return { ...module.default, ...workspace };
}

/** Sets up GT's singletons. `<I18nProvider>` names the locale and GT loads its catalog. */
export function initializeI18n(): void {
  initializeGT({
    defaultLocale: DEFAULT_LOCALE,
    locales: [...SUPPORTED_LOCALES],
    loadTranslations,
  });
}
