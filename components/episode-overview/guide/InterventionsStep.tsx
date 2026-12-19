'use client';
import type { Guide } from '@/lib/episode-clinical/guide';
import type { GuidedContext } from '@/lib/episode-clinical/guide-data';
import { secondaryButton } from '@/components/prosthesis-lifecycle/WorkflowForm';

export function InterventionsStep({ g, devices, update }: {
  g: Guide;
  devices: GuidedContext['devices'];
  update: (x: Guide) => void;
}) {
  const change = (delta: Pick<Guide, 'interventions'>) => update({ ...g, ...delta });
  return (
    <div id="guide-interventions" className="scroll-mt-40 space-y-3">
      <p className="text-sm text-slate-600 dark:text-slate-300">
        {g.kind === 'treatment'
          ? 'Rögzíts legalább egy, ezen a viziten elvégzett beavatkozást.'
          : 'Ha a viziten történt beavatkozás, itt rögzítheted az eredményével együtt.'}
      </p>
      {g.interventions.map((s, i) => {
        const edit = (delta: Partial<typeof s>) =>
          change({ interventions: g.interventions.map((x) => (s.id === x.id ? { ...x, ...delta } : x)) });
        return (
          <fieldset key={s.id} className="grid min-w-0 gap-3 rounded-xl border p-3 sm:grid-cols-2">
            <legend className="px-2 text-sm">{i + 1}. beavatkozás</legend>
            <label className="block text-sm">
              Kapcsolódó pótlás
              <select
                className="form-input mt-1"
                value={s.prosthesisId ?? ''}
                onChange={(e) => edit({ prosthesisId: e.target.value || null })}
              >
                <option value="">Nincs megadva</option>
                {s.prosthesisId && !devices.some((d) => d.id === s.prosthesisId) && (
                  <option value={s.prosthesisId}>Korábbi pótlás · {s.prosthesisId.slice(0, 6)}</option>
                )}
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label} · {d.jaw === 'felso' ? 'felső' : d.jaw === 'also' ? 'alsó' : d.jaw} ·{' '}
                    {d.id.slice(0, 6)}
                  </option>
                ))}
              </select>
            </label>
            {(['procedure', 'result', 'note'] as const).map((k, j) => (
              <label key={k} className="text-sm">
                {['Elvégzett beavatkozás', 'Eredmény', 'Megjegyzés'][j]}
                <input
                  className="form-input mt-1"
                  value={s[k]}
                  onChange={(e) => edit({ [k]: e.target.value })}
                />
              </label>
            ))}
            <button
              type="button"
              className="justify-self-start text-sm text-red-700 underline"
              onClick={() => change({ interventions: g.interventions.filter((x) => x.id !== s.id) })}
            >
              Beavatkozás kivétele
            </button>
          </fieldset>
        );
      })}
      <button
        type="button"
        className={secondaryButton}
        onClick={() =>
          change({
            interventions: [
              ...g.interventions,
              { id: crypto.randomUUID(), procedure: '', result: '', note: '', prosthesisId: null },
            ],
          })
        }
      >
        ＋ Beavatkozás
      </button>
    </div>
  );
}
