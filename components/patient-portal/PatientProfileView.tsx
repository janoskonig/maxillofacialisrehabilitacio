'use client';

import { useCallback, useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { User, Mail, Phone, MapPin, Calendar, CreditCard, Edit2, Save, X, Building, FileText, Download, Trash2, AlertTriangle } from 'lucide-react';
import { format } from 'date-fns';
import { hu } from 'date-fns/locale';
import Link from 'next/link';
import { useToast } from '@/contexts/ToastContext';
import { ResearchConsentCard } from '@/components/patient-portal/ResearchConsentCard';
import { PrivacyNoticeCard } from '@/components/patient-portal/PrivacyNoticeCard';
import { DisplayScaleCard } from '@/components/patient-portal/DisplayScaleCard';
import { HealthHabitsCard } from '@/components/patient-portal/HealthHabitsCard';
import { QuestionnaireReminderOptOutCard } from '@/components/QuestionnaireReminderOptOutCard';
import { portalBirthDate as birthDate, portalToday, validPortalBirthDate } from '@/lib/patient-portal-birth-date';

const genderLabels: Record<string, string> = { ferfi: 'Férfi', no: 'Nő', nem_ismert: 'Nem ismert' };

interface Patient {
  id: string;
  nev: string | null;
  taj: string | null;
  email: string | null;
  telefonszam: string | null;
  szuletesiDatum: string | null;
  nem: string | null;
  cim: string | null;
  varos: string | null;
  iranyitoszam: string | null;
  felvetelDatuma: string | null;
  beutaloOrvos: string | null;
  beutaloIndokolas: string | null;
}

export function PatientProfileView() {
  const router = useRouter();
  const { showToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [patient, setPatient] = useState<Patient | null>(null);
  const [editedPatient, setEditedPatient] = useState<Partial<Patient>>({});
  const [exporting, setExporting] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const fetchPatientData = useCallback(async () => {
    try {
      setLoading(true);
      const response = await fetch('/api/patient-portal/patient', {
        credentials: 'include',
      });

      if (!response.ok || response.status === 401) {
        router.push('/patient-portal');
        return;
      }

      const data = await response.json();
      setPatient(data.patient);
      setEditedPatient(data.patient);
    } catch (error) {
      console.error('Hiba a beteg adatok betöltésekor:', error);
      showToast('Hiba történt az adatok betöltésekor', 'error');
    } finally {
      setLoading(false);
    }
  }, [router, showToast]);

  useEffect(() => {
    fetchPatientData();
  }, [fetchPatientData]);

  // Next.js navigates before the profile data and the task targets are mounted.
  useEffect(() => {
    if (loading || !patient?.id) return;
    const target = window.location.hash.slice(1);
    if (target !== 'health-habits' && target !== 'consent') return;
    const section = document.getElementById(target);
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'start' });
  }, [loading, patient?.id]);

  const handleEdit = () => {
    setEditing(true);
    setEditedPatient(patient ? { ...patient } : {});
  };

  const handleCancel = () => {
    setEditing(false);
    setEditedPatient(patient ? { ...patient } : {});
  };

  const handleSave = async () => {
    if (!patient) return;

    // Validate required fields
    if (!editedPatient.nev || !editedPatient.nev.trim()) {
      showToast('A név megadása kötelező', 'error');
      return;
    }

    if (!validPortalBirthDate(birthDate(editedPatient.szuletesiDatum))) {
      showToast('Adjon meg érvényes születési dátumot.', 'error');
      return;
    }

    if (!editedPatient.nem) {
      showToast('A nem megadása kötelező', 'error');
      return;
    }

    setSaving(true);

    try {
      const response = await fetch('/api/patient-portal/patient', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify({
          nev: editedPatient.nev?.trim(),
          telefonszam: editedPatient.telefonszam?.trim() || null,
          szuletesiDatum: birthDate(editedPatient.szuletesiDatum) || null,
          nem: editedPatient.nem || null,
          cim: editedPatient.cim?.trim() || null,
          varos: editedPatient.varos?.trim() || null,
          iranyitoszam: editedPatient.iranyitoszam?.trim() || null,
          beutaloOrvos: editedPatient.beutaloOrvos?.trim() || null,
          beutaloIndokolas: editedPatient.beutaloIndokolas?.trim() || null,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Hiba történt');
      }

      showToast('Adatok sikeresen frissítve', 'success');
      setEditing(false);
      await fetchPatientData();
    } catch (error) {
      console.error('Hiba az adatok mentésekor:', error);
      showToast(
        error instanceof Error ? error.message : 'Hiba történt az adatok mentésekor',
        'error'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleExportData = async () => {
    setExporting(true);
    try {
      const response = await fetch('/api/patient-portal/my-data/export', {
        credentials: 'include',
      });

      if (!response.ok) {
        throw new Error('Export failed');
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `gdpr-data-export-${new Date().toISOString().split('T')[0]}.json`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      showToast('Adatok sikeresen exportálva', 'success');
    } catch (error) {
      console.error('Export error:', error);
      showToast('Hiba történt az adatok exportálása során', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handleDeleteAccount = async () => {
    setDeleteError('');
    setDeleting(true);
    try {
      const response = await fetch('/api/patient-portal/my-account', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ confirmDeletion: true }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Hiba történt');
      }

      showToast(data.message, 'success');
      router.replace('/patient-portal');
    } catch (error) {
      setDeleteError(error instanceof Error && !(error instanceof TypeError)
        ? error.message : 'A törlés eredménye nem ellenőrizhető. Ellenőrizze a kapcsolatot és próbálja újra.');
    } finally {
      setDeleting(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-medical-primary"></div>
        <span className="ml-3 text-gray-600 dark:text-gray-400">Betöltés...</span>
      </div>
    );
  }

  if (!patient) {
    return (
      <div className="text-center py-12">
        <p className="text-gray-600 dark:text-gray-400">Nem sikerült betölteni az adatokat</p>
      </div>
    );
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 sm:gap-4">
        <div className="flex-1 min-w-0">
          <h1 className="text-xl sm:text-2xl lg:text-3xl font-bold text-gray-900 dark:text-gray-100 flex items-center gap-2">
            <User className="w-5 h-5 sm:w-6 sm:h-6 lg:w-8 lg:h-8 text-medical-primary flex-shrink-0" />
            Adataim
          </h1>
          <p className="text-sm sm:text-base text-gray-600 dark:text-gray-400 mt-1 sm:mt-2">
            {editing ? 'Módosítsa személyes adatait' : 'Itt találhatja személyes adatait.'}
          </p>
        </div>
        {!editing && (
          <button
            onClick={handleEdit}
            className="btn-primary flex items-center gap-2 text-sm sm:text-base px-3 sm:px-4 py-1.5 sm:py-2 w-full sm:w-auto justify-center"
          >
            <Edit2 className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
            Szerkesztés
          </button>
        )}
      </div>

      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
          {/* Name */}
          <div>
            <label htmlFor="profile-nev" className="form-label flex items-center gap-2">
              <User className="w-4 h-4" />
              Név <span className="text-red-500 dark:text-red-400">*</span>
            </label>
            {editing ? (
              <input
                type="text"
                id="profile-nev"
                value={editedPatient.nev || ''}
                onChange={(e) => setEditedPatient({ ...editedPatient, nev: e.target.value })}
                className="form-input"
                placeholder="Kovács János"
                required
                disabled={saving}
              />
            ) : (
              <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.nev || '-'}</p>
            )}
          </div>

          {/* TAJ - Read only */}
          <div>
            <label className="form-label flex items-center gap-2">
              <CreditCard className="w-4 h-4" />
              TAJ szám
            </label>
            <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.taj || '-'}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Nem módosítható</p>
          </div>

          {/* Email - Read only */}
          <div>
            <label className="form-label flex items-center gap-2">
              <Mail className="w-4 h-4" />
              Email cím
            </label>
            <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.email || '-'}</p>
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Nem módosítható</p>
          </div>

          {/* Phone */}
          <div>
            <label htmlFor="profile-telefonszam" className="form-label flex items-center gap-2">
              <Phone className="w-4 h-4" />
              Telefonszám
            </label>
            {editing ? (
              <input
                type="tel"
                id="profile-telefonszam"
                value={editedPatient.telefonszam || ''}
                onChange={(e) => setEditedPatient({ ...editedPatient, telefonszam: e.target.value })}
                className="form-input"
                placeholder="+36-30-123-4567"
                disabled={saving}
              />
            ) : (
              <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.telefonszam || '-'}</p>
            )}
          </div>

          {/* Birth Date */}
          <div>
            <label htmlFor="profile-szuletesiDatum" className="form-label flex items-center gap-2">
              <Calendar className="w-4 h-4" />
              Születési dátum <span className="text-red-500 dark:text-red-400">*</span>
            </label>
            {editing ? (
              <input
                type="date"
                id="profile-szuletesiDatum"
                value={birthDate(editedPatient.szuletesiDatum)}
                onChange={(e) => setEditedPatient({ ...editedPatient, szuletesiDatum: e.target.value })}
                className="form-input"
                required
                disabled={saving}
                max={portalToday()}
              />
            ) : (
              <p className="text-gray-900 dark:text-gray-100 font-medium">
                {validPortalBirthDate(birthDate(patient.szuletesiDatum))
                  ? format(new Date(birthDate(patient.szuletesiDatum) + 'T12:00:00'), 'yyyy. MMMM d.', { locale: hu })
                  : '-'}
              </p>
            )}
          </div>

          {/* Gender */}
          <div>
            <label htmlFor="profile-nem" className="form-label flex items-center gap-2">
              <User className="w-4 h-4" />
              Nem <span className="text-red-500 dark:text-red-400">*</span>
            </label>
            {editing ? (
              <select
                id="profile-nem"
                value={editedPatient.nem || ''}
                onChange={(e) => setEditedPatient({ ...editedPatient, nem: e.target.value })}
                className="form-input"
                required
                disabled={saving}
              >
                <option value="">Válasszon...</option>
                {Object.entries(genderLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
              </select>
            ) : (
              <p className="text-gray-900 dark:text-gray-100 font-medium">
                {genderLabels[patient.nem ?? ''] ?? '–'}
              </p>
            )}
          </div>

          {/* Address Street */}
          <div>
            <label htmlFor="profile-cim" className="form-label flex items-center gap-2">
              <MapPin className="w-4 h-4" />
              Cím (utca, házszám)
            </label>
            {editing ? (
              <input
                type="text"
                id="profile-cim"
                value={editedPatient.cim || ''}
                onChange={(e) => setEditedPatient({ ...editedPatient, cim: e.target.value })}
                className="form-input"
                placeholder="Utca, házszám"
                disabled={saving}
              />
            ) : (
              <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.cim || '-'}</p>
            )}
          </div>

          {/* City */}
          <div>
            <label htmlFor="profile-varos" className="form-label">Város</label>
            {editing ? (
              <input
                type="text"
                id="profile-varos"
                value={editedPatient.varos || ''}
                onChange={(e) => setEditedPatient({ ...editedPatient, varos: e.target.value })}
                className="form-input"
                placeholder="Budapest"
                disabled={saving}
              />
            ) : (
              <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.varos || '-'}</p>
            )}
          </div>

          {/* Postal Code */}
          <div>
            <label htmlFor="profile-iranyitoszam" className="form-label">Irányítószám</label>
            {editing ? (
              <input
                type="text"
                id="profile-iranyitoszam"
                value={editedPatient.iranyitoszam || ''}
                onChange={(e) => setEditedPatient({ ...editedPatient, iranyitoszam: e.target.value })}
                className="form-input"
                placeholder="1011"
                disabled={saving}
                maxLength={10}
              />
            ) : (
              <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.iranyitoszam || '-'}</p>
            )}
          </div>

          {/* Registration Date - Read only */}
          {patient.felvetelDatuma && (
            <div>
              <label className="form-label flex items-center gap-2">
                <Calendar className="w-4 h-4" />
                Felvétel dátuma
              </label>
              <p className="text-gray-900 dark:text-gray-100 font-medium">
                {format(new Date(patient.felvetelDatuma), 'yyyy. MMMM d.', { locale: hu })}
              </p>
            </div>
          )}
        </div>

        {/* Referral Section */}
        <div className="mt-4 sm:mt-6 pt-4 sm:pt-6 border-t">
          <h3 className="text-xs sm:text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3 sm:mb-4">Beutaló adatok</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
            {/* Referring Doctor */}
            <div>
              <label htmlFor="profile-beutaloOrvos" className="form-label flex items-center gap-2">
                <Building className="w-4 h-4" />
                Beutaló orvos neve
              </label>
              {editing ? (
                <input
                  type="text"
                  id="profile-beutaloOrvos"
                  value={editedPatient.beutaloOrvos || ''}
                  onChange={(e) => setEditedPatient({ ...editedPatient, beutaloOrvos: e.target.value })}
                  className="form-input"
                  placeholder="Dr. Kovács János"
                  disabled={saving}
                />
              ) : (
                <p className="text-gray-900 dark:text-gray-100 font-medium">{patient.beutaloOrvos || '-'}</p>
              )}
            </div>

            {/* Referral Reason */}
            <div className="md:col-span-2">
              <label htmlFor="profile-beutaloIndokolas" className="form-label flex items-center gap-2">
                <FileText className="w-4 h-4" />
                Beutalás indoka
              </label>
              {editing ? (
                <textarea
                  id="profile-beutaloIndokolas"
                  value={editedPatient.beutaloIndokolas || ''}
                  onChange={(e) => setEditedPatient({ ...editedPatient, beutaloIndokolas: e.target.value })}
                  className="form-input"
                  placeholder="Beutalás indokának leírása..."
                  rows={4}
                  disabled={saving}
                />
              ) : (
                <p className="text-gray-900 dark:text-gray-100 font-medium whitespace-pre-wrap">
                  {patient.beutaloIndokolas || '-'}
                </p>
              )}
            </div>
          </div>
        </div>

        {editing && (
          <div className="mt-4 sm:mt-6 pt-4 sm:pt-6 border-t flex flex-col sm:flex-row gap-2 sm:gap-3">
            <button
              onClick={handleCancel}
              className="btn-secondary flex items-center justify-center gap-2 flex-1 text-sm sm:text-base py-2 sm:py-2.5"
              disabled={saving}
            >
              <X className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              Mégse
            </button>
            <button
              onClick={handleSave}
              className="btn-primary flex items-center justify-center gap-2 flex-1 text-sm sm:text-base py-2 sm:py-2.5"
              disabled={saving}
            >
              {saving ? (
                <>
                  <div className="animate-spin rounded-full h-3.5 w-3.5 sm:h-4 sm:w-4 border-b-2 border-white"></div>
                  Mentés...
                </>
              ) : (
                <>
                  <Save className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                  Mentés
                </>
              )}
            </button>
          </div>
        )}
      </div>

      <HealthHabitsCard />

      <DisplayScaleCard />

      <QuestionnaireReminderOptOutCard mode="portal" />

      <section id="consent" tabIndex={-1} aria-label="Nyilatkozatok" className="scroll-mt-28 space-y-4 sm:space-y-6">
        <PrivacyNoticeCard />
        <ResearchConsentCard />
      </section>

      {/* GDPR Data Rights Section */}
      <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-gray-100 mb-3 sm:mb-4">Adatvédelmi jogok</h2>
        <p className="text-xs sm:text-sm text-gray-600 dark:text-gray-400 mb-4">
          A GDPR és a magyar adatvédelmi törvények szerint Önnek joga van az adataihoz hozzáférni, 
          azokat exportálni, valamint kérni azok törlését.{' '}
          <Link href="/privacy-hu" className="text-medical-primary hover:underline">
            Adatvédelmi Irányelvek
          </Link>
        </p>

        <div className="flex flex-col sm:flex-row gap-3">
          <button
            onClick={handleExportData}
            disabled={exporting}
            className="btn-secondary flex items-center justify-center gap-2 text-sm py-2 px-4"
          >
            {exporting ? (
              <>
                <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-gray-600"></div>
                Exportálás...
              </>
            ) : (
              <>
                <Download className="w-4 h-4" />
                Adataim letöltése (JSON)
              </>
            )}
          </button>

          <button
            onClick={() => { setDeleteError(''); setShowDeleteConfirm(true); }}
            className="flex items-center justify-center gap-2 text-sm py-2 px-4 border border-red-300 dark:border-red-700 text-red-600 dark:text-red-300 rounded-md hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors"
          >
            <Trash2 className="w-4 h-4" />
            Fiók törlése
          </button>
        </div>

        {showDeleteConfirm && (
          <div className="mt-4 p-4 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded-lg">
            <div className="flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-red-500 dark:text-red-400 flex-shrink-0 mt-0.5" />
              <div className="flex-1">
                <h3 className="text-sm font-semibold text-red-800 dark:text-red-300">Fiók törlése</h3>
                <p className="text-xs sm:text-sm text-red-700 dark:text-red-300 mt-1">
                  A törlés után nem tud belépni a portálra. Töröljük az adatlapjáról az e-mail-címét,
                  telefonszámát és lakcímét, és lemondjuk a jövőbeli időpontjait.
                </p>
                <p className="text-xs sm:text-sm text-red-700 dark:text-red-300 mt-2 font-medium">
                  A betegkarton, az azonosító adatok és a korábbi ellátások dokumentációja megmarad.
                </p>
                {deleteError && <p role="alert" className="text-sm text-red-800 dark:text-red-200 mt-3">{deleteError}</p>}
                <div className="flex flex-wrap gap-2 mt-3">
                  <button
                    onClick={handleDeleteAccount}
                    disabled={deleting}
                    className="text-sm py-1.5 px-4 bg-red-600 text-white rounded-md hover:bg-red-700 transition-colors disabled:opacity-50"
                  >
                    {deleting ? 'Törlés...' : 'Igen, törlöm a fiókomat'}
                  </button>
                  <button
                    onClick={() => setShowDeleteConfirm(false)}
                    disabled={deleting}
                    className="text-sm py-1.5 px-4 border border-gray-300 dark:border-gray-700 text-gray-700 dark:text-gray-300 rounded-md hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors"
                  >
                    Mégse
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
