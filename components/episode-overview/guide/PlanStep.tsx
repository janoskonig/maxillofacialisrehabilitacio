'use client';
import { planSummary, type Guide } from '@/lib/episode-clinical/guide';
import { type GuidedContext, decide } from '@/lib/episode-clinical/guide-data';
import { secondaryButton } from '@/components/prosthesis-lifecycle/WorkflowForm';

export function PlanStep({ g, ctx, update }: { g: Guide; ctx: GuidedContext; update: (x: Guide) => void }) {
  function change(delta: Partial<Guide>) {
    const next = { ...g, ...delta };
    if (g.copies.plan && (delta.steps || delta.plan !== undefined)) {
      next.copies = {
        ...g.copies,
        plan: { ...g.copies.plan, decision: next.steps.length || next.plan ? 'changed' : 'skipped' },
      };
      next.planAccepted = false;
    }
    update(next);
  }
  function device(value: string | null, onChange: (v: string | null) => void) {
    return (
      <label className="block text-sm">
        Kapcsolódó pótlás
        <select
          className="form-input mt-1"
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value || null)}
        >
          <option value="">Közös vagy önálló lépés</option>
          {ctx.devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label} · {d.jaw === 'felso' ? 'felső' : d.jaw === 'also' ? 'alsó' : d.jaw} ·{' '}
              {d.id.slice(0, 6)}
            </option>
          ))}
        </select>
      </label>
    );
  }
  return (
    <div className="space-y-5">
      <div id="guide-plan" className="space-y-3">
        <label className="block font-semibold">
          Közös kezelési terv
          <textarea
            className="form-input mt-2"
            rows={3}
            maxLength={20000}
            value={g.plan}
            placeholder="Röviden írd le a célt, vagy adj meg tervezett lépéseket."
            onChange={(e) => change({ plan: e.target.value })}
          />
        </label>
        {g.steps.map((s, i) => {
          const edit = (delta: Partial<typeof s>) =>
            change({ steps: g.steps.map((x) => (s.id === x.id ? { ...x, ...delta } : x)) });
          return (
            <fieldset key={s.id} className="grid min-w-0 gap-3 rounded-xl border p-3 sm:grid-cols-2">
              <legend className="px-2 text-sm font-semibold">Tervezett lépés · {i + 1}</legend>
              <label className="text-sm">
                Ellátás
                <input
                  className="form-input mt-1"
                  value={s.label}
                  onChange={(e) => edit({ label: e.target.value })}
                />
              </label>
              {device(s.prosthesisId, (prosthesisId) => edit({ prosthesisId }))}
              <label className="text-sm">
                Foghely
                <input
                  className="form-input mt-1"
                  maxLength={16}
                  value={s.tooth}
                  onChange={(e) => edit({ tooth: e.target.value })}
                />
              </label>
              <label className="text-sm">
                Várakozás (nap)
                <input
                  type="number"
                  min={0}
                  step={1}
                  className="form-input mt-1"
                  value={s.wait}
                  onChange={(e) => edit({ wait: e.target.value })}
                />
              </label>
              <button
                type="button"
                className="justify-self-start text-sm text-red-700 underline"
                onClick={() => change({ steps: g.steps.filter((x) => x.id !== s.id) })}
              >
                Lépés kivétele
              </button>
            </fieldset>
          );
        })}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={secondaryButton}
            onClick={() =>
              change({
                steps: [
                  ...g.steps,
                  { id: crypto.randomUUID(), label: '', tooth: '', wait: '', prosthesisId: null },
                ],
              })
            }
          >
            ＋ Tervezett lépés
          </button>
          {planSummary(g) && (
            <button
              type="button"
              className={secondaryButton}
              onClick={() => change({ plan: [g.plan, planSummary(g)].filter(Boolean).join('\n') })}
            >
              Lépések beillesztése a szövegbe
            </button>
          )}
        </div>
        {g.copies.plan && g.copies.plan.decision !== 'skipped' && (
          <label className="flex gap-2 rounded-xl bg-teal-50 p-3 text-teal-950">
            <input
              type="checkbox"
              checked={g.planAccepted}
              onChange={(e) =>
                update({
                  ...decide(
                    g,
                    'plan',
                    g.copies.plan.decision === 'changed'
                      ? 'changed'
                      : e.target.checked
                        ? 'confirmed'
                        : 'pending',
                  ),
                  planAccepted: e.target.checked,
                })
              }
            />
            Az átemelt tervet a mai vizsgálat alapján jóváhagyom.
          </label>
        )}
        <p className="text-sm text-slate-500">
          A pótlások és a javítási célok az epizód tervénél kezelhetők. Az időpontokat a Treatment Flow nézetben foglalhatod le.
        </p>
        {g.supersedesReviewId && (
          <p className="text-sm">A lelet javítása megőrzi az epizód aktuális kezelési tervét.</p>
        )}
      </div>
      <div id="guide-interventions" className="space-y-3 border-t pt-4">
        <h4 className="font-semibold">
          Ezen a viziten elvégzett beavatkozások {g.kind === 'treatment' && ' *'}
        </h4>
        {g.interventions.map((s, i) => {
          const edit = (delta: Partial<typeof s>) =>
            change({ interventions: g.interventions.map((x) => (s.id === x.id ? { ...x, ...delta } : x)) });
          return (
            <fieldset key={s.id} className="grid min-w-0 gap-3 rounded-xl border p-3 sm:grid-cols-2">
              <legend className="px-2 text-sm">{i + 1}. beavatkozás</legend>
              {device(s.prosthesisId, (prosthesisId) => edit({ prosthesisId }))}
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
    </div>
  );
}
