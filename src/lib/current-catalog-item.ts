export function currentCatalogItem<T extends { id: string; archived?: boolean }>(
  selection: T | null,
  catalog: readonly T[],
  confirmed: boolean,
  includeArchived = false
): T | null {
  if (!selection || !confirmed) return null;
  return catalog.find((item) => item.id === selection.id && (includeArchived || !item.archived)) ?? null;
}
