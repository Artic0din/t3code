export async function loadWorkspaceTranslations(locale: string): Promise<Record<string, unknown>> {
  const catalog: { default: Record<string, unknown> } = await import(
    `./translations/${locale}.json`
  );
  return catalog.default;
}
