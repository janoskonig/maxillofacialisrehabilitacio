'use client';

import { useId, useState } from 'react';

const fold = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

export function OncologyLookup({
  name, title, value = '', groups, onChange, required = false,
}: {
  name?: string;
  title: string;
  value?: string;
  groups: Record<string, string[]>;
  onChange: (value: string) => void;
  required?: boolean;
}) {
  const uid = useId();
  const id = name ? 'input-' + name : uid + '-input';
  const [open, setOpen] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const query = fold(value);
  const matches = Object.entries(groups)
    .map(([group, items]) => ({ group, items: items.filter((item) => fold(group + ' ' + item).includes(query)) }))
    .filter(({ items }) => items.length);
  const items = matches.flatMap((group) => group.items);
  const expanded = open && items.length > 0;
  function select(item: string) {
    onChange(item);
    setCursor(-1);
    setOpen(false);
  }
  function highlight(index: number) {
    setOpen(true);
    setCursor(index);
    document.getElementById(uid + '-' + index)?.scrollIntoView?.({ block: 'nearest' });
  }
  return (
    <div id={name && 'guide-' + name} className="relative min-w-0 scroll-mt-32 space-y-1">
      <label htmlFor={id} className="block text-sm font-semibold">
        {title}{required && <span className="text-teal-700"> *</span>}
      </label>
      <input
        id={id}
        role="combobox"
        aria-label={title}
        aria-required={required}
        aria-autocomplete="list"
        aria-controls={uid}
        aria-expanded={expanded}
        aria-activedescendant={expanded && items[cursor] ? uid + '-' + cursor : undefined}
        autoComplete="off"
        className="form-input"
        placeholder="Keresés vagy szabad szöveg"
        value={value}
        onFocus={() => { setOpen(true); setCursor(-1); }}
        onClick={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onChange={(e) => { setCursor(-1); setOpen(true); onChange(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault();
            e.stopPropagation();
            setOpen(false);
            setCursor(-1);
          } else if (items.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            highlight(e.key === 'ArrowDown' ? (cursor + 1) % items.length : cursor <= 0 ? items.length - 1 : cursor - 1);
          } else if (expanded && e.key === 'Enter' && items[cursor]) {
            e.preventDefault();
            select(items[cursor]);
          }
        }}
      />
      {expanded && (
        <div
          id={uid}
          role="listbox"
          aria-label={title + ' javaslatok'}
          className="absolute left-0 right-0 z-30 max-h-56 overflow-y-auto overscroll-contain rounded-lg border bg-white py-1 shadow-lg dark:border-slate-600 dark:bg-slate-900"
          onMouseDown={(e) => e.preventDefault()}
        >
          {matches.map(({ group, items: terms }) => (
            <div key={group} role="group" aria-label={group}>
              <div className="px-3 py-1.5 text-xs font-semibold text-slate-600 dark:text-slate-300">{group}</div>
              {terms.map((term) => (
                <div
                  role="option"
                  key={term}
                  id={uid + '-' + items.indexOf(term)}
                  aria-selected={items[cursor] === term}
                  className="cursor-pointer break-words px-3 py-2 text-sm hover:bg-teal-50 aria-selected:bg-teal-100 dark:hover:bg-teal-950 dark:aria-selected:bg-teal-800"
                  onClick={() => select(term)}
                >
                  {term}
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
