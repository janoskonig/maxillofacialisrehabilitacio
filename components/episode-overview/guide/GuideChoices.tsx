'use client';

export function Choices({
  value,
  options,
  onChange,
  multi = false,
}: {
  value?: string;
  options: readonly string[];
  onChange: (v: string) => void;
  multi?: boolean;
}) {
  const selected = value?.split(' · ').filter(Boolean) ?? [];
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((v) => {
        const active = selected.includes(v);
        return (
          <button
            type="button"
            key={v}
            aria-pressed={active}
            className={
              'rounded-lg border px-3 py-2 text-sm ' +
              (active
                ? 'border-teal-700 bg-teal-700 text-white'
                : 'border-slate-300 hover:border-teal-600 dark:border-slate-600')
            }
            onClick={() =>
              onChange(
                multi
                  ? (active ? selected.filter((s) => s !== v) : [...selected, v]).join(' · ')
                  : active
                    ? ''
                    : v,
              )
            }
          >
            {v}
          </button>
        );
      })}
    </div>
  );
}
