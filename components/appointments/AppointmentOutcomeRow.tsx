'use client';

import { PreviousAppointmentTime } from '@/components/appointments/PreviousAppointmentTime';
import { useState } from 'react';
import Link from 'next/link';
import { AlertCircle, RotateCcw, ArrowRight, CheckCircle2, ChevronDown, Clock } from 'lucide-react';
import { OutcomeCorrection } from './OutcomeCorrection';
import { isAppointmentStatus } from '@/lib/appointment-status';
import { APPOINTMENT_TYPE_OPTIONS, isAppointmentType } from '@/lib/appointment-constants';
import { getAppointmentStatusDisplay } from '@/lib/appointment-status-display';
import { appointmentChartHref, calendarVisitHref, visitLabel, visitTime } from '@/lib/appointment-navigation';
import { Badge } from '@/components/ui/Badge';
import type { AppointmentOutcomesController, OutcomeAppointment } from '@/hooks/useAppointmentOutcomes';

interface Props {
  appointment: OutcomeAppointment;
  c: AppointmentOutcomesController;
  highlighted?: boolean;
  canEdit?: boolean;
  now: number;
}

export function AppointmentOutcomeRow({ appointment, c, highlighted, canEdit, now }: Props) {
  const [expanded, setExpanded] = useState(false);
  const display = getAppointmentStatusDisplay(appointment.appointmentStatus, appointment.isLate);
  const isEditing = c.editingId === appointment.id;
  const isRetrying = c.retryingId === appointment.id;
  const isPlanStep = !!(appointment.episodeId && appointment.stepCode);
  const unsuccessful = appointment.appointmentStatus === 'unsuccessful';
  const correction = appointment.appointmentStatus === 'completed' && c.statusForm.appointmentStatus !== 'completed';
  const stageNotice = c.stageNotices[appointment.id];
  const stageOptions = appointment.stageOptions ?? [];
  const { from, until, start, end } = visitTime(appointment);
  const name = appointment.patientName || 'Név nélküli beteg';
  const active = isEditing || isRetrying;
  const otherEdit = Boolean(c.editingId || c.retryingId) && !active;
  const open = expanded || active;
  const pending = display.key === 'pending';
  const past = appointment.timePrecision !== 'day' && end < now;
  const ongoing = appointment.timePrecision !== 'day' && start <= now && end > now;
  const StatusIcon = display.Icon || (past ? AlertCircle : Clock);
  const status = pending ? (past ? 'Lezárandó' : ongoing ? 'Most' : 'Foglalt') : display.key === 'completed' ? 'Ellátva' : display.label;
  const detail = [appointment.dentistName || appointment.dentistEmail, appointment.teremszam && appointment.teremszam + '. terem'].filter(Boolean).join(' · ');
  const action = 'btn-secondary px-3 text-sm';
  return (
    <li className={`px-3 sm:px-5 py-3 [overflow-wrap:anywhere] ${highlighted ? 'bg-[#e7f6f1] dark:bg-teal-950/60 shadow-[inset_3px_0_#00796c]' : ''}`}>
      <div className="grid grid-cols-[3.1rem_minmax(0,1fr)] sm:grid-cols-[4rem_minmax(0,1fr)_auto] items-start gap-x-2">
        <Link prefetch={false} href={calendarVisitHref(appointment)} className="group min-h-11 tabular-nums font-semibold pt-0.5">
          {appointment.timePrecision !== 'day' && (
            <PreviousAppointmentTime compact previousStartTime={appointment.previousStartTime} startTime={appointment.startTime} />
          )}
          <span className="group-hover:underline">{from}</span>
          {until && <span className="block font-normal text-sm text-slate-600 dark:text-slate-300"><span className="sr-only"> – </span>{until}</span>}
          <span className="sr-only"> megnyitása a naptárban</span>
        </Link>
        <Link prefetch={false} href={appointmentChartHref(appointment)} className="min-h-11 flex min-w-0 items-start gap-3 group">
          <span aria-hidden className="hidden xl:flex shrink-0 items-center justify-center w-10 h-10 rounded-full bg-slate-100 dark:bg-slate-700 font-semibold text-sm">{name.split(/\s+/).slice(0, 2).map(part => part[0]).join('')}</span>
          <div className="min-w-0">
            <span className="block font-semibold group-hover:underline">{name}</span>
            <span className="block text-sm text-slate-600 dark:text-slate-300">{visitLabel(appointment)}
              {appointment.attemptNumber && appointment.attemptNumber > 1 ? ' · ' + appointment.attemptNumber + '. próba' : ''}
            </span>
            {detail && <span className="block text-sm text-slate-600 dark:text-slate-300">{detail}</span>}
          </div>
        </Link>
        <button type="button" className="col-span-2 sm:col-span-1 sm:col-start-3 min-h-11 flex flex-wrap items-center justify-between gap-1 sm:gap-3 rounded-lg sm:px-2 hover:bg-slate-100 dark:hover:bg-slate-800" disabled={active}
          aria-expanded={open} aria-label={`${name} · ${from} · ${canEdit ? 'Kimenetel és részletek' : 'Részletek'} · ${status}`} onClick={() => setExpanded(!expanded)}>
          <Badge tone={pending && past ? 'warning' : display.tone} className="inline-flex items-center gap-1"><StatusIcon size={13} aria-hidden />{status}</Badge>
          <span className="inline-flex items-center gap-1 text-sm font-medium text-medical-primary">
            {canEdit && pending ? 'Kimenetel' : 'Részletek'}
            <ChevronDown className={open ? 'rotate-180' : ''} size={17} />
          </span>
        </button>
      </div>
      {!active && stageNotice && <p role={stageNotice.skipped ? 'alert' : 'status'} className={`mt-2 flex items-center gap-2 text-sm font-medium ${stageNotice.skipped ? 'text-amber-900 dark:text-amber-200' : 'text-emerald-800 dark:text-emerald-200'}`}>
        {stageNotice.skipped ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
        {stageNotice.skipped && <span className="sr-only">A stádium nem változott.</span>}{stageNotice.message}
        {stageNotice.skipped && (
          <Link className="underline" href={appointmentChartHref(appointment)}>
            {appointment.episodeId ? 'Epizód megnyitása' : 'Betegkarton megnyitása'}
          </Link>
        )}
      </p>}
      {canEdit && !active && !otherEdit && appointment.canRebook !== false && appointment.rebookNeeded && <div className="mt-2 flex items-center justify-between flex-wrap gap-2 text-sm text-amber-900 dark:text-amber-200">
        Új időpont szükséges
        <button type="button" className="btn-secondary inline-flex items-center gap-2" title="Új időpont foglalása ehhez a lépéshez" onClick={e => c.rebook(appointment,e)}>Újrafoglalás <ArrowRight size={16} /></button>
      </div>}
      {open && !active && <div className="pt-3 space-y-2 text-sm">
        {appointment.cim && <p>{appointment.cim}</p>}
        {appointment.completionNotes && <p className="whitespace-pre-wrap">{appointment.completionNotes}</p>}
        <Link className="inline-flex items-center gap-2 min-h-11 underline text-medical-primary" href={appointmentChartHref(appointment)}>Betegkarton megnyitása <ArrowRight size={16} /></Link>
        {canEdit && otherEdit && <p>Előbb fejezze be a másik időpont szerkesztését.</p>}
        {canEdit && !otherEdit && <div className="flex flex-wrap gap-2">
          {!appointment.appointmentStatus && <>
            <button type="button" className="btn-primary px-3" onClick={() => c.quickStatus(appointment.id, 'completed')}>Teljesült</button>
            {isPlanStep && <button type="button" className={action} onClick={() => c.startRetry(appointment)}>Sikertelen próba</button>}
            <button type="button" className={action} onClick={() => c.quickStatus(appointment.id, 'no_show')}>Nem jelent meg</button>
          </>}
          <button type="button" className={action} onClick={() => c.startEdit(appointment)}>{unsuccessful ? 'Típus és címke' : 'Státusz és típus'}</button>
        </div>}
      </div>}
      <fieldset disabled={c.statusSaving || c.retrySaving} className="min-w-0">
        {/* Retry (sikertelen) inline form */}
        {isRetrying && (
          <div className="mt-3 space-y-2 pt-2 border-t border-amber-300/60">
            <div className="text-sm font-semibold text-amber-700 dark:text-amber-300 inline-flex items-center gap-1">
              <RotateCcw className="w-3.5 h-3.5" /> Sikertelen próba után új időpont foglalható
            </div>
            <div>
              <label className="form-label text-sm">
                Indok <span className="text-medical-error">*</span>
              </label>
              <textarea
                aria-label="Sikertelen próba indoka"
                value={c.retryReason}
                onChange={(e) => c.setRetryReason(e.target.value)}
                className="form-input text-sm"
                rows={2}
                placeholder="pl. rossz illeszkedés, új lenyomat kell…"
              />
            </div>
            <div className="flex flex-wrap gap-2 justify-end pt-1">
              <button onClick={c.cancelRetry} className="btn-secondary text-sm px-3 py-1.5" disabled={c.retrySaving}>
                Mégse
              </button>
              <button onClick={() => c.saveRetry(appointment.id)} className="btn-primary text-sm px-3 py-1.5" disabled={c.retrySaving}>
                {c.retrySaving ? 'Mentés…' : 'Mentés'}
              </button>
            </div>
          </div>
        )}

        {/* Edit form */}
        {isEditing && (
          <div className="mt-3 space-y-2 pt-2 border-t border-gray-200 dark:border-gray-800">
            <div>
              <label className="form-label text-sm">Státusz</label>
              <select
                aria-label="Státusz" disabled={unsuccessful} value={c.statusForm.appointmentStatus || ''}
                onChange={(e) => {
                  const value = e.target.value || null;
                  c.setStatusForm({
                    ...c.statusForm,
                    appointmentStatus: isAppointmentStatus(value) ? value : null,
                    correctionReason: '',
                    completionNotes: c.statusForm.completionNotes,
                    // Az átadás-fázisból jövő stádiumváltás szerveroldali
                    // származtatás (step_code) — a kliens csak azt küldi, amit
                    // a felhasználó kifejezetten kiválasztott.
                    clinicalEvent: '',
                    stageCode: '',
                  });
                }}
                className="form-input text-sm"
              >
                <option value="" disabled={appointment.appointmentStatus === 'completed'}>Nincs státusz (normál időpont)</option>
                {unsuccessful && <option value="unsuccessful">Sikertelen próba</option>}
                <option value="cancelled_by_doctor">Lemondta az orvos</option>
                <option value="cancelled_by_patient">Lemondta a beteg</option>
                <option value="completed">Sikeresen teljesült</option>
                <option value="no_show">Nem jelent meg</option>
              </select>
            </div>
            {correction && (
              <OutcomeCorrection reason={c.statusForm.correctionReason}
                onChange={correctionReason => c.setStatusForm({ ...c.statusForm, correctionReason })}
                releaseSlot={c.statusForm.appointmentStatus === 'cancelled_by_doctor' || c.statusForm.appointmentStatus === 'cancelled_by_patient'} />
            )}
            {(c.statusForm.appointmentStatus || c.statusForm.completionNotes) && (
              <div>
                <label className="form-label text-sm">
                  Megjegyzés {c.statusForm.appointmentStatus === 'completed' && <span className="text-medical-error">*</span>}
                </label>
                <textarea
                  aria-label="Megjegyzés" required={c.statusForm.appointmentStatus === 'completed'} value={c.statusForm.completionNotes}
                  onChange={(e) => c.setStatusForm({ ...c.statusForm, completionNotes: e.target.value })}
                  className="form-input text-base scroll-mb-36"
                  rows={3}
                  placeholder="Rövid leírás arról, hogy mi történt..."
                />
              </div>
            )}
            {c.statusForm.appointmentStatus === 'completed' && appointment.episodeId && (
              <details open={appointment.isDeliveryStep || undefined} className="group">
                <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm font-medium text-medical-primary">
                  {appointment.isDeliveryStep || c.statusForm.clinicalEvent === 'delivery'
                    ? 'Átadás és stádiumváltás'
                    : c.statusForm.stageCode
                      ? 'Új stádium · ' + (stageOptions.find(option => option.code === c.statusForm.stageCode)?.labelHu ?? c.statusForm.stageCode)
                      : 'Klinikai esemény és stádium (opcionális)'}
                  <ChevronDown size={17} className="shrink-0 group-open:rotate-180" />
                </summary>
                <div className="space-y-2 rounded-md border border-blue-200 bg-blue-50/70 p-2.5 dark:border-blue-800 dark:bg-blue-950/30">
                  <div className="text-sm text-blue-900 dark:text-blue-100">
                    Jelenlegi stádium:{' '}
                    <strong>{appointment.currentStageLabel ?? appointment.currentStageCode ?? 'nincs megadva'}</strong>
                  </div>

                  {appointment.isDeliveryStep ? (
                    <div className="flex items-start gap-1.5 text-sm font-medium text-emerald-800 dark:text-emerald-200">
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        Az átadás mentésekor a stádium automatikusan „Átadás” állapotra vált.
                      </span>
                    </div>
                  ) : (
                    <div>
                      <label className="form-label text-sm">Klinikai esemény</label>
                      <select
                        aria-label="Klinikai esemény" value={c.statusForm.clinicalEvent}
                        onChange={(e) =>
                          c.setStatusForm({
                            ...c.statusForm,
                            clinicalEvent: e.target.value as '' | 'delivery',
                            stageCode: e.target.value === 'delivery' ? '' : c.statusForm.stageCode,
                          })
                        }
                        className="form-input text-sm"
                      >
                        <option value="">Nincs külön esemény</option>
                        <option value="delivery">Átadás történt → automatikus stádiumváltás</option>
                      </select>
                    </div>
                  )}

                  {!appointment.isDeliveryStep && c.statusForm.clinicalEvent !== 'delivery' && (
                    <div>
                      <label className="form-label text-sm">Stádium az időpont után (opcionális)</label>
                      <select
                        aria-label="Stádium" value={c.statusForm.stageCode}
                        onChange={(e) => c.setStatusForm({ ...c.statusForm, stageCode: e.target.value })}
                        className="form-input text-sm"
                      >
                        <option value="">Nem változik</option>
                        {stageOptions.map((option) => (
                          <option key={option.code} value={option.code}>
                            {option.labelHu}{option.code === appointment.currentStageCode ? ' (jelenlegi)' : ''}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-sm text-blue-700 dark:text-blue-300">
                        A kézi módosítás bekerül a stádiumelőzményekbe.
                      </p>
                    </div>
                  )}
                </div>
              </details>
            )}
            {c.statusForm.appointmentStatus === 'completed' && !appointment.episodeId && (
              <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
                Ehhez az időponthoz nincs kezelés rendelve, ezért innen nem váltható stádium.
              </div>
            )}
            <div>
              <label className="flex items-center gap-2 cursor-pointer min-h-11">
                <input
                  type="checkbox"
                  checked={c.statusForm.isLate}
                  onChange={(e) => c.setStatusForm({ ...c.statusForm, isLate: e.target.checked })}
                  className="w-4 h-4 rounded border-gray-300 dark:border-gray-700 text-medical-primary focus:ring-medical-primary"
                />
                <span className="text-sm font-medium text-gray-700 dark:text-gray-300">Késett a beteg</span>
              </label>
            </div>
            <details>
              <summary className="min-h-11 py-3 cursor-pointer text-sm font-medium">Típus és címke módosítása</summary>
              <div>
                <label className="form-label text-sm">Típus</label>
                <select
                  aria-label="Típus" value={c.statusForm.appointmentType}
                  onChange={(e) => c.setStatusForm({ ...c.statusForm, appointmentType: isAppointmentType(e.target.value) ? e.target.value : '' })}
                  className="form-input text-sm"
                >
                  <option value="">Nincs megadva</option>
                  {APPOINTMENT_TYPE_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>{opt.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="form-label text-sm">Címke (szabad szöveg)</label>
                <input
                  type="text"
                  aria-label="Címke" value={c.statusForm.typeLabel}
                  onChange={(e) => c.setStatusForm({ ...c.statusForm, typeLabel: e.target.value })}
                  className="form-input text-sm"
                  maxLength={120}
                  placeholder="pl. implantátum kontroll 6h"
                />
              </div>
            </details>
            <div className="flex flex-wrap gap-2 justify-end pt-1 max-md:sticky max-md:bottom-[calc(3.75rem+env(safe-area-inset-bottom,0px))] max-md:z-10 max-md:rounded-xl max-md:bg-white max-md:dark:bg-slate-900 max-md:shadow-md max-md:p-2 max-md:[&>button]:flex-1">
              <button disabled={c.statusSaving} onClick={c.cancelEdit} className="btn-secondary text-sm px-3 py-1.5">Mégse</button>
              <button disabled={c.statusSaving} onClick={() => c.saveStatus(appointment.id)} className="btn-primary text-sm px-3 py-1.5">{c.statusSaving ? 'Mentés…' : 'Mentés'}</button>
            </div>
          </div>
        )}

      </fieldset>
    </li>
  );
}
