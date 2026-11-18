'use client';

import { useEffect, useState } from 'react';
import { arrayUnion, doc, onSnapshot, setDoc } from 'firebase/firestore';
import { db } from './firebase';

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
