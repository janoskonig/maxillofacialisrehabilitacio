'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { BeforeLeave } from '@/components/layout/AppShell';
import { useForm, useWatch, type FieldErrors } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Patient, type PatientEpisode, patientQuickIntakeSchema, patientSchema } from '@/lib/types';
import { patientFormFields } from '@/lib/patient-chart/form-scope';
import { hasReferral, formatPatientPhone } from '@/lib/patient-form-values';
import { formatDateForInput } from '@/lib/dateUtils';
import { X, Calendar, User, MapPin, FileText, AlertTriangle, History, ClipboardList } from 'lucide-react';
import {
  AlapadatokSection,
  SzemelyesAdatokSection,
  BeutaloSection,
  AnamnezisSection,
  BetegvizsgalatSection,
  ImplantatumokSection,
  MeltanyossagiSection,
  ArajanlatkeroSection,
  ResearchConsentSection,
  ConflictModal,
  DuplicateWarningCard,
  StickySubmitBar,
  getToothState,
} from './patient-form';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useUnsavedNavigation } from '@/hooks/useUnsavedNavigation';
import { resolveTreatment } from '@/lib/episode-overview';
import { FlowAppointments } from './treatment-flow/FlowAppointments';
import { useStaffUser } from '@/contexts/StaffUserContext';
import { savePatient, ApiError } from '@/lib/storage';
import { tajHasChecksumError } from '@/lib/taj-validation';
import { isSearchableTaj, type DuplicateMatch } from '@/lib/patient-duplicate-check';
import { usePatientAutoSave, normalizeToothData, buildSavePayload, type ToothStatus } from '@/hooks/usePatientAutoSave';
import { usePatientConflictResolution } from '@/hooks/usePatientConflictResolution';
import { parseLockToken, shouldAdoptLockToken } from '@/lib/patient-lock-token';
import type { ToothTreatmentCompletionResult } from '@/components/ToothTreatmentPanel';
import { PatientDocuments } from './PatientDocuments';
import { PatientQuickTaskBlock } from './PatientQuickTaskBlock';
import { useToast } from '@/contexts/ToastContext';
import { PatientFormSectionNavigation, Section } from './mobile/PatientFormSectionNavigation';
import { useBreakpoint } from '@/hooks/useBreakpoint';
import { PatientStageSection } from './PatientStageSection';
import { OHIP14Section } from './OHIP14Section';


function ensureArray<T = Record<string, unknown>>(val: unknown): T[] {
  if (Array.isArray(val)) return val as T[];
  if (typeof val === 'string') {
    try { const parsed = JSON.parse(val); if (Array.isArray(parsed)) return parsed as T[]; } catch {}
  }
  return [];
}

// Normalizálási segédfüggvények az összehasonlításhoz
function normalizeDate(date: string | null | undefined): string | null {
  if (!date) return null;
  try {
    return formatDateForInput(date);
  } catch {
    return null;
  }
}

function normalizeArray<T>(arr: T[] | null | undefined): string {
  if (!arr || !Array.isArray(arr)) return JSON.stringify([]);
  // Rendezzük a tömböt, ha objektumokat tartalmaz, hogy konzisztens legyen
  const sorted = arr.map(item => {
    if (typeof item === 'object' && item !== null) {
      const normalized = Object.keys(item).sort().reduce((acc, key) => {
        const value = (item as any)[key];
        // Normalize date fields in objects (like tervezettAtadasDatuma in kezelesiTerv arrays)
        if (key === 'tervezettAtadasDatuma' || key.includes('datum') || key.includes('Datum')) {
          acc[key] = normalizeDate(value);
        } else {
          acc[key] = value;
        }
        return acc;
      }, {} as any);
      return normalized;
    }
    return item;
  });
  return JSON.stringify(sorted);
}

function normalizeObject(obj: Record<string, any> | null | undefined): string {
  if (!obj || typeof obj !== 'object') return JSON.stringify({});
  // Rendezzük a kulcsokat, hogy konzisztens legyen
  const sorted = Object.keys(obj).sort().reduce((acc, key) => {
    acc[key] = obj[key];
    return acc;
  }, {} as Record<string, any>);
  return JSON.stringify(sorted);
}

function normalizeValue(value: any): any {
  // Handle null/undefined/empty string comparison
  if (value === null || value === undefined || value === '') return null;
  return value;
}


interface PatientFormProps {
  unsavedChangesRef?: { current: (() => boolean) | null };
  episodeId?:string|null;
  clinicalReviewId?:string|null;
  patient?: Patient | null;
  beforeLeaveRef?: React.MutableRefObject<BeforeLeave | null>;
  onCompletenessChange?: () => void;
  onSave: (patient: Patient, options?: { source: 'auto' | 'manual' }) => void;
  onCancel: () => void;
  isViewOnly?: boolean;
  showOnlySections?: string[]; // 'alapadatok', 'szemelyes', 'beutalo', 'anamnezis', 'betegvizsgalat', 'ohip14', 'adminisztracio', 'idopont', 'stadium'
  /** Gyors új beteg: rejtett NEAK-hiánylista; személyes szekció szűkített */
  minimalNewPatient?: boolean;
  /** Üzenetből érkező dokumentum-link: megnyitja az előnézetet betöltés után. */
  highlightDocumentId?: string | null;
  /**
   * A beteg szerveroldali frissülése MENTÉS NÉLKÜL (pl. egy fog-kezelés lezárása
   * átírta a fogtérképet és a zár-tokent). A szülőnek ilyenkor is frissítenie kell a
   * `patient` state-jét, különben a fülváltásos remount elavult adattal indul.
   */
  onPatientRefreshed?: (patient: Patient) => void;
}

// Define sections
const allSections: Section[] = [
  { id: 'alapadatok', label: 'Alapadatok', icon: <User className="w-4 h-4" /> },
  { id: 'szemelyes', label: 'Személyes adatok', icon: <MapPin className="w-4 h-4" /> },
  { id: 'beutalo', label: 'Beutaló', icon: <FileText className="w-4 h-4" /> },
  { id: 'anamnezis', label: 'Anamnézis', icon: <Calendar className="w-4 h-4" /> },
  { id: 'betegvizsgalat', label: 'Betegvizsgálat', icon: <Calendar className="w-4 h-4" /> },
  { id: 'ohip14', label: 'OHIP-14', icon: <ClipboardList className="w-4 h-4" /> },
  { id: 'adminisztracio', label: 'Dokumentumok és adminisztráció', icon: <FileText className="w-4 h-4" /> },
  { id: 'idopont', label: 'Időpont', icon: <Calendar className="w-4 h-4" /> },
  { id: 'stadium', label: 'Stádium', icon: <Calendar className="w-4 h-4" /> },
];

// Map fields to sections
const fieldToSectionMap: Record<string, string> = {
  // alapadatok
  nev: 'alapadatok',
  taj: 'alapadatok',
  telefonszam: 'alapadatok',
  // szemelyes
  szuletesiDatum: 'szemelyes',
  nem: 'szemelyes',
  email: 'alapadatok',
  cim: 'szemelyes',
  varos: 'szemelyes',
  iranyitoszam: 'szemelyes',
  torvenyesKepviseloNev: 'szemelyes',
  torvenyesKepviseloKapcsolat: 'szemelyes',
  torvenyesKepviseloEmail: 'szemelyes',
  // beutalo
  beutaloOrvos: 'beutalo',
  beutaloIntezmeny: 'beutalo',
  beutaloIndokolas: 'beutalo',
  mutetIdeje: 'anamnezis',
  szovettaniDiagnozis: 'anamnezis',
  nyakiBlokkdisszekcio: 'beutalo',
  // anamnezis
  alkoholfogyasztas: 'anamnezis',
  dohanyzasSzam: 'anamnezis',
  kezelesreErkezesIndoka: 'anamnezis',
  maxilladefektusVan: 'anamnezis',
  brownFuggolegesOsztaly: 'anamnezis',
  brownVizszintesKomponens: 'anamnezis',
  mandibuladefektusVan: 'anamnezis',
  kovacsDobakOsztaly: 'anamnezis',
  maxillaDefektusRaszter: 'anamnezis',
  mandibulaDefektusRaszter: 'anamnezis',
  nyelvmozgásokAkadályozottak: 'anamnezis',
  gombocosBeszed: 'anamnezis',
  nyalmirigyAllapot: 'anamnezis',
  tnmStaging: 'anamnezis',
  // betegvizsgalat - fogazati státusz mezők (sok, de a legfontosabbak)
  // Note: betegvizsgalat section has many fields, we'll count all errors that don't belong to other sections
};

function PatientFormAppointments({ patientId, patientName, episodeId, deceased }: {
  patientName?: string | null;
  patientId: string;
  episodeId: string | null;
  deceased: boolean;
}) {
  const [episodes, setEpisodes] = useState<PatientEpisode[] | null>(null);
  const [selectedId, setSelectedId] = useState(episodeId);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/patients/${patientId}/episodes`, {
          credentials: 'include', cache: 'no-store', signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!Array.isArray(data.episodes)) throw new Error();
        if (!controller.signal.aborted) {
          setEpisodes(data.episodes.filter((entry: PatientEpisode) => entry.patientId === patientId));
        }
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, [patientId, attempt]);

  if (failed) return <p role="alert">A kezelések nem tölthetők be. <button type="button" className="underline"
    onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>Újrapróbálás</button></p>;
  if (!episodes) return <p role="status">Időpontok betöltése…</p>;

  const { episode, issue } = resolveTreatment(episodes, selectedId);
  return <div className="space-y-3">
    {issue === 'episode' && <p role="alert">A hivatkozott kezelés nem található a beteg kartonján.</p>}
    {(episodes.length > 1 || (episodes.length === 1 && !episode)) && (
      <label className="block text-sm font-medium">Kezelés kiválasztása
        <select className="form-input mt-1 block w-full sm:max-w-md" aria-label="Ellátási epizód kiválasztása"
          value={episode?.id ?? ''} onChange={event => setSelectedId(event.target.value)}>
          <option value="" disabled>Válasszon kezelést…</option>
          {episodes.map(entry => <option key={entry.id} value={entry.id}>
            {entry.caseTitle || entry.chiefComplaint || 'Kezelés'} · {entry.status === 'open' ? 'Folyamatban' : entry.status === 'closed' ? 'Lezárt' : 'Szünetel'} · {entry.id.slice(0, 8)}
          </option>)}
        </select>
      </label>
    )}
    {(!issue || issue === 'choose') && <FlowAppointments patientId={patientId} episodeId={episode?.id ?? null} episodes={episodes}
      patientName={patientName} canPlan={!deceased && (!episode || episode.status === 'open')} />}
  </div>;
}

export function PatientForm({
  unsavedChangesRef,
  episodeId=null,clinicalReviewId=null,
  patient,
  onSave,
  onCancel,
  isViewOnly: readOnly = false,
  showOnlySections,
  minimalNewPatient = false,
  highlightDocumentId = null,
  onPatientRefreshed,
  beforeLeaveRef,
  onCompletenessChange,
}: PatientFormProps) {
  const staff = useStaffUser();
  const isViewOnly = readOnly || !!staff?.restrictedView || staff?.role === 'technikus'
    || (showOnlySections?.length === 1 && showOnlySections[0] === 'idopont');
  const router = useRouter();
  const { confirm: confirmDialog, showToast } = useToast();
  
  // Helper function to check if a section should be shown
  const shouldShowSection = (sectionId: string): boolean => {
    if (!showOnlySections || showOnlySections.length === 0) {
      return true; // If no filter, show all sections
    }
    return showOnlySections.includes(sectionId);
  };
  
  const userRole = staff?.role ?? '';
  const canSeeTasks = userRole !== 'technikus' && !!staff?.intezmeny?.trim();
  const [kezeloorvosOptions, setKezeloorvosOptions] = useState<Array<{ name: string; intezmeny: string | null }>>([]);
  const [doctorOptions, setDoctorOptions] = useState<Array<{ name: string; intezmeny: string | null }>>([]);
  const [institutionOptions, setInstitutionOptions] = useState<string[]>([]);
  const isNewPatient = !patient && !isViewOnly;
  // Keep the hidden clinical sections out of writes from the smaller tab-specific forms.
  const saveScope = !patient?.id || !showOnlySections?.length ? undefined
    : showOnlySections.every(tab=>tab==='alapadatok'||tab==='szemelyes') ? 'profile'
    : showOnlySections.every(tab=>tab==='alapadatok'||tab==='szemelyes'||tab==='beutalo') ? 'profile-referral'
    : showOnlySections.every(tab=>tab==='adminisztracio') ? 'documents' : undefined;
  const editProfile = saveScope === 'profile-referral' && !isViewOnly;
  const [currentPatient, setCurrentPatient] = useState<Patient | null | undefined>(patient);
  const patientId = currentPatient?.id || null;
  
  // Ref for immediate access to current patient (for hasUnsavedChanges)
  const currentPatientRef = useRef<Patient | null | undefined>(patient);
  
  // Previous patient ID ref for change detection
  const previousPatientIdRef = useRef<string | null>(patient?.id || null);
  
  // Wrapper function to update both state and ref
  const updateCurrentPatient = useCallback((newPatient: Patient | null | undefined) => {
    currentPatientRef.current = newPatient;
    setCurrentPatient(newPatient);
  }, []);
  const [labQuoteRequests, setLabQuoteRequests] = useState<Array<{
    id: string;
    szoveg: string;
    datuma: string;
    hasBeenSent?: boolean;
    lastEmailStatus?: 'sent' | 'failed' | null;
    lastEmailSentAt?: string | null;
    lastEmailSentBy?: string | null;
    lastEmailError?: string | null;
    lastEmailRecipient?: string | null;
    lastEmailCc?: string | null;
  }>>([]);
  const [newQuoteSzoveg, setNewQuoteSzoveg] = useState<string>('');
  const [newQuoteDatuma, setNewQuoteDatuma] = useState<Date | null>(null);

  // State for "vanBeutalo" toggle (default true if bármely beutaló-adat van, or always true for new patients if surgeon role)
  // Note: userRole might not be loaded yet, so we'll update it in useEffect
  // Note: kezelesreErkezesIndoka is independent, not part of beutaló
  const initialVanBeutalo = hasReferral(patient);
  const [vanBeutalo, setVanBeutalo] = useState(initialVanBeutalo);

  useEffect(() => {
    if (userRole === 'beutalo_orvos' && isNewPatient && !initialVanBeutalo) {
      setVanBeutalo(true);
    }
  }, [userRole, isNewPatient, initialVanBeutalo]);

  // Load kezelőorvos options from API
  useEffect(() => {
    const loadKezeloorvosOptions = async () => {
      try {
        const response = await fetch('/api/users/fogpotlastanasz');
        if (response.ok) {
          const data = await response.json();
          // Store users with their institutions
          const usersWithInstitutions = data.users.map((user: { displayName: string; intezmeny: string | null }) => ({
            name: user.displayName,
            intezmeny: user.intezmeny
          }));
          setKezeloorvosOptions(usersWithInstitutions);
        } else {
          console.error('Failed to load kezelőorvos options');
          // Fallback to empty array if API fails
          setKezeloorvosOptions([]);
        }
      } catch (error) {
        console.error('Error loading kezelőorvos options:', error);
        // Fallback to empty array if API fails
        setKezeloorvosOptions([]);
      }
    };
    loadKezeloorvosOptions();
  }, []);

  // Load institution options from API
  useEffect(() => {
    const loadInstitutionOptions = async () => {
      try {
        const response = await fetch('/api/institutions');
        if (response.ok) {
          const data = await response.json();
          setInstitutionOptions(data.institutions || []);
        } else {
          console.error('Failed to load institution options');
          // Fallback to empty array if API fails
          setInstitutionOptions([]);
        }
      } catch (error) {
        console.error('Error loading institution options:', error);
        // Fallback to empty array if API fails
        setInstitutionOptions([]);
      }
    };
    loadInstitutionOptions();
  }, []);

  // Load doctor options from API (for beutaló orvos autocomplete)
  useEffect(() => {
    const loadDoctorOptions = async () => {
      try {
        const response = await fetch('/api/users/doctors');
        if (response.ok) {
          const data = await response.json();
          setDoctorOptions(data.doctors || []);
        } else {
          console.error('Failed to load doctor options');
          // Fallback to empty array if API fails
          setDoctorOptions([]);
        }
      } catch (error) {
        console.error('Error loading doctor options:', error);
        // Fallback to empty array if API fails
        setDoctorOptions([]);
      }
    };
    loadDoctorOptions();
  }, []);

  // Load lab quote requests
  useEffect(() => {
    const loadLabQuoteRequests = async () => {
      if (!patientId) {
        setLabQuoteRequests([]);
        return;
      }
      try {
        const response = await fetch(`/api/patients/${patientId}/lab-quote-requests`, {
          credentials: 'include',
        });
        if (response.ok) {
          const data = await response.json();
          setLabQuoteRequests(data.quoteRequests || []);
        } else {
          console.error('Failed to load lab quote requests');
          setLabQuoteRequests([]);
        }
      } catch (error) {
        console.error('Error loading lab quote requests:', error);
        setLabQuoteRequests([]);
      }
    };
    loadLabQuoteRequests();
  }, [patientId]);

  const patientValidationSchema = useMemo(
    () => (minimalNewPatient ? patientQuickIntakeSchema : patientSchema),
    [minimalNewPatient]
  );

  const {
    register,
    handleSubmit,
    formState: { errors, isDirty, dirtyFields },
    setValue,
    watch,
    reset,
    getValues,
    trigger,
    control,
  } = useForm<Patient>({
    // A prior clinical record may predate the current validation rules.
    // Validate the same fields for the manual save as for autosave.
    resolver: (values, context, options) => zodResolver(patientValidationSchema)(
      editProfile ? patientFormFields(values, saveScope) as Patient : values, context, options,
    ),
    defaultValues: patient ? {
      ...patient,
      szuletesiDatum: formatDateForInput(patient.szuletesiDatum),
      mutetIdeje: formatDateForInput(patient.mutetIdeje),
      felvetelDatuma: formatDateForInput(patient.felvetelDatuma),
      kezelesiTervFelso: ensureArray(patient.kezelesiTervFelso).map(item => ({
        ...item,
        tervezettAtadasDatuma: formatDateForInput(item.tervezettAtadasDatuma as string | null | undefined)
      })),
      kezelesiTervAlso: ensureArray(patient.kezelesiTervAlso).map(item => ({
        ...item,
        tervezettAtadasDatuma: formatDateForInput(item.tervezettAtadasDatuma as string | null | undefined)
      })),
      kezelesiTervArcotErinto: ensureArray(patient.kezelesiTervArcotErinto).map(item => ({
        ...item,
        tervezettAtadasDatuma: formatDateForInput(item.tervezettAtadasDatuma as string | null | undefined)
      })),
    } : {
      radioterapia: false,
      chemoterapia: false,
      nemIsmertPoziciokbanImplantatum: false,
      felsoFogpotlasVan: null, // tri-state: nincs adat (nem alapból „nincs")
      felsoFogpotlasElegedett: null, // tri-state: nincs adat
      alsoFogpotlasVan: null, // tri-state: nincs adat (nem alapból „nincs")
      alsoFogpotlasElegedett: null,
      kezelesiTervFelso: [],
      kezelesiTervAlso: [],
      kezelesiTervArcotErinto: [],
    },
  });

  // Set kezeleoorvos value when options are loaded and patient has a value
  useEffect(() => {
    if (patient?.kezeleoorvos && kezeloorvosOptions.length > 0) {
      // Check if the patient's kezeleoorvos value exists in the options
      const optionExists = kezeloorvosOptions.some(option => option.name === patient.kezeleoorvos);
      if (optionExists) {
        setValue('kezeleoorvos', patient.kezeleoorvos);
      }
    }
  }, [kezeloorvosOptions, patient?.kezeleoorvos, setValue]);

  const radioterapia = watch('radioterapia');
  const chemoterapia = watch('chemoterapia');
  const kezeleoorvos = watch('kezeleoorvos');
  const beutaloOrvos = watch('beutaloOrvos');
  const nemIsmertPoziciokbanImplantatum = watch('nemIsmertPoziciokbanImplantatum');
  const felsoFogpotlasVan = watch('felsoFogpotlasVan');
  const felsoFogpotlasElegedett = watch('felsoFogpotlasElegedett');
  const alsoFogpotlasVan = watch('alsoFogpotlasVan');
  const alsoFogpotlasElegedett = watch('alsoFogpotlasElegedett');
  const [implantatumok, setImplantatumok] = useState<Record<string, string>>(patient?.meglevoImplantatumok || {});
  const [fogak, setFogak] = useState<Record<string, ToothStatus>>(() => {
    // Visszafelé kompatibilitás: string értékeket megtartjuk, új objektumokat is elfogadunk
    const initial = patient?.meglevoFogak || {};
    return initial as Record<string, ToothStatus>;
  });

  const kezelesiTervFelso = watch('kezelesiTervFelso') || [];
  const kezelesiTervAlso = watch('kezelesiTervAlso') || [];
  const kezelesiTervArcotErinto = watch('kezelesiTervArcotErinto') || [];

  // Kezeléstípusok a dropdownhoz (treatment_types)
  const [treatmentTypes, setTreatmentTypes] = useState<Array<{ id: string; code: string; labelHu: string }>>([]);
  useEffect(() => {
    fetch('/api/treatment-types', { credentials: 'include' })
      .then((r) => r.ok ? r.json() : Promise.resolve({ treatmentTypes: [] }))
      .then((data) => setTreatmentTypes(data.treatmentTypes ?? []))
      .catch(() => setTreatmentTypes([]));
  }, []);

  // Watch all form values - useWatch for memoized snapshot
  const formValues = useWatch({ control });

  // ----- Conflict resolution hook -----
  const resetBaselineRef = useRef<() => void>();
  const applyRefreshedPatient = useCallback((refreshed: Patient) => {
    // A reset() csak az RHF-mezőket írja; a fogtérkép és az implantátumok külön
    // state-ben élnek. Enélkül az „Adatok frissítése" friss tokent adna ELAVULT
    // fogtérképpel, és a következő mentés felülírná a szerver vetítését.
    resetBaselineRef.current?.();
    setVanBeutalo(hasReferral(refreshed));
    onPatientRefreshed?.(refreshed);
    setFogak((refreshed.meglevoFogak || {}) as Record<string, ToothStatus>);
    setImplantatumok((refreshed.meglevoImplantatumok || {}) as Record<string, string>);
  }, [onPatientRefreshed]);

  const conflict = usePatientConflictResolution({
    patientId,
    updateCurrentPatient,
    reset,
    showToast,
    applyRefreshedPatient,
  });

  // Preserve the newer token if a parent render precedes the tooth update.
  const preserveNewerLockToken = useCallback((incoming: Patient): Patient => {
    const held = currentPatientRef.current?.updatedAt;
    const heldToken = parseLockToken(held);
    const incomingToken = parseLockToken(incoming.updatedAt);
    if (heldToken && (!incomingToken || heldToken.getTime() > incomingToken.getTime())) {
      return { ...incoming, updatedAt: held as string };
    }
    return incoming;
  }, []);

  /**
   * Egy fog-kezelés lezárása után a szerver érvényteleníti a beteg zár-tokenjét
   * (a fogtérkép a form birtokában lévő adat). Ha EZ a fül volt naprakész, átvesszük
   * az új tokent — így a felhasználó nem a saját műveletétől kap 409-et; a többi
   * megnyitott lap viszont továbbra is konfliktust jelez.
   *
   * A feltételeket a `shouldAdoptLockToken` dönti el: a lezárás előtti szerver-token
   * egyezzen a miénkkel (bizonyíték), és az új szigorúan újabb legyen (monotonitás).
   */
  const handlePatientLockTokenRefreshed = useCallback(
    (result: ToothTreatmentCompletionResult, nextFogak: Record<string, ToothStatus>) => {
      const current = currentPatientRef.current;
      if (!current) return;
      if (!shouldAdoptLockToken(current.updatedAt, result.patientPreviousUpdatedAt, result.patientUpdatedAt)) {
        return;
      }
      const refreshed: Patient = {
        ...current,
        updatedAt: result.patientUpdatedAt as string,
        meglevoFogak: nextFogak,
      };
      updateCurrentPatient(refreshed);
      // A szülő `patient` state-jét is frissítjük: a fülváltás unmountolja ezt a
      // formot, és a remount a prop-ból inicializál. Enélkül a lezárás után átváltva
      // a form a RÉGI tokennel és a RÉGI fogtérképpel indulna — az első autosave 409-et
      // kapna, „Felülírás"-nál pedig visszaírná a szerver vetítése fölé a régi állapotot.
      onPatientRefreshed?.(refreshed);
    },
    [updateCurrentPatient, onPatientRefreshed]
  );

  // Don't commit a draft while the user is deciding whether to discard it.
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  // ----- Auto-save hook -----
  const {
    savingSource,
    lastSavedAt,
    lastAutoSaveError,
    performSave,
    hasUnsavedChanges,
    resetSaveBaseline,
    flushPendingSave,
    fogakRef,
    implantatumokRef,
    vanBeutaloRef,
  } = usePatientAutoSave({
    saveScope,
    pauseAutoSave: confirmingDiscard,
    patientId: patient?.id,
    currentPatientRef,
    isViewOnly,
    getValues,
    trigger,
    formValues,
    // React Hook Form can report isDirty while mounting empty optional fields
    // after a reset. Only field edits can start the first automatic write.
    isDirty: isDirty && Object.keys(dirtyFields).length > 0,
    fogak,
    implantatumok,
    vanBeutalo,
    updateCurrentPatient,
    onSave,
    showToast,
    lastSaveErrorRef: conflict.lastSaveErrorRef,
    onAutoSaveConflict: conflict.handleAutoSaveConflict,
    onManualSaveConflict: conflict.handleManualSaveConflict,
    saveValidator: patientValidationSchema,
  });

  resetBaselineRef.current = resetSaveBaseline;

  // defaultValues initializes intake once. Saving and failed requests never
  // reinitialize the draft or replace newer edits with an older response.
  useEffect(() => {
    if (!patient) return;
    if (previousPatientIdRef.current !== patient.id) {
      previousPatientIdRef.current = patient.id || null;
      updateCurrentPatient(patient);
      setVanBeutalo(hasReferral(patient));
      setImplantatumok(patient.meglevoImplantatumok || {});
      setFogak((patient.meglevoFogak || {}) as Record<string, ToothStatus>);
      reset({
        ...patient,
        szuletesiDatum: formatDateForInput(patient.szuletesiDatum),
        mutetIdeje: formatDateForInput(patient.mutetIdeje),
        felvetelDatuma: formatDateForInput(patient.felvetelDatuma),
        kezelesiTervFelso: ensureArray(patient.kezelesiTervFelso).map(item => ({
          ...item,
          tervezettAtadasDatuma: formatDateForInput(item.tervezettAtadasDatuma as string | null | undefined)
        })),
        kezelesiTervAlso: ensureArray(patient.kezelesiTervAlso).map(item => ({
          ...item,
          tervezettAtadasDatuma: formatDateForInput(item.tervezettAtadasDatuma as string | null | undefined)
        })),
        kezelesiTervArcotErinto: ensureArray(patient.kezelesiTervArcotErinto).map(item => ({
          ...item,
          tervezettAtadasDatuma: formatDateForInput(item.tervezettAtadasDatuma as string | null | undefined)
        })),
      }, { keepDirty: false, keepDefaultValues: false });
      return;
    }

    updateCurrentPatient(preserveNewerLockToken(patient));
  }, [patient, reset, preserveNewerLockToken, updateCurrentPatient]);

  const nevValue = watch('nev');
  const tajValue = watch('taj');
  const telefonszamValue = watch('telefonszam');
  const emailValue = watch('email');
  const szuletesiDatumValue = watch('szuletesiDatum');
  const nemValue = watch('nem');
  const cimValue = watch('cim');
  const varosValue = watch('varos');
  const iranyitoszamValue = watch('iranyitoszam');
  const beutaloOrvosValue = watch('beutaloOrvos');
  const beutaloIntezmenyValue = watch('beutaloIntezmeny');
  const beutaloIndokolasValue = watch('beutaloIndokolas');
  const mutetIdejeValue = watch('mutetIdeje');
  const szovettaniDiagnozisValue = watch('szovettaniDiagnozis');
  const nyakiBlokkdisszekcioValue = watch('nyakiBlokkdisszekcio');
  const kezeleoorvosValue = watch('kezeleoorvos');
  const kezeleoorvosIntezeteValue = watch('kezeleoorvosIntezete');
  const felvetelDatumaValue = watch('felvetelDatuma');
  const kezelesreErkezesIndokaValue = watch('kezelesreErkezesIndoka');

  // ----- Proaktív duplikátum-ellenőrzés (csak új, még nem mentett betegnél) -----
  const [duplicateMatches, setDuplicateMatches] = useState<DuplicateMatch[]>([]);
  useEffect(() => {
    if (patientId || isViewOnly) {
      setDuplicateMatches([]);
      return;
    }
    const taj = tajValue ?? '';
    const nev = nevValue ?? '';
    const szuletesiDatum = szuletesiDatumValue ?? '';
    const tajSearchable = isSearchableTaj(taj);
    const nameSearchable = nev.trim().length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(szuletesiDatum);
    if (!tajSearchable && !nameSearchable) {
      setDuplicateMatches([]);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams();
        if (tajSearchable) params.set('taj', taj);
        if (nameSearchable) {
          params.set('nev', nev);
          params.set('szuletesiDatum', szuletesiDatum);
        }
        const res = await fetch(`/api/patients/duplicate-check?${params.toString()}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = await res.json();
        setDuplicateMatches(Array.isArray(data.matches) ? data.matches : []);
      } catch {
        // Hálózati hiba: a felvételt nem zavarjuk, a mentéskori 409 továbbra is véd.
      }
    }, 600);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [patientId, isViewOnly, nevValue, tajValue, szuletesiDatumValue]);




  // Automatikus intézet beállítás a kezelőorvos alapján
  useEffect(() => {
    if (kezeleoorvos && !isViewOnly && kezeloorvosOptions.length > 0) {
      // Keresés a kezelőorvos listában
      const selectedDoctor = kezeloorvosOptions.find(
        (doc) => doc.name === kezeleoorvos
      );
      
      if (selectedDoctor && selectedDoctor.intezmeny) {
        // Automatikusan beállítjuk az intézetet a kiválasztott orvos alapján
        setValue('kezeleoorvosIntezete', selectedDoctor.intezmeny);
      } else if (!selectedDoctor || !selectedDoctor.intezmeny) {
        // Ha az orvosnak nincs intézménye, töröljük az intézet mezőt
        setValue('kezeleoorvosIntezete', '');
      }
    }
  }, [kezeleoorvos, kezeloorvosOptions, setValue, isViewOnly]);

  // Automatikus intézet beállítás a beutaló orvos alapján
  useEffect(() => {
    if (saveScope && (!editProfile || !dirtyFields.beutaloOrvos)) return;
    const currentBeutaloIntezmeny = getValues('beutaloIntezmeny');
    if (editProfile && currentBeutaloIntezmeny) return;
    if (beutaloOrvos && !isViewOnly && vanBeutalo && beutaloOrvos.trim() !== '' && doctorOptions.length > 0) {
      // Először próbáljuk megkeresni a lokális listában
      const foundDoctor = doctorOptions.find(
        (doc) => doc.name.toLowerCase() === beutaloOrvos.trim().toLowerCase()
      );
      
      if (foundDoctor && foundDoctor.intezmeny) {
        // Ha megtaláltuk a lokális listában és van intézménye
        if (!currentBeutaloIntezmeny || currentBeutaloIntezmeny !== foundDoctor.intezmeny) {
          setValue('beutaloIntezmeny', foundDoctor.intezmeny);
        }
      } else {
        // Ha nem találjuk meg lokálisan, lekérjük az API-ból
        const fetchInstitution = async () => {
          try {
            const response = await fetch(`/api/users/by-name?name=${encodeURIComponent(beutaloOrvos.trim())}`);
            if (response.ok) {
              const data = await response.json();
              if (getValues('beutaloOrvos') !== beutaloOrvos || getValues('beutaloIntezmeny') !== currentBeutaloIntezmeny) return;
              if (data.intezmeny && currentBeutaloIntezmeny !== data.intezmeny) {
                setValue('beutaloIntezmeny', data.intezmeny);
              }
            }
          } catch (error) {
            console.error('Error fetching institution for beutaló orvos:', error);
          }
        };
        
        // Debounce: csak akkor kérjük le, ha a felhasználó nem ír éppen
        const timeoutId = setTimeout(fetchInstitution, 500);
        return () => clearTimeout(timeoutId);
      }
    }
  }, [beutaloOrvos, vanBeutalo, doctorOptions, setValue, isViewOnly, getValues, saveScope, editProfile, dirtyFields.beutaloOrvos]);

  // Implantátumok frissítése a form-ban
  useEffect(() => {
    setValue('meglevoImplantatumok', implantatumok);
  }, [implantatumok, setValue]);

  // Fogazati státusz frissítése a form-ban - normalizálás mentés előtt
  useEffect(() => {
    // Normalizáljuk az adatokat: string értékeket objektummá konvertáljuk (visszafelé kompatibilitás)
    const normalized: Record<string, { status?: 'D' | 'F' | 'M'; description?: string }> = {};
    Object.entries(fogak).forEach(([toothNumber, value]) => {
      const normalizedValue = normalizeToothData(value);
      if (normalizedValue) {
        normalized[toothNumber] = normalizedValue;
      }
    });
    setValue('meglevoFogak', normalized, {
      shouldDirty: normalizeObject(fogak) !== normalizeObject(currentPatientRef.current?.meglevoFogak || {}),
    });
  }, [fogak, setValue]);

  // KEZELÉSI TERV listák kezelése (treatmentTypeCode = treatment_types.code)
  const defaultTreatmentCode = treatmentTypes[0]?.code ?? 'zarolemez';
  const addKezelesiTervFelso = () => {
    if (isViewOnly) return;
    const current = kezelesiTervFelso || [];
    setValue('kezelesiTervFelso', [
      ...current,
      { treatmentTypeCode: defaultTreatmentCode, tervezettAtadasDatuma: null, elkeszult: false }
    ]);
  };

  const removeKezelesiTervFelso = (index: number) => {
    if (isViewOnly) return;
    const current = kezelesiTervFelso || [];
    setValue('kezelesiTervFelso', current.filter((_, i) => i !== index));
  };

  const updateKezelesiTervFelso = (index: number, field: 'treatmentTypeCode' | 'tervezettAtadasDatuma' | 'elkeszult', value: any) => {
    if (isViewOnly) return;
    const current = kezelesiTervFelso || [];
    const updated = [...current];
    updated[index] = { ...updated[index], [field]: value };
    setValue('kezelesiTervFelso', updated);
  };

  const addKezelesiTervAlso = () => {
    if (isViewOnly) return;
    const current = kezelesiTervAlso || [];
    setValue('kezelesiTervAlso', [
      ...current,
      { treatmentTypeCode: defaultTreatmentCode, tervezettAtadasDatuma: null, elkeszult: false }
    ]);
  };

  const removeKezelesiTervAlso = (index: number) => {
    if (isViewOnly) return;
    const current = kezelesiTervAlso || [];
    setValue('kezelesiTervAlso', current.filter((_, i) => i !== index));
  };

  const updateKezelesiTervAlso = (index: number, field: 'treatmentTypeCode' | 'tervezettAtadasDatuma' | 'elkeszult', value: any) => {
    if (isViewOnly) return;
    const current = kezelesiTervAlso || [];
    const updated = [...current];
    updated[index] = { ...updated[index], [field]: value };
    setValue('kezelesiTervAlso', updated);
  };

  const addKezelesiTervArcotErinto = () => {
    if (isViewOnly) return;
    const current = kezelesiTervArcotErinto || [];
    setValue('kezelesiTervArcotErinto', [
      ...current,
      { tipus: 'orrepitézis', elhorgonyzasEszkoze: null, tervezettAtadasDatuma: null, elkeszult: false }
    ]);
  };

  const removeKezelesiTervArcotErinto = (index: number) => {
    if (isViewOnly) return;
    const current = kezelesiTervArcotErinto || [];
    setValue('kezelesiTervArcotErinto', current.filter((_, i) => i !== index));
  };

  const updateKezelesiTervArcotErinto = (index: number, field: 'tipus' | 'elhorgonyzasEszkoze' | 'tervezettAtadasDatuma' | 'elkeszult', value: any) => {
    if (isViewOnly) return;
    const current = kezelesiTervArcotErinto || [];
    const updated = [...current];
    updated[index] = { ...updated[index], [field]: value };
    setValue('kezelesiTervArcotErinto', updated);
  };

  const handleToothToggle = (toothNumber: string) => {
    if (isViewOnly) return;

    const next = { ...implantatumok };
    if (toothNumber in next) delete next[toothNumber];
    else next[toothNumber] = '';
    setImplantatumok(next);
    setValue('meglevoImplantatumok', next, { shouldDirty: true });
  };

  const handleImplantatumDetailsChange = (toothNumber: string, details: string) => {
    if (isViewOnly) return;
    // A pozíció létezése és a szöveges leírás külön adat: üres leírás
    // esetén is megmarad az implantátum. Törölni a pozíció kapcsolójával lehet.
    const next = { ...implantatumok, [toothNumber]: details };
    setImplantatumok(next);
    setValue('meglevoImplantatumok', next, { shouldDirty: true });
  };

  // Háromállapotú toggle: üres → jelen → hiányzik → üres
  const handleToothStatusToggle = (toothNumber: string) => {
    if (isViewOnly) return;
    setFogak(prev => {
      const current = prev[toothNumber];
      const state = getToothState(current);
      
      if (state === 'empty') {
        // Üres → jelen (D/F kiválasztható, de még nincs kiválasztva)
        return { ...prev, [toothNumber]: {} };
      } else if (state === 'present') {
        // Jelen → hiányzik (M)
        return { ...prev, [toothNumber]: { status: 'M' } };
      } else {
        // Hiányzik → üres (törlés)
        const newState = { ...prev };
        delete newState[toothNumber];
        return newState;
      }
    });
  };

  // D vagy F kiválasztása amikor a fog jelen van
  const handleToothStatusSelect = (toothNumber: string, status: 'D' | 'F') => {
    if (isViewOnly) return;
    setFogak(prev => {
      const current = prev[toothNumber];
      const normalized = normalizeToothData(current);
      return { 
        ...prev, 
        [toothNumber]: { 
          status, 
          description: normalized?.description || '' 
        } 
      };
    });
  };

  const handleToothStatusDetailsChange = (toothNumber: string, details: string) => {
    if (isViewOnly) return;
    setFogak(prev => {
      const current = prev[toothNumber];
      const normalized = normalizeToothData(current);
      return { 
        ...prev, 
        [toothNumber]: { 
          status: normalized?.status, 
          description: details 
        } 
      };
    });
  };

  // Képernyőolvasónak szánt hibaösszegzés (aria-live) sikertelen mentésnél.
  const [errorAnnouncement, setErrorAnnouncement] = useState('');

  const announceFormErrors = useCallback((formErrors: FieldErrors<Patient>) => {
    const keys = Object.keys(formErrors);
    if (keys.length === 0) return;
    const messages = keys
      .map(key => (formErrors as Record<string, { message?: unknown } | undefined>)[key]?.message)
      .filter((m): m is string => typeof m === 'string');
    setErrorAnnouncement(
      `A mentés nem sikerült: ${keys.length} hibás mező. ${messages.join(' ')}`
    );
  }, []);

  // Manual submit - használja a RHF data paramétert
  const onSubmit = async () => {
    if (isViewOnly || savingSource === 'manual' || confirmingDiscard) return;
    setErrorAnnouncement('');
    try {
      await performSave('manual', getValues());
    } catch (error) {
      // Error already handled in performSave
    }
  };

  // Zod-validáció bukásakor a handleSubmit nem hívja az onSubmit-ot —
  // e nélkül a sikertelen mentés némán elhalna (se görgetés, se visszajelzés).
  const onInvalidSubmit = (formErrors: FieldErrors<Patient>) => {
    scrollToFirstInvalid();
    announceFormErrors(formErrors);
    showToast('Kérjük, javítsa ki a hibákat az űrlapban', 'error');
  };

  // Ctrl/Cmd+S = kézi mentés (a böngésző „oldal mentése" dialógusa helyett).
  useEffect(() => {
    if (isViewOnly) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        (document.getElementById('patient-form') as HTMLFormElement | null)?.requestSubmit();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isViewOnly]);

  // Keep the lock token and the draft in sync when a dependent action saves.
  const savePatientSilently = useCallback(async () => {
    const saved = await performSave('manual', getValues());
    if (!saved) throw new Error('A beteg mentése sikertelen.');
    return saved.id ?? null;
  }, [performSave, getValues]);

  const compareFieldValues = useCallback((field: keyof Patient, currentValue: any, originalValue: any): boolean => {
    // Normalize dates for comparison - do this BEFORE normalizeValue
    const dateFields: (keyof Patient)[] = ['szuletesiDatum', 'mutetIdeje', 'felvetelDatuma', 'balesetIdopont','halalDatum'];
    if (dateFields.includes(field)) {
      const currentDate = normalizeDate(currentValue);
      const originalDate = normalizeDate(originalValue);
      return currentDate !== originalDate;
    }

    // For arrays (like kezelesiTervFelso, kezelesiTervAlso, kezelesiTervArcotErinto), normalize dates inside
    const arrayFields: (keyof Patient)[] = ['kezelesiTervFelso', 'kezelesiTervAlso', 'kezelesiTervArcotErinto'];
    if (arrayFields.includes(field)) {
      const currentNormalizedStr = normalizeArray(currentValue);
      const originalNormalizedStr = normalizeArray(originalValue);
      return currentNormalizedStr !== originalNormalizedStr;
    }

    const currentNormalized = normalizeValue(currentValue);
    const originalNormalized = normalizeValue(originalValue);

    // For other arrays, use normalized comparison
    if (Array.isArray(currentNormalized) || Array.isArray(originalNormalized)) {
      const currentNormalizedStr = normalizeArray(currentNormalized);
      const originalNormalizedStr = normalizeArray(originalNormalized);
      return currentNormalizedStr !== originalNormalizedStr;
    }

    // For objects, use normalized comparison
    if (typeof currentNormalized === 'object' && typeof originalNormalized === 'object' && currentNormalized !== null && originalNormalized !== null) {
      const currentNormalizedStr = normalizeObject(currentNormalized);
      const originalNormalizedStr = normalizeObject(originalNormalized);
      return currentNormalizedStr !== originalNormalizedStr;
    }

    // For strings, trim and compare
    if (typeof currentNormalized === 'string' && typeof originalNormalized === 'string') {
      return currentNormalized.trim() !== originalNormalized.trim();
    }

    // For booleans and other primitives, direct comparison
    return currentNormalized !== originalNormalized;
  }, []);

  // Get list of unsaved changes with field names
  const getUnsavedChangesList = useCallback((): string[] => {
    if (isViewOnly) return [];
    
    // Use currentPatientRef for immediate access (updated synchronously after save)
    // Fall back to currentPatient state or patient prop
    const referencePatient = currentPatientRef.current || currentPatient || patient;
    const changes: string[] = [];
    
    // Field name mapping (camelCase to Hungarian display name)
    const fieldNames: Record<string, string> = {
      nev: 'Név',
      taj: 'TAJ szám',
      telefonszam: 'Telefonszám',
      szuletesiDatum: 'Születési dátum',
      nem: 'Nem',
      email: 'Email',
      cim: 'Cím',
      varos: 'Város',
      iranyitoszam: 'Irányítószám',
      beutaloOrvos: 'Beutaló orvos',
      beutaloIntezmeny: 'Beutaló intézmény',
      beutaloIndokolas: 'Beutaló indokolás',
      mutetIdeje: 'Műtét ideje',
      szovettaniDiagnozis: 'Szövettani diagnózis',
      nyakiBlokkdisszekcio: 'Nyaki blokkdisszekció',
      alkoholfogyasztas: 'Alkoholfogyasztás',
      dohanyzasSzam: 'Dohányzás',
      kezelesreErkezesIndoka: 'Kezelésre érkezés indoka',
      maxilladefektusVan: 'Maxilladefektus',
      brownFuggolegesOsztaly: 'Brown függőleges osztály',
      brownVizszintesKomponens: 'Brown vízszintes komponens',
      mandibuladefektusVan: 'Mandibuladefektus',
      kovacsDobakOsztaly: 'Kovács-Dobák osztály',
      maxillaDefektusRaszter: 'Maxilladefektus kiterjedése (raszter)',
      mandibulaDefektusRaszter: 'Mandibuladefektus kiterjedése (raszter)',
      nyelvmozgásokAkadályozottak: 'Nyelvmozgások akadályozottak',
      gombocosBeszed: 'Gombócos beszéd',
      nyalmirigyAllapot: 'Nyálmirigy állapot',
      radioterapia: 'Radioterápia',
      radioterapiaDozis: 'Radioterápia dózis',
      radioterapiaDatumIntervallum: 'Radioterápia dátumintervallum',
      chemoterapia: 'Kemoterápia',
      chemoterapiaLeiras: 'Kemoterápia leírás',
      kezeleoorvos: 'Kezelőorvos',
      kezeleoorvosIntezete: 'Kezelőorvos intézete',
      felvetelDatuma: 'Felvétel dátuma',
      felsoFogpotlasVan: 'Felső fogpótlás van',
      alsoFogpotlasVan: 'Alsó fogpótlás van',
      meglevoImplantatumok: 'Meglévő implantátumok',
      meglevoFogak: 'Meglévő fogak',
      vanBeutalo: 'Van beutaló',
    };
    
    if (referencePatient?.id) {
      // Check vanBeutalo state
      // Note: kezelesreErkezesIndoka is independent, not part of beutaló
      const savedVanBeutalo = hasReferral(referencePatient);
      if (vanBeutalo !== savedVanBeutalo) {
        changes.push(fieldNames.vanBeutalo || 'Van beutaló');
      }
      
      // Check implantatumok and fogak
      const originalImplantatumok = referencePatient.meglevoImplantatumok || {};
      const originalFogak = referencePatient.meglevoFogak || {};
      const implantatumokChanged = normalizeObject(implantatumok) !== normalizeObject(originalImplantatumok);
      const fogakChanged = normalizeObject(fogak) !== normalizeObject(originalFogak);
      
      if (implantatumokChanged) {
        changes.push(fieldNames.meglevoImplantatumok || 'Meglévő implantátumok');
      }
      if (fogakChanged) {
        changes.push(fieldNames.meglevoFogak || 'Meglévő fogak');
      }
      
      // Check form fields
      const keyFields: (keyof Patient)[] = [
          'kortortenetiOsszefoglalo', 'szakorvosiVelemény',
        'nev', 'taj', 'telefonszam', 'email', 'szuletesiDatum', 'nem',
        'cim', 'varos', 'iranyitoszam',
        'beutaloOrvos', 'beutaloIntezmeny', 'beutaloIndokolas', 'mutetIdeje',
        'szovettaniDiagnozis', 'nyakiBlokkdisszekcio',
        'radioterapia', 'radioterapiaDozis', 'radioterapiaDatumIntervallum',
        'chemoterapia', 'chemoterapiaLeiras',
        'alkoholfogyasztas', 'dohanyzasSzam', 'kezelesreErkezesIndoka',
        'maxilladefektusVan', 'brownFuggolegesOsztaly', 'brownVizszintesKomponens',
        'mandibuladefektusVan', 'kovacsDobakOsztaly',
        'maxillaDefektusRaszter', 'mandibulaDefektusRaszter',
        'nyelvmozgásokAkadályozottak', 'gombocosBeszed', 'nyalmirigyAllapot',
        'tnmStaging',
        'felsoFogpotlasVan', 'felsoFogpotlasMikor', 'felsoFogpotlasKeszito',
        'felsoFogpotlasElegedett', 'felsoFogpotlasProblema', 'felsoFogpotlasTipus', 'felsoFogpotlasTipusok',
        'alsoFogpotlasVan', 'alsoFogpotlasMikor', 'alsoFogpotlasKeszito',
        'alsoFogpotlasElegedett', 'alsoFogpotlasProblema', 'alsoFogpotlasTipus', 'alsoFogpotlasTipusok',
        'fabianFejerdyProtetikaiOsztalyFelso', 'fabianFejerdyProtetikaiOsztalyAlso',
        'fabianFejerdyProtetikaiOsztaly',
        'kezeleoorvos', 'kezeleoorvosIntezete', 'felvetelDatuma',
        'nemIsmertPoziciokbanImplantatum', 'nemIsmertPoziciokbanImplantatumRészletek',
        'kezelesiTervFelso', 'kezelesiTervAlso', 'kezelesiTervArcotErinto',
        'balesetIdopont', 'balesetEtiologiaja', 'balesetEgyeb',
        'primerMutetLeirasa', 'bno', 'diagnozis',
        'veleszuletettRendellenessegek', 'veleszuletettMutetekLeirasa'
      ];
      
      keyFields.forEach(field => {
        const currentValue = formValues[field];
        const originalValue = referencePatient[field];
        if (compareFieldValues(field, currentValue, originalValue)) {
          const fieldName = fieldNames[field] || field;
          changes.push(fieldName);
        }
      });
    }

    return changes;
  }, [isViewOnly, patient, currentPatient, implantatumok, fogak, formValues, compareFieldValues, vanBeutalo]);

  const [ohipDirty, setOhipDirty] = useState(false);

  const beforeLeave = useCallback<BeforeLeave>(async (reason) => {
    if (isViewOnly) return true;
    if (confirmingDiscard) return false;
    if (isNewPatient && savingSource) {
      showToast('A beteg mentése még folyamatban van. Várja meg a befejezését.', 'info');
      return false;
    }
    if (isNewPatient && hasUnsavedChanges) {
      return confirmDialog('A beteg még nincs elmentve. Kilépéskor a megadott adatok elvesznek.', {
        title: 'Kilép mentés nélkül?', confirmText: 'Kilépés', cancelText: 'Maradok', type: 'warning',
      });
    }
    if (!await flushPendingSave()) {
      if (reason === 'logout') {
        return confirmDialog('A mentés nem sikerült. Ha most kijelentkezik, a nem mentett módosítások elvesznek.', {
          title: 'Kijelentkezik mentés nélkül?', confirmText: 'Kijelentkezés', cancelText: 'Maradok', type: 'warning',
        });
      }
      showToast('A módosítások nem menthetők. Ellenőrizze az adatokat, és próbálja újra a mentést.', 'error');
      return false;
    }
    if (ohipDirty) {
      return confirmDialog('Az OHIP-14 válaszai még nincsenek elmentve. Kilépéskor elvesznek.', {
        title: 'Elveti a kérdőív válaszait?', confirmText: 'Válaszok elvetése', cancelText: 'Folytatom a kitöltést', type: 'warning',
      });
    }
    return true;
  }, [isViewOnly, isNewPatient, hasUnsavedChanges, flushPendingSave, ohipDirty, confirmDialog, showToast, savingSource, confirmingDiscard]);

  useEffect(() => {
    if (!beforeLeaveRef) return;
    beforeLeaveRef.current = beforeLeave;
    return () => { beforeLeaveRef.current = null; };
  }, [beforeLeaveRef, beforeLeave]);

  useUnsavedNavigation({
    dirty: hasUnsavedChanges || ohipDirty,
    saving: !!savingSource,
    beforeLeave,
    navigate: href => router.push(href),
  });
  useEffect(() => {
    if (!unsavedChangesRef) return;
    unsavedChangesRef.current = () => Boolean(savingSource) || hasUnsavedChanges || ohipDirty;
    return () => { unsavedChangesRef.current = null; };
  }, [unsavedChangesRef, savingSource, hasUnsavedChanges, ohipDirty]);

  const confirmDeathDate = async (date: string | null) => {
    const identifier = [patient?.nev, patient?.taj, patient?.szuletesiDatum].filter(Boolean).join(' · ');
    const confirmed = await confirmDialog(
      date
        ? `${identifier}\nHalál dátuma: ${date}\nA mentés lezárja az összes nyitott epizódot és feladatot, és érvényteleníti a nyitott időpontkéréseket. A lezárás nem vonható vissza automatikusan.`
        : `${identifier}\nA halálozási dátum törlése nem nyitja újra a lezárt epizódokat, feladatokat vagy időpontkéréseket.`,
      { title: date ? 'Lezárja a beteg ellátását?' : 'Törli a halálozási dátumot?',
        confirmText: date ? 'Ellátás lezárása' : 'Dátum törlése', cancelText: 'Mégse', type: 'danger' }
    );
    if (!confirmed) return false;
    try {
      const result = await performSave('manual', getValues(), 0, date);
      if (!result) return false;
      setValue('halalDatum', result.halalDatum ?? null);
      showToast(date ? 'A beteg ellátása lezárva.' : 'A halálozási dátum törölve.', 'success');
      return true;
    } catch {
      return false;
    }
  };

  const confirmRefresh = async () => {
    const changes = getUnsavedChangesList().join(', ');
    const confirmed = await confirmDialog(
      'A szerver adatai felülírják a nem mentett helyi módosításokat, a fogazati státuszt és az implantátumokat is.' +
        (changes ? `\nÉrintett mezők: ${changes}` : ''),
      { title: 'Elveti a helyi módosításokat?', confirmText: 'Elvetés és frissítés', cancelText: 'Megtartom a módosításokat', type: 'warning' }
    );
    if (confirmed) await conflict.refreshPatient();
  };

  const handleCancel = async () => {
    if (savingSource || confirmingDiscard) return;
    if (isViewOnly) {
      onCancel();
      return;
    }
    
    // Check if there are unsaved changes
    if (hasUnsavedChanges || ohipDirty) {
      const changes = getUnsavedChangesList();
      if (ohipDirty) changes.push('OHIP-14');
      let message = 'Van nem mentett változás az űrlapban. Biztosan bezárja az űrlapot? A változások elvesznek.';
      
      if (changes.length > 0) {
        const changesList = changes.slice(0, 10).join(', '); // Limit to 10 items
        const moreText = changes.length > 10 ? ` és még ${changes.length - 10} további` : '';
        message = `Van nem mentett változás az űrlapban:\n\n${changesList}${moreText}\n\nBiztosan bezárja az űrlapot? A változások elvesznek.`;
      }
      
      setConfirmingDiscard(true);
      try {
        if (!await confirmDialog(message, {
          title: 'Nem mentett változások',
          confirmText: 'Elvetés és bezárás',
          cancelText: 'Mégse',
          type: 'warning',
        })) return;
        // A scoped form returns via browser history. Its guard must not submit
        // changes that were just discarded, even when the form remains mounted.
        if (saveScope && currentPatientRef.current) {
          reset(currentPatientRef.current);
          applyRefreshedPatient(currentPatientRef.current);
          conflict.resetConflictState();
        }
      } finally {
        setConfirmingDiscard(false);
      }
    }
    
    onCancel();
  };

  // Format TAJ number as XXX-XXX-XXX
  const formatTAJ = (value: string): string => {
    // Remove all non-digits
    const digits = value.replace(/\D/g, '');
    // Limit to 9 digits
    const limited = digits.slice(0, 9);
    // Format as XXX-XXX-XXX
    if (limited.length <= 3) {
      return limited;
    } else if (limited.length <= 6) {
      return `${limited.slice(0, 3)}-${limited.slice(3)}`;
    } else {
      return `${limited.slice(0, 3)}-${limited.slice(3, 6)}-${limited.slice(6)}`;
    }
  };

  const handleTAJChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isViewOnly) return;
    const formatted = formatTAJ(e.target.value);
    setValue('taj', formatted, { shouldValidate: true, shouldDirty: true });
  };

  // Handle phone number input change
  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (isViewOnly) return;
    const formatted = formatPatientPhone(e.target.value);
    setValue('telefonszam', formatted, { shouldValidate: true, shouldDirty: true });
  };

  const selectedIndok = watch('kezelesreErkezesIndoka');

  // Section navigation
  const breakpoint = useBreakpoint();
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  
  // Filter sections based on showOnlySections (OHIP-14 csak mentett betegnél)
  const visibleSections = useMemo(() => minimalNewPatient ? [] : (
    showOnlySections && showOnlySections.length > 0
      ? allSections.filter((s) => showOnlySections.includes(s.id))
      : allSections
  ).filter((s) => s.id !== 'ohip14' || !!patientId), [minimalNewPatient, showOnlySections, patientId]);

  // Get active section index
  const activeIndex = visibleSections.findIndex(s => s.id === activeSectionId);

  // Track active section based on scroll position
  useEffect(() => {
    const handleScroll = () => {
      const sections = visibleSections.map(s => ({
        id: s.id,
        element: document.getElementById(`section-${s.id}`),
      })).filter(s => s.element);

      if (sections.length === 0) return;

      const scrollPosition = window.scrollY + (breakpoint === 'mobile' ? 100 : 150);
      
      for (let i = sections.length - 1; i >= 0; i--) {
        const section = sections[i];
        if (section.element && section.element.offsetTop <= scrollPosition) {
          setActiveSectionId(section.id);
          break;
        }
      }
    };

    // Set initial active section
    if (visibleSections.length > 0 && !activeSectionId) {
      setActiveSectionId(visibleSections[0].id);
    }

    window.addEventListener('scroll', handleScroll, { passive: true });
    handleScroll(); // Initial check

    return () => {
      window.removeEventListener('scroll', handleScroll);
    };
  }, [visibleSections, activeSectionId, breakpoint]);

  // Calculate section errors (using existing errors from useForm)
  const sectionErrors: Record<string, number> = useMemo(() => {
    const sectionErrorCounts: Record<string, number> = {};
    visibleSections.forEach(section => {
      sectionErrorCounts[section.id] = 0;
    });

    // Count errors by section
    if (errors) {
      Object.keys(errors).forEach(fieldName => {
        const sectionId = fieldToSectionMap[fieldName] || 'betegvizsgalat'; // Default to betegvizsgalat if not mapped
        if (visibleSections.some(s => s.id === sectionId)) {
          sectionErrorCounts[sectionId] = (sectionErrorCounts[sectionId] || 0) + 1;
        }
      });
    }

    return sectionErrorCounts;
  }, [visibleSections, errors]);

  // Scroll to first invalid field
  const scrollToFirstInvalid = useCallback(() => {
    if (!errors || Object.keys(errors).length === 0) return;

    // Find first error field
    const firstErrorField = Object.keys(errors)[0];
    const sectionId = fieldToSectionMap[firstErrorField] || 'betegvizsgalat';
    
    // First scroll to section
    const sectionElement = document.getElementById(`section-${sectionId}`);
    if (sectionElement) {
      const headerOffset = breakpoint === 'mobile' ? 100 : 150;
      const elementPosition = sectionElement.getBoundingClientRect().top;
      const offsetPosition = elementPosition + (window.scrollY || window.pageYOffset) - headerOffset;
      window.scrollTo({
        top: offsetPosition,
        behavior: 'smooth',
      });
    }

    // Then scroll to field
    setTimeout(() => {
      const fieldElement = document.querySelector(`[name="${firstErrorField}"]`);
      if (fieldElement) {
        fieldElement.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // Focus the field
        (fieldElement as HTMLElement).focus();
      }
    }, 300);
  }, [errors, breakpoint]);

  return (
    <div
      className={saveScope && !editProfile ? 'relative min-w-0' : `${minimalNewPatient ? '' : 'p-3 sm:p-6'} relative ${
        isViewOnly
          ? 'pb-[max(5rem,calc(5rem+env(safe-area-inset-bottom)))] sm:pb-24'
          : /* Mobil: alsó nav + fix CTA (akár 2 soros „Következő szekció”); desktop: egy soros CTA + lélegző tér */
          'max-md:pb-[calc(12rem+env(safe-area-inset-bottom,0px))] md:pb-40'
      }`}
    >
      {saveScope ? <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {saveScope==='documents' && <h2 className="text-xl font-semibold">Dokumentumok</h2>}
        {patient?.id && userRole!=='technikus' && <Link href={`/patients/${patient.id}/history`}
          className="ml-auto inline-flex min-h-[44px] items-center gap-2 text-sm font-medium text-teal-800 hover:underline dark:text-teal-200">
          <History aria-hidden size={16}/>Életút
        </Link>}
      </div> : !minimalNewPatient && <div className="flex justify-between items-center mb-6">
        <div className="flex items-center gap-4">
          <h3 className="text-2xl font-bold text-gray-900 dark:text-gray-100">
            {isViewOnly ? 'Beteg megtekintése' : patient ? 'Beteg szerkesztése' : 'Új beteg'}
          </h3>
          {patient?.id && (
            <button
              onClick={async () => { if (await beforeLeave()) router.push(`/patients/${patient.id}/history`); }}
              className="flex items-center gap-2 px-3 py-1.5 text-sm text-purple-600 dark:text-purple-300 hover:text-purple-700 hover:bg-purple-50 dark:hover:bg-purple-950/40 rounded-lg transition-colors"
              title="Változások megtekintése"
            >
              <History className="w-4 h-4" />
              <span className="hidden sm:inline">Életút</span>
            </button>
          )}
        </div>
        <button
          onClick={handleCancel}
          className="text-gray-400 dark:text-gray-500 hover:text-gray-600 dark:hover:text-gray-400"
          aria-label="Betegkarton bezárása"
          data-patient-form-cancel
        >
          <X className="w-6 h-6" />
        </button>
      </div>}

      {/* Szakasz-navigáció: xl+ képernyőn bal oldali tartalomjegyzék-sáv, alatta felső sáv/mobil lenyíló */}
      <div className="xl:flex xl:items-start xl:gap-6">
        {!minimalNewPatient && (!saveScope || editProfile) && visibleSections.length > 1 && (
          <PatientFormSectionNavigation
            sections={visibleSections}
            activeSectionId={activeSectionId}
            onSectionChange={setActiveSectionId}
            sectionErrors={sectionErrors}
            variant="rail"
            className="hidden xl:block xl:w-56 xl:flex-shrink-0 xl:sticky xl:top-20 self-start"
          />
        )}
        <div className="min-w-0 xl:flex-1">
          {!minimalNewPatient && (!saveScope || editProfile) && visibleSections.length > 1 && (
            <PatientFormSectionNavigation
              sections={visibleSections}
              activeSectionId={activeSectionId}
              onSectionChange={setActiveSectionId}
              sectionErrors={sectionErrors}
              variant="bar"
              className="xl:hidden"
            />
          )}

      {/* Auto-save conflict banner */}
      {conflict.showConflictBanner && 
       conflict.lastSaveErrorRef.current instanceof ApiError && 
       conflict.lastSaveErrorRef.current.status === 409 && 
       conflict.lastSaveErrorRef.current.code === 'STALE_WRITE' && (
        <div className="mb-4 bg-amber-50 dark:bg-amber-950/40 border-l-4 border-amber-400 p-4 rounded-md">
          <div className="flex items-start justify-between">
            <div className="flex items-start">
              <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-300 mr-3 mt-0.5 flex-shrink-0" />
              <div className="flex-1">
                <h4 className="text-sm font-semibold text-amber-800 dark:text-amber-300 mb-1">
                  Konfliktus észlelve
                </h4>
                <p className="text-sm text-amber-700 dark:text-amber-300 mb-3">
                  Másik felhasználó módosította a beteg adatait közben. Kérjük, frissítse az adatokat a legfrissebb verzió betöltéséhez.
                </p>
                <button
                  type="button"
                  onClick={confirmRefresh}
                  className="text-sm bg-amber-600 hover:bg-amber-700 text-white px-4 py-2 rounded-md transition-colors"
                >
                  Helyi módosítások elvetése és frissítés…
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => conflict.dismissBanner()}
              className="text-amber-600 dark:text-amber-400 hover:text-amber-800 dark:hover:text-amber-300 ml-4"
              aria-label="Banner bezárása"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      )}



      {/* Sikertelen mentés hibaösszegzése képernyőolvasónak */}
      <div aria-live="assertive" role="alert" className="sr-only">
        {errorAnnouncement}
      </div>

      <form noValidate id="patient-form" onSubmit={handleSubmit(onSubmit, onInvalidSubmit)} className="space-y-8">
        {/* LEHETSÉGES DUPLIKÁTUM (csak új betegnél) */}
        {!isViewOnly && !patientId && <DuplicateWarningCard matches={duplicateMatches} />}

        {/* ALAPADATOK */}
        {shouldShowSection('alapadatok') && (
          <AlapadatokSection
            alwaysEditing={editProfile}
            register={register}
            watch={watch}
            errors={errors}
            isViewOnly={isViewOnly}
            handleTAJChange={handleTAJChange}
            handlePhoneChange={handlePhoneChange}
            sectionErrors={sectionErrors}
            userRole={userRole}
            tajChecksumWarning={tajHasChecksumError(formValues.taj)}
            minimalNewPatient={minimalNewPatient}
          />
        )}

        {/* SZEMÉLYES ADATOK */}
        {shouldShowSection('szemelyes') && (
          <SzemelyesAdatokSection
            alwaysEditing={editProfile}
            register={register}
            watch={watch}
            setValue={setValue}
            errors={errors}
            isViewOnly={isViewOnly}
            sectionErrors={sectionErrors}
            userRole={userRole}
            compactPersonalFields={minimalNewPatient}
            key={patient?.id}
            onConfirmDeathDate={patient?.id && !isViewOnly ? confirmDeathDate : undefined}
          />
        )}

        {/* BEUTALÓ */}
        {shouldShowSection('beutalo') && (
          <BeutaloSection
            alwaysEditing={editProfile}
            register={register}
            watch={watch}
            isViewOnly={isViewOnly}
            vanBeutalo={vanBeutalo}
            onVanBeutaloChange={async () => {
              if (vanBeutalo && hasReferral(getValues())) {
                if (!await confirmDialog('A beutaló kikapcsolása törli az orvos, az intézmény és az indokolás adatait.', {
                  title: 'Törli a beutaló adatait?', confirmText: 'Törlés', cancelText: 'Mégse', type: 'warning',
                })) return;
                for (const field of ['beutaloOrvos', 'beutaloIntezmeny', 'beutaloIndokolas'] as const) {
                  setValue(field, null, { shouldDirty: true });
                }
              }
              setVanBeutalo(!vanBeutalo);
            }}
            doctorOptions={doctorOptions}
            institutionOptions={institutionOptions}
          />
        )}

        {/* ANAMNÉZIS */}
        {shouldShowSection('anamnezis') && (
          <AnamnezisSection
            register={register}
            watch={watch}
            setValue={setValue}
            errors={errors}
            isViewOnly={isViewOnly}
            selectedIndok={selectedIndok}
            radioterapia={radioterapia}
            chemoterapia={chemoterapia}
            sectionErrors={sectionErrors}
          />
        )}

        {/* BETEGVIZSGÁLAT */}
        {shouldShowSection('betegvizsgalat') && (
          <BetegvizsgalatSection
            register={register}
            watch={watch}
            setValue={setValue}
            errors={errors}
            isViewOnly={isViewOnly}
            fogak={fogak}
            setFogak={setFogak}
            handleToothStatusToggle={handleToothStatusToggle}
            handleToothStatusSelect={handleToothStatusSelect}
            handleToothStatusDetailsChange={handleToothStatusDetailsChange}
            felsoFogpotlasVan={felsoFogpotlasVan}
            felsoFogpotlasElegedett={felsoFogpotlasElegedett}
            alsoFogpotlasVan={alsoFogpotlasVan}
            alsoFogpotlasElegedett={alsoFogpotlasElegedett}
            patientId={patientId}
            currentPatientName={currentPatient?.nev}
            patient={patient}
            showToast={showToast}
            sectionErrors={sectionErrors}
            onPatientLockTokenRefreshed={handlePatientLockTokenRefreshed}
          />
        )}

        {/* MEGLÉVŐ IMPLANTÁTUMOK */}
        {shouldShowSection('betegvizsgalat') && (
          <ImplantatumokSection
            register={register}
            watch={watch}
            isViewOnly={isViewOnly}
            implantatumok={implantatumok}
            handleToothToggle={handleToothToggle}
            handleImplantatumDetailsChange={handleImplantatumDetailsChange}
            nemIsmertPoziciokbanImplantatum={nemIsmertPoziciokbanImplantatum}
          />
        )}

        {/* OHIP-14 Kérdőív */}
        {shouldShowSection('ohip14') && patientId && (
        <div id="section-ohip14" className="card scroll-mt-20 sm:scroll-mt-24">
          <OHIP14Section patientId={patientId} episodeId={episodeId??undefined} isViewOnly={isViewOnly} onDirtyChange={setOhipDirty} onSaved={onCompletenessChange} />
        </div>
        )}

        {/* Documents Section */}
        {shouldShowSection('adminisztracio') && (
        <div id="section-adminisztracio" className="scroll-mt-20 sm:scroll-mt-24">
          <PatientDocuments
            episodeId={episodeId} clinicalReviewId={clinicalReviewId}
            patientId={patientId}
            patientName={currentPatient?.nev ?? null}
            isViewOnly={isViewOnly}
            canUpload={userRole === 'admin' || userRole === 'fogpótlástanász' || userRole === 'beutalo_orvos'}
            canDelete={userRole === 'admin'}
            onSavePatientBeforeUpload={!isViewOnly ? savePatientSilently : undefined}
            isPatientDirty={!isViewOnly && hasUnsavedChanges}
            highlightDocumentId={highlightDocumentId}
            onChanged={onCompletenessChange}
          />
        </div>
        )}

        {/* Méltányossági kérelemhez szükséges adatok */}
        {shouldShowSection('adminisztracio') && patientId && !isViewOnly && (
          <MeltanyossagiSection
            episodeId={episodeId} clinicalReviewId={clinicalReviewId}
            watch={watch}
            isViewOnly={isViewOnly}
            patientId={patientId}
            currentPatientName={currentPatient?.nev}
            showToast={showToast}
          />
        )}

        {/* Árajánlatkérő laborba */}
        {shouldShowSection('adminisztracio') && patientId && (
          <ResearchConsentSection
            patientId={patientId}
            isViewOnly={isViewOnly}
            showToast={showToast}
          />
        )}

        {canSeeTasks && shouldShowSection('adminisztracio') && patientId && (
          <PatientQuickTaskBlock patientId={patientId} />
        )}

        {shouldShowSection('adminisztracio') && patientId && (
          // Technicians can manage lab quotes via their own API, while
          // the masked patient record must remain read-only.
          <ArajanlatkeroSection
            isViewOnly={isViewOnly && userRole !== 'technikus'}
            patientId={patientId}
            userRole={userRole}
            labQuoteRequests={labQuoteRequests}
            setLabQuoteRequests={setLabQuoteRequests}
            newQuoteSzoveg={newQuoteSzoveg}
            setNewQuoteSzoveg={setNewQuoteSzoveg}
            newQuoteDatuma={newQuoteDatuma}
            setNewQuoteDatuma={setNewQuoteDatuma}
            currentPatientName={currentPatient?.nev}
            confirmDialog={confirmDialog}
            showToast={showToast}
          />
        )}

        {shouldShowSection('idopont') && ['admin', 'fogpótlástanász', 'beutalo_orvos'].includes(userRole) && (
          <div id="section-idopont" className="scroll-mt-24">
            {patientId ? <PatientFormAppointments key={JSON.stringify([patientId, episodeId])}
              patientId={patientId} patientName={currentPatient?.nev} episodeId={episodeId} deceased={!!currentPatient?.halalDatum} />
              : <p>A kezelési terv és az időpontok a beteg mentése után érhetők el.</p>}
          </div>
        )}

        {/* STÁDIUM — utolsó szekció a menüben; új betegnél mentés után epizód + stádium */}
        {shouldShowSection('stadium') && (
        <div id="section-stadium" className="card scroll-mt-20 sm:scroll-mt-24">
          {patientId ? (
            <PatientStageSection patientId={patientId} patientName={currentPatient?.nev || null} />
          ) : (
            <div className="bg-white dark:bg-gray-900 rounded-lg border border-gray-200 dark:border-gray-800 p-4 sm:p-6">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-gray-100 flex items-center gap-2 mb-2">
                <Calendar className="w-5 h-5 text-medical-primary" />
                Betegstádium és ellátási epizód
              </h3>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
                Az új ellátási epizód megnyitása és a stádiumok beállítása a beteg első mentése után
                lehetséges (ekkor jön létre a betegazonosító). Ezután itt rövid összefoglalót lát, a
                részletes epizód- és stádiumkezeléshez nyissa meg a Stádiumok oldalt — így a beutaló
                orvosok is ugyanazt az utat használhatják.
              </p>
              {!isViewOnly && (
                <p className="text-sm text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border border-amber-100 dark:border-amber-900 rounded-md px-3 py-2">
                  Mentse az űrlapot az alsó sáv <strong>„Beteg mentése”</strong> gombjával, majd térjen vissza ide, vagy
                  válassza a „Stádium beállítása / Részletek” lehetőséget. Ebben a szakaszban nincs másik mentés gomb.
                </p>
              )}
            </div>
          )}
        </div>
        )}

        {/* View-only mode close button */}
        {isViewOnly && (
          <div className="pt-6 border-t border-gray-200 dark:border-gray-800">
            <div className="flex justify-end">
              <button
                type="button"
                onClick={handleCancel}
                className="btn-secondary"
                aria-label="Betegkarton bezárása"
          data-patient-form-cancel
              >
                Bezárás
              </button>
            </div>
          </div>
        )}
      </form>
        </div>
      </div>

      {/* Manual save conflict modal */}
      <ConflictModal
        showConflictModal={conflict.showConflictModal}
        conflictError={conflict.conflictError}
        onDismiss={() => conflict.dismissModal()}
        onRefresh={confirmRefresh}
        onOverwrite={(userRole === 'admin' || userRole === 'fogpótlástanász') ? async () => {
          const confirmed = await confirmDialog(
            'Biztosan felülírja a közben történt módosításokat? A fogazati státusz a szerver ' +
              'aktuális állapotával indul (pl. egy időközben lezárt fog-kezelés vetítése megmarad), ' +
              'a többi mező viszont az itt látható értékekkel íródik felül. Ez a művelet nem vonható vissza.',
            { title: 'Felülírás megerősítése', type: 'warning' }
          );
          if (!confirmed) return;

          if (!patientId) return;
          try {
            const refreshResponse = await fetch(`/api/patients/${patientId}`, {
              credentials: 'include',
            });
            if (!refreshResponse.ok) {
              showToast('Hiba az adatok frissítésekor', 'error');
              return;
            }
            const refreshed = await refreshResponse.json();
            // A friss szerver-verzió updatedAt-jét KELL If-Match-ként küldeni,
            // különben a felülírás megint elavult tokennel megy és újra 409-et
            // dob. A buildSavePayload a form updatedAt-jét (a régit) vinné, ezért
            // felülírjuk a frissen lekért szerver-verzióval.
            const freshPatient = (refreshed?.patient ?? refreshed) as Patient | undefined;
            const freshUpdatedAt = freshPatient?.updatedAt;

            // A FOGTÉRKÉPET a szerverről vesszük, nem a lokális állapotból. A konfliktus
            // tipikus forrása itt már nem másik felhasználó, hanem a szerver saját
            // fogkezelés-vetítése; a lokális (lezárás előtti) térképet friss tokennel
            // visszaírni pont az a néma felülírás lenne, ami ellen a CAS-kapu szól —
            // csak épp legálisan átjutna rajta, és a dental_status_snapshots-szal
            // ellentmondó idővonalat hagyna.
            const serverFogak = (freshPatient?.meglevoFogak ?? fogakRef.current) as Record<string, ToothStatus>;

            const currentFormData = getValues();
            const payload = buildSavePayload(
              currentFormData,
              serverFogak,
              implantatumokRef.current,
              vanBeutaloRef.current,
              patientId
            );
            if (freshUpdatedAt) payload.updatedAt = freshUpdatedAt;
            setFogak(serverFogak);

            const saved = await savePatient(payload, { source: 'manual', scope:saveScope });
            updateCurrentPatient(saved);
            reset(saved);
            applyRefreshedPatient(saved);
            conflict.resetConflictState();
            showToast('Adatok felülírva', 'success');
          } catch (error) {
            console.error('Error overwriting patient:', error);
            showToast('Hiba a felülírás során', 'error');
          }
        } : null}
        userRole={userRole}
      />

      {/* Sticky Submit Bar */}
      {!isViewOnly && (!saveScope || editProfile || hasUnsavedChanges || savingSource || lastAutoSaveError) && (
        <StickySubmitBar
          scoped={!!saveScope && !editProfile}
          patient={patient}
          breakpoint={breakpoint}
          visibleSections={visibleSections}
          activeSectionId={activeSectionId}
          setActiveSectionId={setActiveSectionId}
          handleCancel={handleCancel}
          isSaving={savingSource === 'manual'}
          isAutoSaving={savingSource === 'auto'}
          lastSavedAt={lastSavedAt}
          autoSaveError={lastAutoSaveError}
          onRetryAutoSave={() => {
            performSave('manual', getValues()).catch(() => {});
          }}
        />
      )}
    </div>
  );
}
