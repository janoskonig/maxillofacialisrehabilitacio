import type { HabitAnswers } from '@/lib/portal-habits';

export function HabitSummary({ answers }: { answers: HabitAnswers }) {
  return (
    <dl className="space-y-1 break-words py-2 text-sm">
      {answers.dohanyzasSzam && (
        <div>
          <dt className="font-medium">Dohányzás</dt>
          <dd>{answers.dohanyzasSzam}</dd>
        </div>
      )}
      {answers.alkoholfogyasztas && (
        <div>
          <dt className="font-medium">Alkoholfogyasztás</dt>
          <dd>{answers.alkoholfogyasztas}</dd>
        </div>
      )}
      {(['felso', 'also'] as const).map((jaw) => {
        const rating = answers[`${jaw}FogpotlasElegedett`];
        const problem = answers[`${jaw}FogpotlasProblema`];
        if (rating == null && !problem) return null;
        return (
          <div key={jaw}>
            <dt className="font-medium">{jaw === 'felso' ? 'Felső' : 'Alsó'} fogpótlás</dt>
            <dd>
              {[rating == null ? null : rating ? 'Elégedett' : 'Nem elégedett', problem]
                .filter(Boolean)
                .join(' · ')}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
