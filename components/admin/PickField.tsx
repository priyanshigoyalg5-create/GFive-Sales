'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, Plus, Check } from 'lucide-react';

/**
 * Type-or-pick field: tap to open a scrolling list, type to filter, tap to choose.
 * When the typed text is not in the list, "+ Add" saves it for next time.
 */
export default function PickField({
  value,
  onChange,
  options,
  onAdd,
  placeholder,
  invalid,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  onAdd?: (v: string) => void | Promise<void>;
  placeholder?: string;
  invalid?: boolean;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent | TouchEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', off);
    document.addEventListener('touchstart', off);
    return () => {
      document.removeEventListener('mousedown', off);
      document.removeEventListener('touchstart', off);
    };
  }, [open]);
  const list = useMemo(() => {
    const t = q.trim().toLowerCase();
    return t ? options.filter((o) => o.toLowerCase().includes(t)) : options;
  }, [options, q]);
  const typed = q.trim().replace(/\s+/g, ' ');
  const exists = options.some((o) => o.toLowerCase() === typed.toLowerCase());
  const pick = (v: string) => {
    onChange(v);
    setQ('');
    setOpen(false);
  };

  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        className={`input flex items-center justify-between text-left ${invalid ? '!border-red-600' : ''}`}
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={label}
      >
        <span className={value ? '' : 'text-muted/60'}>{value || placeholder || 'Choose…'}</span>
        <ChevronDown size={16} className="shrink-0 text-muted" />
      </button>
      {open && (
        <div className="absolute left-0 right-0 z-30 mt-1 rounded-xl border border-line bg-white p-2 shadow-lift">
          <input
            autoFocus
            className="input h-10"
            placeholder="Type to search or add new"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (list[0] && (!typed || exists)) pick(exists ? options.find((o) => o.toLowerCase() === typed.toLowerCase())! : list[0]);
                else if (typed) {
                  onAdd?.(typed);
                  pick(typed);
                }
              }
              if (e.key === 'Escape') setOpen(false);
            }}
          />
          <ul role="listbox" className="mt-1 max-h-60 overflow-y-auto">
            {typed && !exists && (
              <li>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left font-medium text-leaf-800 hover:bg-leaf-50"
                  onClick={() => {
                    onAdd?.(typed);
                    pick(typed);
                  }}
                >
                  <Plus size={15} /> Add “{typed}”
                </button>
              </li>
            )}
            {list.map((o) => (
              <li key={o}>
                <button
                  type="button"
                  role="option"
                  aria-selected={o === value}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left hover:bg-leaf-50 ${o === value ? 'bg-leaf-50 text-leaf-800' : ''}`}
                  onClick={() => pick(o)}
                >
                  {o} {o === value && <Check size={15} />}
                </button>
              </li>
            ))}
            {!list.length && !typed && <li className="px-3 py-2 text-sm text-muted">Nothing saved yet — type to add.</li>}
          </ul>
          {value && (
            <button type="button" className="mt-1 w-full rounded-lg px-3 py-1.5 text-left text-xs text-muted hover:bg-sand" onClick={() => pick('')}>
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}
