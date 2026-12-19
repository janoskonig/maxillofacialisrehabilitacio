'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { getCurrentUser } from '@/lib/auth';
import { patientPanelHref } from '@/lib/patient-navigation';

/** Keep old bookmarks and their anchors working. Restricted staff retain their original viewers. */
export function LegacyPatientRoute({panel, children}: {
  panel: 'episodes' | 'exam' | 'care';
  children: ReactNode;
}) {
  const {id} = useParams<{id: string}>();
  const router = useRouter();
  const search = useSearchParams().toString();
  const [standalone, setStandalone] = useState(false);
  useEffect(() => {
    let cancelled = false;
    getCurrentUser().then(user => {
      if (cancelled) return;
      if (!user) return router.replace('/login');
      if (user.restrictedView || !['admin', 'fogpótlástanász', 'beutalo_orvos'].includes(user.role)) {
        setStandalone(true);
        return;
      }
      const params = new URLSearchParams(search);
      // The old "edit" switch on an episode refers to the clinical plan.
      if (panel === 'episodes' && params.get('edit') === '1') params.set('editPlan', '1');
      params.delete('edit');
      router.replace(patientPanelHref(id, panel, Object.fromEntries(params), window.location.hash));
    }).catch(() => { if (!cancelled) router.replace('/login'); });
    return () => { cancelled = true; };
  }, [id, search, router, panel]);
  return standalone ? <>{children}</> : <p role="status" className="p-5">Betegkarton megnyitása…</p>;
}
