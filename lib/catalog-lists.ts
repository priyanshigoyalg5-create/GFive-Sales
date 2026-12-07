'use client';

import { useEffect, useState } from 'react';
import { arrayUnion, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from './firebase';
import { CATEGORIES, slugCategory } from './categories';

/** Shared pick-lists for the Add-design form (fabric names, work types, extra categories): catalogLists/{kind}.items */
export type ListKind = 'fabrics' | 'works' | 'categories';

export function useCatalogList(kind: ListKind) {
  const [items, setItems] = useState<string[]>([]);
  useEffect(
    () =>
      onSnapshot(
        doc(db, 'catalogLists', kind),
        (d) => setItems(((d.data()?.items as string[]) || []).filter(Boolean)),
        () => setItems([]),
      ),
    [kind],
  );
  const add = async (v: string) => {
    const t = v.trim().replace(/\s+/g, ' ');
    if (!t) return;
    setItems((x) => (x.some((y) => y.toLowerCase() === t.toLowerCase()) ? x : [...x, t]));
    await setDoc(doc(db, 'catalogLists', kind), { items: arrayUnion(t) }, { merge: true }).catch(() => {});
  };
  return { items, add };
}

/** Case-insensitive unique + sorted. */
export function uniqSorted(...lists: (string | undefined | null)[][]): string[] {
  const m = new Map<string, string>();
  lists.flat().forEach((v) => {
    const t = String(v || '').trim().replace(/\s+/g, ' ');
    if (t && !m.has(t.toLowerCase())) m.set(t.toLowerCase(), t);
  });
  return [...m.values()].sort((a, b) => a.localeCompare(b));
}

/** The 4 fixed design categories + the ones added from the Add-design form. */
export function useCategories(): { id: string; name: string }[] {
  const { items } = useCatalogList('categories');
  const out: { id: string; name: string }[] = CATEGORIES.map((c) => ({ id: c.id as string, name: c.name as string }));
  items.forEach((n) => {
    const id = slugCategory(n);
    if (id && !out.some((c) => c.id === id || c.name.toLowerCase() === n.toLowerCase())) out.push({ id, name: n });
  });
  return out;
}
