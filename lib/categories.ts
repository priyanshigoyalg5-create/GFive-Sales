/** Design categories (mandatory on every sample). Stored as the id. */
export const CATEGORIES = [
  { id: 'tyohaar', name: 'Tyohaar' },
  { id: 'rozana', name: 'Rozana' },
  { id: 'maharani', name: 'Maharani' },
  { id: 'shudh', name: 'Shudh' },
] as const;

export type CategoryId = (typeof CATEGORIES)[number]['id'];

const LEGACY: Record<string, CategoryId> = { tyohar: 'tyohaar' };

/** Category id → kept as-is for the 4 fixed ones; a category added from the form is stored as its slug. */
export function slugCategory(name: string): string {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
}

export function normCategory(v?: string | null): string {
  const k = String(v || '').trim().toLowerCase();
  const id = (LEGACY[k] || k) as CategoryId;
  if (CATEGORIES.some((c) => c.id === id)) return id;
  // custom category added from the Add-design form (slug)
  return /^[a-z0-9][a-z0-9-]{1,29}$/.test(k) ? k : '';
}

export function categoryName(v?: string | null): string {
  const id = normCategory(v);
  const fixed = CATEGORIES.find((c) => c.id === id)?.name;
  if (fixed) return fixed;
  return id ? id.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') : '';
}
