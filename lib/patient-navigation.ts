export type PatientPanel = 'overview' | 'profile' | 'messages' | 'documents' | 'exam' | 'episodes' | 'care';

/** A single chart route keeps appointment, episode and selected report explicit. */
export function patientPanelHref(
  patientId: string,
  panel: PatientPanel,
  options: Record<string, string | null | undefined> = {},
  hash = '',
) {
  const params = new URLSearchParams();
  if (panel !== 'overview') params.set('panel', panel);
  for (const [key, value] of Object.entries(options)) {
    if (key !== 'panel' && value) params.set(key, value);
  }
  return '/patients/' + encodeURIComponent(patientId) + '/view' + (params.size ? '?' + params : '') +
    (hash ? '#' + hash.replace(/^#/, '') : '');
}
