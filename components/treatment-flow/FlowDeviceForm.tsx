'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ClinicalEntryForm } from '@/components/prosthesis-lifecycle/ClinicalEntryForm';
import { useStaffUser } from '@/contexts/StaffUserContext';
import { useToast } from '@/contexts/ToastContext';
import { useRemoteData } from '@/hooks/useRemoteData';
import { useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { repairStatus } from '@/lib/prosthesis-lifecycle/closure';
import { canPlanDevices, editablePhase, plannerTarget, type FlowDeviceAction } from '@/lib/prosthesis-lifecycle/flow';
import type { ClinicalWorkspace } from '@/lib/prosthesis-lifecycle/service';

export { isFlowDeviceAction } from '@/lib/prosthesis-lifecycle/flow';

interface Props {
  patientId: string;
  episodeId?: string;
  action: FlowDeviceAction;
  searchParams: Record<string, string | undefined>;
  onClose: () => void;
}

function prepare(data: ClinicalWorkspace, { episodeId, action, searchParams }: Props) {
  const { prosthesisId, repairCaseId, workPhaseId } = searchParams;
  const episodes = data.episodes.filter(e => e.id === episodeId && e.status === 'open');
  const standalone = !episodeId && (action === 'repair' || action === 'remake') && !data.episodes.some(e => e.status === 'open');
  if ((!episodes.length && !standalone) || (searchParams.episodeId && searchParams.episodeId !== episodeId)) return;
  if (workPhaseId && action !== 'work') return;
  const phase = workPhaseId ? data.work.find(w => w.id === workPhaseId && w.episode_id === episodeId) : undefined;
  if (workPhaseId && (!phase || !editablePhase(phase))) return;
  if (phase && repairCaseId && phase.repair_case_id !== repairCaseId) return;

  const repairId = repairCaseId || phase?.repair_case_id;
  const repair = repairId ? data.repairs.find(r => r.id === repairId && r.episode_id === episodeId) : undefined;
  if (repairId && (!repair || !repairStatus(repair, data).editable ||
    (action !== 'work' && action !== 'remake') || (prosthesisId && repair.prosthesis_id !== prosthesisId))) return;
  const deviceId = prosthesisId || repair?.prosthesis_id;
  const prostheses = data.prostheses.filter(p => {
    if (action === 'set_goal' || (action === 'work' && !repair)) return p.episode_id === episodeId && p.origin === 'local';
    if (action === 'repair') return !!p.delivery_date;
    if (repair) return p.id === repair.prosthesis_id;
    return true;
  });
  if (deviceId && !prostheses.some(p => p.id === deviceId)) return;
  if (!prostheses.length && (action === 'repair' || action === 'remake' || action === 'set_goal')) return;

  const initial = {
    action, episodeId: episodeId ?? null,
    ...(action === 'register' && { episodeMode: 'existing', origin: 'local' }),
    ...(repairId && { repairCaseId: repairId }),
    ...(deviceId && { prosthesisId: deviceId, prosthesisIds: [deviceId] }),
    ...(phase && { workPhaseId: phase.id, label: phase.custom_label || phase.work_phase_code,
      scope: phase.clinical_scope === 'episode' ? 'episode' : 'prosthesis',
      prosthesisIds: phase.prosthesis_ids, requiresPhaseIds: phase.requires_phase_ids }),
  };
  return { data: { ...data, episodes, prostheses }, initial };
}

export function FlowDeviceForm(props: Props) {
  const { patientId, episodeId, action, searchParams: { prosthesisId, repairCaseId, workPhaseId } } = props;
  return <Entry key={JSON.stringify([patientId, episodeId, action, prosthesisId, repairCaseId, workPhaseId])} {...props} />;
}

function Entry(props: Props) {
  const { patientId, episodeId, action, onClose } = props;
  const router = useRouter();
  const { confirm, showToast } = useToast();
  const staff = useStaffUser();
  const allowed = canPlanDevices(staff);
  const url = '/api/patients/' + encodeURIComponent(patientId) + '/prosthesis-lifecycle';
  const workspace = useRemoteData<ClinicalWorkspace>(allowed ? url : null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useUnsavedNavigation({ dirty, saving, navigate: href => router.push(href) });

  async function close() {
    if (pending.current || (dirty && !await confirm('Elveted a nem mentett módosításokat?'))) return;
    setDirty(false);
    onClose();
  }

  async function save(body: unknown) {
    if (!allowed || pending.current || !body || typeof body !== 'object') return;
    const command = body as { action?: string; episodeId?: string | null; workPhaseId?: string };
    if (command.action !== action || (command.episodeId ?? null) !== (episodeId ?? null) ||
        command.workPhaseId !== props.searchParams.workPhaseId) {
      setError('A művelet nem ehhez a kezeléshez tartozik.');
      return;
    }
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const response = await fetch(url, { method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json();
      if (!response.ok || !result?.id) throw new Error(typeof result.error === 'string' ? result.error : 'A mentés nem sikerült.');
      if (!mounted.current) return;
      setDirty(false);
      const target = result.episodeId ?? episodeId;
      window.dispatchEvent(new CustomEvent('treatment-flow:changed', { detail: { patientId, episodeId: target } }));
      showToast('A kezelés adatait elmentettük.', 'success');
      const href = plannerTarget(patientId, target, { section: 'clinical' });
      if (window.location.pathname + window.location.search === href) router.refresh();
      else router.replace(href);
    } catch (e) {
      pending.current = false;
      setSaving(false);
      setError(e instanceof Error ? e.message : 'A mentés nem sikerült.');
    }
  }

  const prepared = workspace.data && prepare(workspace.data, props);
  if (allowed && prepared) return <>
    {error && <p role="alert" className="card text-red-700">{error}</p>}
    <ClinicalEntryForm {...prepared} lockWork onDirtyChange={setDirty} busy={saving} onSave={save} onCancel={() => void close()} />
  </>;
  if (allowed && workspace.status === 'loading') return <p role="status">Fogpótlások betöltése…</p>;
  return <div role="alert" className="card space-y-3">
    <p>{!allowed ? 'Nincs jogosultságod a kezelési terv módosításához.' :
      workspace.status === 'error' ? 'A fogpótlások adatai nem tölthetők be.' :
        'A kiválasztott kezelés, fogpótlás vagy munkafázis nem található vagy nem módosítható.'}</p>
    {allowed && <button type="button" className="btn-secondary mr-2" onClick={workspace.retry}>Újrapróbálás</button>}
    <button type="button" className="btn-secondary" onClick={onClose}>Vissza a kezeléstervezőhöz</button>
  </div>;
}
