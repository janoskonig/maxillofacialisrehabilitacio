'use client';

import { useState, useEffect, useMemo } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { MessageCircle, ChevronDown, ChevronUp, AlertCircle, Bug, Lightbulb, Mail, Send, ArrowUp, ArrowDown, User, LogIn, Search, UserCircle, UserX, UserCheck } from 'lucide-react';
import { resetUserSession } from '@/lib/auth';
import { useStaffUser } from '@/contexts/StaffUserContext';

type UserRole = 'admin' | 'fogpótlástanász' | 'technikus' | 'beutalo_orvos';
type FeedbackPriority = 'critical' | 'high' | 'medium' | 'low';

type UserRow = {
  id: string;
  email: string;
  doktor_neve?: string | null;
  role: UserRole;
  active: boolean;
  /** Admin általi inaktiválás (100-as migráció); active=false + null = jóváhagyásra váró regisztráció. */
  deactivated_at: string | null;
  deactivated_by: string | null;
  restricted_view: boolean;
  intezmeny: string | null;
  hozzaferes_indokolas: string | null;
  created_at: string;
  updated_at: string;
  last_login: string | null;
  last_activity: string | null;
  last_activity_action: string | null;
  last_activity_detail: string | null;
};

type Feedback = {
  id: string;
  user_email: string | null;
  type: 'bug' | 'error' | 'crash' | 'suggestion' | 'other';
  title: string | null;
  description: string;
  error_log: string | null;
  error_stack: string | null;
  user_agent: string | null;
  url: string | null;
  status: 'open' | 'in_progress' | 'resolved' | 'closed';
  priority: FeedbackPriority;
  priority_score: number;
  priority_reasons: string[];
  triaged_at: string | null;
  admin_response: string | null;
  admin_note: string | null;
  ai_draft_response: string | null;
  ai_draft_at: string | null;
  responded_at: string | null;
  responded_by: string | null;
  created_at: string;
  updated_at: string;
};

export function UserManagementTab() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const linkedFeedbackId = searchParams.get('feedback');
  const [users, setUsers] = useState<UserRow[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  // A lista-lekérés hibája (401/500) NE tűnjön „nincs felhasználó"-nak: a
  // szerver üzenete + a correlationId látszik, hogy a logban visszakereshető legyen.
  const [usersError, setUsersError] = useState<string | null>(null);
  const [usage, setUsage] = useState<Array<{ user_email: string; last_seen: string | null; last_7d: number; last_30d: number; last_90d: number }>>([]);
  const [usageLoading, setUsageLoading] = useState(false);
  const [feedback, setFeedback] = useState<Feedback[]>([]);
  const [feedbackLoading, setFeedbackLoading] = useState(false);
  const [feedbackStatusFilter, setFeedbackStatusFilter] = useState(
    searchParams.get('feedbackStatus') || ''
  );
  const [feedbackPriorityFilter, setFeedbackPriorityFilter] = useState(
    searchParams.get('feedbackPriority') || ''
  );
  const [expandedFeedback, setExpandedFeedback] = useState<Set<string>>(new Set());
  const [responseDraft, setResponseDraft] = useState<Record<string, string>>({});
  const [noteDraft, setNoteDraft] = useState<Record<string, string>>({});
  const [notifyReporter, setNotifyReporter] = useState<Record<string, boolean>>({});
  const [savingFeedback, setSavingFeedback] = useState<string | null>(null);

  const [selectedUserId, setSelectedUserId] = useState('');
  const [impersonating, setImpersonating] = useState(false);

  const [patientSearchQuery, setPatientSearchQuery] = useState('');
  const [patients, setPatients] = useState<Array<{ id: string; nev: string; taj: string | null; email: string | null }>>([]);
  const [patientsLoading, setPatientsLoading] = useState(false);
  const [patientSearchFailed, setPatientSearchFailed] = useState(false);
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [selectedPatientId, setSelectedPatientId] = useState('');
  const [impersonatingPatient, setImpersonatingPatient] = useState(false);

  const [emailRoles, setEmailRoles] = useState<string[]>([]);
  const [emailSubject, setEmailSubject] = useState('');
  const [emailContent, setEmailContent] = useState('');
  const [emailPreview, setEmailPreview] = useState<Array<{ email: string; name: string; role: string }>>([]);
  const [emailPreviewLoading, setEmailPreviewLoading] = useState(false);
  const [emailSending, setEmailSending] = useState(false);
  const [emailSuccess, setEmailSuccess] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailPreviewData, setEmailPreviewData] = useState<{
    users: Array<{ email: string; name: string; role: string }>;
    includeAdmins: boolean;
    adminCount: number;
  } | null>(null);

  const [userSortField, setUserSortField] = useState<'email' | 'role' | 'last_activity' | null>(null);
  const [userSortDirection, setUserSortDirection] = useState<'asc' | 'desc'>('asc');
  const [showDeactivated, setShowDeactivated] = useState(false);
  const currentUserId = useStaffUser()?.id;
  const [userActionBusy, setUserActionBusy] = useState<string | null>(null);

  // Fiók-állapotok: aktív / jóváhagyásra váró (sosem volt aktív) / inaktivált.
  const pendingUsers = useMemo(() => users.filter((u) => !u.active && !u.deactivated_at), [users]);
  const deactivatedUsers = useMemo(() => users.filter((u) => !u.active && !!u.deactivated_at), [users]);

  const sortedUsers = useMemo(() => {
    const listed = users.filter((u) => u.active || (showDeactivated && !!u.deactivated_at));
    if (!userSortField) return listed;
    return [...listed].sort((a, b) => {
      let comparison = 0;
      switch (userSortField) {
        case 'email': comparison = a.email.localeCompare(b.email, 'hu'); break;
        case 'role': comparison = a.role.localeCompare(b.role, 'hu'); break;
        case 'last_activity': {
          const dateA = a.last_activity ? new Date(a.last_activity).getTime() : 0;
          const dateB = b.last_activity ? new Date(b.last_activity).getTime() : 0;
          comparison = dateA - dateB;
          break;
        }
      }
      return userSortDirection === 'asc' ? comparison : -comparison;
    });
  }, [users, userSortField, userSortDirection, showDeactivated]);

  const handleUserSort = (field: 'email' | 'role' | 'last_activity') => {
    if (userSortField === field) {
      setUserSortDirection(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setUserSortField(field);
      setUserSortDirection('asc');
    }
  };

  const renderSortableHeader = (label: string, field: 'email' | 'role' | 'last_activity') => {
    const isActive = userSortField === field;
    const SortIcon = isActive ? (userSortDirection === 'asc' ? ArrowUp : ArrowDown) : null;
    return (
      <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 select-none" onClick={() => handleUserSort(field)}>
        <div className="flex items-center gap-1">
          <span>{label}</span>
          {SortIcon && <SortIcon className="w-3 h-3 text-blue-600 dark:text-blue-300" />}
        </div>
      </th>
    );
  };

  const reloadUsers = async () => {
    try {
      const res = await fetch('/api/users', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setUsers(data.users || []);
        setUsersError(null);
      } else {
        const data = await res.json().catch(() => ({}));
        const code = data?._errorMeta?.code ? ` [${data._errorMeta.code}]` : '';
        const corr = data?._errorMeta?.correlationId ? ` · ${data._errorMeta.correlationId}` : '';
        setUsersError(`${data?.error || `Hiba a felhasználók betöltésekor (HTTP ${res.status})`}${code}${corr}`);
      }
    } catch {
      setUsersError('Hálózati hiba a felhasználók betöltésekor');
    }
  };

  useEffect(() => {
    (async () => {
      setUsersLoading(true);
      try {
        await reloadUsers();
      } finally { setUsersLoading(false); }
    })();
  }, []);

  useEffect(() => {
    (async () => {
      setUsageLoading(true);
      try {
        const res = await fetch('/api/activity', { credentials: 'include' });
        const data = await res.json();
        setUsage(data.summary || []);
      } catch { setUsage([]); } finally { setUsageLoading(false); }
    })();
  }, []);

  useEffect(() => {
    (async () => {
      setFeedbackLoading(true);
      try {
        const query = new URLSearchParams();
        if (feedbackStatusFilter) query.set('status', feedbackStatusFilter);
        if (feedbackPriorityFilter) query.set('priority', feedbackPriorityFilter);
        const url = query.size > 0 ? `/api/feedback?${query.toString()}` : '/api/feedback';
        const res = await fetch(url, { credentials: 'include' });
        if (res.ok) { const data = await res.json(); setFeedback(data.feedback || []); }
      } catch { setFeedback([]); } finally { setFeedbackLoading(false); }
    })();
  }, [feedbackStatusFilter, feedbackPriorityFilter]);

  useEffect(() => {
    if (!linkedFeedbackId || !feedback.some((item) => item.id === linkedFeedbackId)) return;
    setExpandedFeedback((previous) => new Set(previous).add(linkedFeedbackId));
    requestAnimationFrame(() => {
      document.getElementById(`feedback-${linkedFeedbackId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [feedback, linkedFeedbackId]);

  const updateRole = async (userId: string, role: UserRole) => {
    try {
      const res = await fetch(`/api/users/${userId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ role }) });
      if (res.ok) { setUsers(prev => prev.map(u => u.id === userId ? { ...u, role } : u)); } else { const data = await res.json(); alert(data.error || 'Hiba'); }
    } catch { alert('Hiba történt a szerepkör frissítésekor'); }
  };

  const approveUser = async (userId: string) => {
    try {
      const res = await fetch(`/api/users/${userId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ active: true }) });
      if (res.ok) {
        await reloadUsers();
      } else { const data = await res.json(); alert(data.error || 'Hiba'); }
    } catch { alert('Hiba történt a jóváhagyáskor'); }
  };

  const deactivateUser = async (user: UserRow) => {
    const name = user.doktor_neve ? `${user.doktor_neve} (${user.email})` : user.email;
    if (
      !confirm(
        `Biztosan inaktiválja a következő fiókot: ${name}?\n\n` +
          'A felhasználó nem tud többé bejelentkezni, a futó munkamenetei megszűnnek. ' +
          'Az adatai (időpontok, üzenetek, naplók) megmaradnak, a fiók később újraaktiválható.'
      )
    ) return;
    setUserActionBusy(user.id);
    try {
      const res = await fetch(`/api/users/${user.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ active: false }) });
      if (res.ok) { await reloadUsers(); }
      else { const data = await res.json().catch(() => ({})); alert(data.error || 'Hiba történt az inaktiváláskor'); }
    } catch { alert('Hiba történt az inaktiváláskor'); }
    finally { setUserActionBusy(null); }
  };

  const reactivateUser = async (user: UserRow) => {
    if (!confirm(`Újraaktiválja a következő fiókot: ${user.email}? A felhasználó ismét be tud jelentkezni.`)) return;
    setUserActionBusy(user.id);
    try {
      const res = await fetch(`/api/users/${user.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ active: true }) });
      if (res.ok) { await reloadUsers(); }
      else { const data = await res.json().catch(() => ({})); alert(data.error || 'Hiba történt az újraaktiváláskor'); }
    } catch { alert('Hiba történt az újraaktiváláskor'); }
    finally { setUserActionBusy(null); }
  };

  const rejectUser = async (userId: string) => {
    if (!confirm('Biztosan törölni szeretné ezt a felhasználót?')) return;
    try {
      const res = await fetch(`/api/users/${userId}`, { method: 'DELETE', credentials: 'include' });
      if (res.ok) { setUsers(prev => prev.filter(u => u.id !== userId)); } else { const data = await res.json(); alert(data.error || 'Hiba'); }
    } catch { alert('Hiba történt a törléskor'); }
  };

  const updateFeedbackStatus = async (feedbackId: string, newStatus: string) => {
    try {
      const res = await fetch(`/api/feedback/${feedbackId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ status: newStatus }) });
      if (res.ok) { setFeedback(prev => prev.map(f => f.id === feedbackId ? { ...f, status: newStatus as Feedback['status'], updated_at: new Date().toISOString() } : f)); }
    } catch { alert('Hiba történt a status frissítésekor'); }
  };

  const updateFeedbackPriority = async (feedbackId: string, priority: FeedbackPriority) => {
    try {
      const res = await fetch(`/api/feedback/${feedbackId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ priority }) });
      if (res.ok) {
        const data = await res.json();
        setFeedback(prev => prev.map(f => f.id === feedbackId ? { ...f, ...data.feedback } : f));
      }
    } catch { alert('Hiba történt a prioritás frissítésekor'); }
  };

  const saveFeedbackResponse = async (item: Feedback) => {
    const response = (responseDraft[item.id] ?? '').trim();
    const note = (noteDraft[item.id] ?? '').trim();
    if (!response && !note) { alert('Adjon meg választ vagy belső jegyzetet.'); return; }
    const notify = (notifyReporter[item.id] ?? true) && !!response && !!item.user_email;
    setSavingFeedback(item.id);
    try {
      const res = await fetch(`/api/feedback/${item.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          ...(response ? { adminResponse: response } : {}),
          ...(note ? { adminNote: note } : {}),
          notifyReporter: notify,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const updated = data.feedback as Feedback;
        setFeedback(prev => prev.map(f => f.id === item.id ? { ...f, ...updated } : f));
        setResponseDraft(prev => { const n = { ...prev }; delete n[item.id]; return n; });
        setNoteDraft(prev => { const n = { ...prev }; delete n[item.id]; return n; });
        if (response) {
          alert(data.emailSent ? 'Válasz mentve és emailben elküldve a bejelentőnek.' : 'Válasz mentve. (Email nem ment ki — nincs bejelentő email cím vagy ki van kapcsolva az értesítés.)');
        }
      } else {
        const data = await res.json().catch(() => ({}));
        alert(data.error || 'Hiba a válasz mentésekor');
      }
    } catch { alert('Hiba történt a válasz mentésekor'); }
    finally { setSavingFeedback(null); }
  };

  useEffect(() => {
    if (emailRoles.length === 0) { setEmailPreview([]); setEmailPreviewData(null); return; }
    const timer = setTimeout(async () => {
      setEmailPreviewLoading(true);
      setEmailError(null);
      try {
        const res = await fetch(`/api/users/send-email?roles=${encodeURIComponent(emailRoles.join(','))}`, { credentials: 'include' });
        if (res.ok) { const data = await res.json(); setEmailPreview(data.users || []); setEmailPreviewData({ users: data.users || [], includeAdmins: data.includeAdmins || false, adminCount: data.adminCount || 0 }); }
        else { setEmailPreview([]); setEmailPreviewData(null); }
      } catch { setEmailPreview([]); setEmailPreviewData(null); } finally { setEmailPreviewLoading(false); }
    }, 500);
    return () => clearTimeout(timer);
  }, [emailRoles]);

  const sendEmailToUsers = async () => {
    if (emailRoles.length === 0) { setEmailError('Válasszon ki legalább egy szerepkört'); return; }
    if (!emailSubject.trim()) { setEmailError('Az e-mail tárgyának megadása kötelező'); return; }
    if (!emailContent.trim()) { setEmailError('Az e-mail tartalmának megadása kötelező'); return; }
    setEmailSending(true); setEmailError(null); setEmailSuccess(null);
    try {
      const res = await fetch('/api/users/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ roles: emailRoles, subject: emailSubject, html: emailContent.replace(/\n/g, '<br>'), text: emailContent }) });
      if (res.ok) { const data = await res.json(); setEmailSuccess(data.message || 'E-mail sikeresen elküldve'); setEmailSubject(''); setEmailContent(''); setEmailRoles([]); setEmailPreview([]); setEmailPreviewData(null); }
      else { const data = await res.json(); setEmailError(data.error || 'Hiba'); }
    } catch { setEmailError('Hiba történt az e-mail küldésekor'); } finally { setEmailSending(false); }
  };

  const handleImpersonate = async () => {
    if (!selectedUserId) return;
    const selectedUser = users.find(u => u.id === selectedUserId);
    if (!selectedUser || !confirm(`Biztosan be szeretne lépni mint: ${selectedUser.email}?`)) return;
    setImpersonating(true);
    try {
      const res = await fetch('/api/auth/impersonate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ userId: selectedUserId }) });
      if (res.ok) { resetUserSession(); router.push('/'); } else { const data = await res.json(); alert(data.error || 'Hiba'); }
    } catch { alert('Hiba történt a bejelentkezéskor'); } finally { setImpersonating(false); }
  };

  const beginPatientSearch = (value: string) => {
    setPatients([]);
    setSelectedPatientId('');
    setPatientSearchFailed(false);
    setPatientsLoading(Boolean(value.trim()));
    setPatientSearchQuery(value);
  };

  useEffect(() => {
    if (!patientSearchQuery.trim()) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/patients?q=${encodeURIComponent(patientSearchQuery.trim())}`, {
          credentials: 'include', signal: controller.signal,
        });
        if (!res.ok) throw new Error('Patient search failed');
        const data = await res.json();
        if (!controller.signal.aborted) setPatients((data.patients || []).slice(0, 20));
      } catch {
        if (!controller.signal.aborted) setPatientSearchFailed(true);
      } finally {
        if (!controller.signal.aborted) setPatientsLoading(false);
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [patientSearchQuery, searchAttempt]);

  const handleImpersonatePatient = async () => {
    if (!selectedPatientId) return;
    const selectedPatient = patients.find(p => p.id === selectedPatientId);
    if (!selectedPatient || !confirm(`Biztosan be szeretne lépni mint: ${selectedPatient.nev}?`)) return;
    setImpersonatingPatient(true);
    try {
      const res = await fetch('/api/patient-portal/auth/impersonate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include', body: JSON.stringify({ patientId: selectedPatientId }) });
      if (res.ok) { const data = await res.json(); window.location.href = data.redirectUrl || '/patient-portal/dashboard'; }
      else { const data = await res.json(); alert(data.error || 'Hiba'); }
    } catch { alert('Hiba történt a bejelentkezéskor'); } finally { setImpersonatingPatient(false); }
  };

  const getTypeIcon = (type: string) => {
    switch (type) {
      case 'bug': return <Bug className="w-4 h-4" />;
      case 'error': case 'crash': return <AlertCircle className="w-4 h-4" />;
      case 'suggestion': return <Lightbulb className="w-4 h-4" />;
      default: return <MessageCircle className="w-4 h-4" />;
    }
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'open': return 'bg-yellow-100 dark:bg-yellow-950/50 text-yellow-800 dark:text-yellow-300';
      case 'in_progress': return 'bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300';
      case 'resolved': return 'bg-green-100 dark:bg-green-950/50 text-green-800 dark:text-green-300';
      default: return 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200';
    }
  };

  const priorityLabel: Record<FeedbackPriority, string> = {
    critical: 'Kritikus', high: 'Magas', medium: 'Közepes', low: 'Alacsony',
  };

  const getPriorityColor = (priority: FeedbackPriority) => {
    switch (priority) {
      case 'critical': return 'bg-red-100 dark:bg-red-950/50 text-red-800 dark:text-red-300';
      case 'high': return 'bg-orange-100 dark:bg-orange-950/50 text-orange-800 dark:text-orange-300';
      case 'medium': return 'bg-blue-100 dark:bg-blue-950/50 text-blue-800 dark:text-blue-300';
      default: return 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-200';
    }
  };

  const ACTIVITY_LABELS: Record<string, string> = {
    login: 'Bejelentkezés', heartbeat: 'Oldal megtekintés', patient_created: 'Beteg létrehozása',
    patient_updated: 'Beteg módosítása', patient_deleted: 'Beteg törlése', patient_viewed: 'Beteg megtekintése',
    register: 'Regisztráció', password_change: 'Jelszó változtatás',
  };

  return (
    <>
      {/* Impersonate user */}
      <div className="card mb-6 border-l-4 border-blue-500">
        <div className="flex items-center gap-2 mb-4">
          <User className="w-5 h-5 text-blue-600 dark:text-blue-300" />
          <h2 className="text-xl font-semibold">Belépés mint másik felhasználó</h2>
        </div>
        <div className="flex items-center gap-4">
          <div className="flex-1">
            <label htmlFor="admin-staff" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Válasszon felhasználót</label>
            <select id="admin-staff" value={selectedUserId} onChange={e => setSelectedUserId(e.target.value)} className="form-input w-full" disabled={impersonating}>
              <option value="">-- Válasszon felhasználót --</option>
              {users.filter(u => u.active).map(user => (<option key={user.id} value={user.id}>{user.email} ({user.role})</option>))}
            </select>
          </div>
          <div className="pt-6">
            <button onClick={handleImpersonate} disabled={!selectedUserId || impersonating} className="btn-primary flex items-center gap-2">
              {impersonating ? <><span className="animate-spin">⏳</span>Belépés...</> : <><LogIn className="w-4 h-4" />Belépés mint...</>}
            </button>
          </div>
        </div>
      </div>

      {/* Impersonate patient */}
      <div className="card mb-6 border-l-4 border-purple-500">
        <div className="flex items-center gap-2 mb-4">
          <UserCircle className="w-5 h-5 text-purple-600 dark:text-purple-300" />
          <h2 className="text-xl font-semibold">Belépés mint beteg</h2>
        </div>
        <div className="space-y-4">
          <div>
            <label htmlFor="admin-query" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Beteg keresése (név, TAJ, email)</label>
            <div className="relative">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400 dark:text-gray-500" />
              <input type="text" id="admin-query" value={patientSearchQuery} onChange={e => beginPatientSearch(e.target.value)} placeholder="Kezdjen el gépelni..." className="form-input w-full pl-10" disabled={impersonatingPatient} />
            </div>
          </div>
          {patientsLoading && <div className="text-sm text-gray-600 dark:text-gray-400">Keresés...</div>}
          {!patientsLoading && patientSearchQuery.trim() && patients.length > 0 && (
            <div>
              <label htmlFor="admin-patient" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Válasszon beteget</label>
              <select id="admin-patient" value={selectedPatientId} onChange={e => setSelectedPatientId(e.target.value)} className="form-input w-full" disabled={impersonatingPatient}>
                <option value="">-- Válasszon beteget --</option>
                {patients.map(p => (<option key={p.id} value={p.id}>{p.nev} {p.taj ? `(TAJ: ${p.taj})` : ''} {p.email ? `[${p.email}]` : ''}</option>))}
              </select>
            </div>
          )}
          {patientSearchFailed && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              A betegkeresés nem sikerült.{' '}
              <button type="button" className="underline" onClick={() => {
                beginPatientSearch(patientSearchQuery);
                setSearchAttempt(n => n + 1);
              }}>Újrapróbálás</button>
            </p>
          )}
          {!patientsLoading && !patientSearchFailed && patientSearchQuery.trim() && patients.length === 0 && <div className="text-sm text-gray-600 dark:text-gray-400">Nincs találat</div>}
          <div className="flex justify-end">
            <button onClick={handleImpersonatePatient} disabled={!selectedPatientId || impersonatingPatient} className="btn-primary flex items-center gap-2">
              {impersonatingPatient ? <><span className="animate-spin">⏳</span>Belépés...</> : <><UserCircle className="w-4 h-4" />Belépés betegként</>}
            </button>
          </div>
        </div>
      </div>

      {/* Pending users */}
      {pendingUsers.length > 0 && (
        <div className="card mb-6 border-l-4 border-yellow-400">
          <h2 className="text-xl font-semibold mb-4 text-yellow-800 dark:text-yellow-300">Jóváhagyásra váró felhasználók ({pendingUsers.length})</h2>
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
              <thead className="bg-gray-50 dark:bg-gray-800/60"><tr><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Email</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Intézmény</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Indokolás</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Regisztráció</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Műveletek</th></tr></thead>
              <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-800">
                {pendingUsers.map(user => (
                  <tr key={user.id} className="bg-yellow-50 dark:bg-yellow-950/40">
                    <td className="px-4 py-3 text-sm text-gray-900 dark:text-gray-100">{user.email}</td>
                    <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">{user.intezmeny || '-'}</td>
                    <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300 max-w-md"><div className="truncate" title={user.hozzaferes_indokolas || ''}>{user.hozzaferes_indokolas || '-'}</div></td>
                    <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">{user.created_at ? new Date(user.created_at).toLocaleString('hu-HU') : '-'}</td>
                    <td className="px-4 py-3"><div className="flex gap-2"><button onClick={() => approveUser(user.id)} className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700">Jóváhagyás</button><button onClick={() => rejectUser(user.id)} className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700">Elutasítás</button></div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* User table */}
      <div className="card">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <h2 className="text-xl font-semibold">Felhasználók kezelése</h2>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={showDeactivated}
              onChange={e => setShowDeactivated(e.target.checked)}
              className="h-4 w-4 text-medical-primary focus:ring-medical-primary border-gray-300 dark:border-gray-700 rounded"
            />
            Inaktivált fiókok mutatása ({deactivatedUsers.length})
          </label>
        </div>
        {usersLoading ? (<p className="text-gray-600 dark:text-gray-400">Betöltés...</p>) : usersError ? (
          <div role="alert" className="p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded text-sm text-red-800 dark:text-red-300">
            A felhasználók listája nem tölthető be: {usersError}
          </div>
        ) : users.length === 0 ? (<p className="text-gray-600 dark:text-gray-400">Nincsenek felhasználók.</p>) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
              <thead className="bg-gray-50 dark:bg-gray-800/60"><tr>{renderSortableHeader('Email', 'email')}{renderSortableHeader('Szerepkör', 'role')}<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Állapot</th>{renderSortableHeader('Utolsó aktivitás', 'last_activity')}<th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Műveletek</th></tr></thead>
              <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-800">
                {sortedUsers.map(user => {
                  const isSelf = currentUserId === user.id;
                  const busy = userActionBusy === user.id;
                  return (
                  <tr key={user.id} className={user.active ? '' : 'bg-gray-50 dark:bg-gray-800/40 text-gray-500'}>
                    <td className="px-4 py-3 text-sm text-gray-900 dark:text-gray-100">
                      <div>{user.email}</div>
                      {user.doktor_neve && <div className="text-xs text-gray-500 dark:text-gray-400">{user.doktor_neve}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <select aria-label={`Szerepkör · ${user.email}`} className="form-input" value={user.role} onChange={e => updateRole(user.id, e.target.value as UserRole)} disabled={!user.active}>
                        <option value="admin">admin</option><option value="fogpótlástanász">fogpótlástanász</option><option value="technikus">technikus</option><option value="beutalo_orvos">beutaló orvos</option>
                      </select>
                    </td>
                    <td className="px-4 py-3 text-sm">
                      {user.active ? (
                        <span className="text-green-600 dark:text-green-300">Aktív</span>
                      ) : (
                        <div>
                          <span className="text-red-600 dark:text-red-300 font-medium">Inaktív</span>
                          {user.deactivated_at && (
                            <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                              {new Date(user.deactivated_at).toLocaleString('hu-HU')}
                              {user.deactivated_by && user.deactivated_by !== 'migration_100' ? ` · ${user.deactivated_by}` : ''}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">
                      {user.last_activity ? (<div><div className="font-medium">{ACTIVITY_LABELS[user.last_activity_action || ''] || user.last_activity_action || 'Ismeretlen'}</div>{user.last_activity_detail && <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">{user.last_activity_detail}</div>}<div className="text-xs text-gray-400 dark:text-gray-500 mt-1">{new Date(user.last_activity).toLocaleString('hu-HU')}</div></div>) : '-'}
                    </td>
                    <td className="px-4 py-3 text-sm">
                      {user.active ? (
                        <button
                          type="button"
                          onClick={() => deactivateUser(user)}
                          disabled={isSelf || busy}
                          title={isSelf ? 'A saját fiókját nem inaktiválhatja' : 'A felhasználó nem tud többé bejelentkezni; az adatai megmaradnak'}
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded border border-red-200 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          {busy ? 'Inaktiválás…' : 'Inaktiválás'}
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => reactivateUser(user)}
                          disabled={busy}
                          title="A felhasználó ismét be tud jelentkezni"
                          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium rounded border border-green-200 dark:border-green-800 text-green-700 dark:text-green-300 hover:bg-green-50 dark:hover:bg-green-950/40 disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          {busy ? 'Aktiválás…' : 'Újraaktiválás'}
                        </button>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Email sending */}
      <div className="card mt-6">
        <div className="flex items-center gap-2 mb-4"><Mail className="w-5 h-5 text-medical-primary" /><h2 className="text-xl font-semibold">E-mail küldés felhasználóknak</h2></div>
        <div className="mb-4">
          <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Szerepkörök (több választható)</label>
          <div className="flex flex-wrap gap-3">
            {['beutalo_orvos', 'fogpótlástanász', 'technikus', 'admin'].map(role => (
              <label key={role} className="flex items-center">
                <input type="checkbox" checked={emailRoles.includes(role)} onChange={e => { if (e.target.checked) setEmailRoles([...emailRoles, role]); else setEmailRoles(emailRoles.filter(r => r !== role)); }} className="mr-2 h-4 w-4 text-medical-primary focus:ring-medical-primary border-gray-300 dark:border-gray-700 rounded" />
                <span className="text-sm text-gray-700 dark:text-gray-300">{role === 'beutalo_orvos' ? 'Beutaló orvos' : role === 'fogpótlástanász' ? 'Fogpótlástanász' : role === 'technikus' ? 'Technikus' : 'Adminisztrátor'}</span>
              </label>
            ))}
          </div>
        </div>
        {emailPreviewLoading ? <div className="mb-4 text-sm text-gray-600 dark:text-gray-400">Előnézet betöltése...</div> : emailPreview.length > 0 ? (
          <div className="mb-4 space-y-3">
            <div className="p-3 bg-blue-50 dark:bg-blue-950/40 rounded border border-blue-200 dark:border-blue-800"><p className="text-sm font-medium text-blue-900 dark:text-blue-200 mb-2">Címzettek ({emailPreview.length}):</p><div className="text-sm text-blue-800 dark:text-blue-300 space-y-1 max-h-32 overflow-y-auto">{emailPreview.map((u, i) => <div key={i} className="flex items-center gap-2"><span className="font-medium">{u.name}</span><span className="text-blue-600 dark:text-blue-300">({u.email})</span><span className="text-xs text-blue-500 dark:text-blue-400">- {u.role}</span></div>)}</div></div>
            {emailPreviewData?.includeAdmins && emailPreviewData.adminCount > 0 && <div className="p-3 bg-green-50 dark:bg-green-950/40 rounded border border-green-200 dark:border-green-800"><p className="text-sm font-medium text-green-900 dark:text-green-200">Admin felhasználók automatikusan kapják másolatként ({emailPreviewData.adminCount})</p></div>}
          </div>
        ) : emailRoles.length > 0 ? <div className="mb-4 p-3 bg-yellow-50 dark:bg-yellow-950/40 rounded border border-yellow-200 dark:border-yellow-800"><p className="text-sm text-yellow-800 dark:text-yellow-300">Nem található aktív felhasználó.</p></div> : null}
        <div className="mb-4"><label htmlFor="admin-subject" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">E-mail tárgya</label><input type="text" id="admin-subject" value={emailSubject} onChange={e => setEmailSubject(e.target.value)} placeholder="Pl: Fontos értesítés" className="form-input w-full" /></div>
        <div className="mb-4"><label htmlFor="admin-message" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">E-mail tartalma</label><textarea id="admin-message" value={emailContent} onChange={e => setEmailContent(e.target.value)} placeholder="Írja be az e-mail tartalmát..." rows={8} className="form-input w-full" /><p className="text-xs text-gray-500 dark:text-gray-400 mt-1">A sortörések automatikusan bekerülnek.</p></div>
        {emailError && <div className="mb-4 p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 rounded"><p className="text-sm text-red-800 dark:text-red-300">{emailError}</p></div>}
        {emailSuccess && <div className="mb-4 p-3 bg-green-50 dark:bg-green-950/40 border border-green-200 dark:border-green-800 rounded"><p className="text-sm text-green-800 dark:text-green-300">{emailSuccess}</p></div>}
        <div className="flex justify-end gap-3">
          <button onClick={() => { setEmailSubject(''); setEmailContent(''); setEmailRoles([]); setEmailPreview([]); setEmailPreviewData(null); setEmailError(null); setEmailSuccess(null); }} className="btn-secondary" disabled={emailSending}>Törlés</button>
          <button onClick={sendEmailToUsers} disabled={emailSending || emailRoles.length === 0 || !emailSubject.trim() || !emailContent.trim()} className="btn-primary flex items-center gap-2">
            {emailSending ? <><span className="animate-spin">⏳</span>Küldés...</> : <><Send className="w-4 h-4" />E-mail küldése</>}
          </button>
        </div>
      </div>

      {/* Usage stats */}
      <div className="card mt-6">
        <h2 className="text-xl font-semibold mb-4">Használati statisztika</h2>
        {usageLoading ? <p className="text-gray-600 dark:text-gray-400">Betöltés...</p> : usage.length === 0 ? <p className="text-gray-600 dark:text-gray-400">Még nincs adat.</p> : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-gray-200 dark:divide-gray-800">
              <thead className="bg-gray-50 dark:bg-gray-800/60"><tr><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Felhasználó</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">Utoljára</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">7 nap</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">30 nap</th><th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase">90 nap</th></tr></thead>
              <tbody className="bg-white dark:bg-gray-900 divide-y divide-gray-200 dark:divide-gray-800">{usage.map(row => (<tr key={row.user_email}><td className="px-4 py-3 text-sm text-gray-900 dark:text-gray-100">{row.user_email}</td><td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">{row.last_seen ? new Date(row.last_seen).toLocaleString() : '-'}</td><td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">{row.last_7d}</td><td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">{row.last_30d}</td><td className="px-4 py-3 text-sm text-gray-700 dark:text-gray-300">{row.last_90d}</td></tr>))}</tbody>
            </table>
          </div>
        )}
      </div>

      {/* Feedback log */}
      <div id="feedback-log" className="card mt-6 scroll-mt-4">
        <div className="flex justify-between items-center mb-4">
          <h2 className="text-xl font-semibold">Visszajelzések napló</h2>
          <div className="flex items-center gap-2 flex-wrap"><span className="text-sm text-gray-600 dark:text-gray-400">Szűrés</span><select aria-label="Prioritás szerinti szűrés" value={feedbackPriorityFilter} onChange={e => setFeedbackPriorityFilter(e.target.value)} className="form-input text-sm"><option value="">Minden prioritás</option><option value="critical">Kritikus</option><option value="high">Magas</option><option value="medium">Közepes</option><option value="low">Alacsony</option></select><select aria-label="Státusz szerinti szűrés" value={feedbackStatusFilter} onChange={e => setFeedbackStatusFilter(e.target.value)} className="form-input text-sm"><option value="">Minden státusz</option><option value="unresolved">Lezáratlan</option><option value="open">Nyitott</option><option value="in_progress">Folyamatban</option><option value="resolved">Megoldva</option><option value="closed">Lezárva</option></select></div>
        </div>
        {feedbackLoading ? <p className="text-gray-600 dark:text-gray-400">Betöltés...</p> : feedback.length === 0 ? <p className="text-gray-600 dark:text-gray-400">Nincsenek visszajelzések.</p> : (
          <div className="space-y-3">
            {feedback.map(item => {
              const isExpanded = expandedFeedback.has(item.id);
              return (
                <div id={`feedback-${item.id}`} key={item.id} className="border border-gray-200 dark:border-gray-800 rounded-lg overflow-hidden scroll-mt-4">
                  <div className="bg-gray-50 dark:bg-gray-800/60 p-4 cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-700 transition-colors" onClick={() => setExpandedFeedback(prev => { const s = new Set(prev); s.has(item.id) ? s.delete(item.id) : s.add(item.id); return s; })}>
                    <div className="flex items-start justify-between">
                      <div className="flex items-start gap-3 flex-1">
                        <div className="mt-1">{getTypeIcon(item.type)}</div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 mb-1 flex-wrap"><span className="font-medium text-gray-900 dark:text-gray-100">{item.title || `${item.type} jelentés`}</span><span className={`px-2 py-1 rounded-full text-xs font-medium ${getPriorityColor(item.priority || 'medium')}`}>{priorityLabel[item.priority || 'medium']}</span><span className={`px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(item.status)}`}>{item.status === 'open' ? 'Nyitott' : item.status === 'in_progress' ? 'Folyamatban' : item.status === 'resolved' ? 'Megoldva' : 'Lezárva'}</span></div>
                          <p className="text-sm text-gray-600 dark:text-gray-400 line-clamp-2">{item.description}</p>
                          <div className="flex items-center gap-4 mt-2 text-xs text-gray-500 dark:text-gray-400"><span>{item.user_email || 'Névtelen'}</span><span>•</span><span>{new Date(item.created_at).toLocaleString('hu-HU')}</span>{(item.type === 'error' || item.type === 'crash') && <><span>•</span><span className="text-red-600 dark:text-red-300 font-medium">Hiba log elérhető</span></>}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-2 ml-4">
                        <select aria-label="Bejelentés prioritása" value={item.priority || 'medium'} onChange={e => { e.stopPropagation(); updateFeedbackPriority(item.id, e.target.value as FeedbackPriority); }} onClick={e => e.stopPropagation()} className="form-input text-xs"><option value="critical">Kritikus</option><option value="high">Magas</option><option value="medium">Közepes</option><option value="low">Alacsony</option></select>
                        <select aria-label="Bejelentés státusza" value={item.status} onChange={e => { e.stopPropagation(); updateFeedbackStatus(item.id, e.target.value); }} onClick={e => e.stopPropagation()} className="form-input text-xs"><option value="open">Nyitott</option><option value="in_progress">Folyamatban</option><option value="resolved">Megoldva</option><option value="closed">Lezárva</option></select>
                        {isExpanded ? <ChevronUp className="w-5 h-5 text-gray-400 dark:text-gray-500" /> : <ChevronDown className="w-5 h-5 text-gray-400 dark:text-gray-500" />}
                      </div>
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="p-4 bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-800 space-y-4">
                      <div><h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Leírás</h4><p className="text-sm text-gray-900 dark:text-gray-100 whitespace-pre-wrap">{item.description}</p></div>
                      {(item.error_log || item.error_stack) && <div><h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Error log</h4><pre className="text-xs bg-gray-100 dark:bg-gray-800 p-3 rounded overflow-auto max-h-64">{item.error_log || item.error_stack}</pre></div>}
                      <div className="grid grid-cols-2 gap-4 text-sm">
                        <div><span className="font-medium text-gray-700 dark:text-gray-300">Prioritás:</span><span className="ml-2 text-gray-600 dark:text-gray-400">{priorityLabel[item.priority || 'medium']} ({item.priority_score ?? 40}/100)</span></div>
                        <div><span className="font-medium text-gray-700 dark:text-gray-300">Besorolás oka:</span><span className="ml-2 text-gray-600 dark:text-gray-400">{Array.isArray(item.priority_reasons) && item.priority_reasons.length > 0 ? item.priority_reasons.join(', ') : 'alapértelmezett'}</span></div>
                        <div><span className="font-medium text-gray-700 dark:text-gray-300">URL:</span><span className="ml-2 text-gray-600 dark:text-gray-400">{item.url || 'N/A'}</span></div>
                        <div><span className="font-medium text-gray-700 dark:text-gray-300">User Agent:</span><span className="ml-2 text-gray-600 dark:text-gray-400 text-xs">{item.user_agent || 'N/A'}</span></div>
                        <div><span className="font-medium text-gray-700 dark:text-gray-300">Létrehozva:</span><span className="ml-2 text-gray-600 dark:text-gray-400">{new Date(item.created_at).toLocaleString('hu-HU')}</span></div>
                        <div><span className="font-medium text-gray-700 dark:text-gray-300">Frissítve:</span><span className="ml-2 text-gray-600 dark:text-gray-400">{new Date(item.updated_at).toLocaleString('hu-HU')}</span></div>
                      </div>

                      {item.admin_response && (
                        <div className="rounded-md bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 p-3">
                          <h4 className="text-sm font-medium text-blue-800 dark:text-blue-300 mb-1">Elküldött válasz</h4>
                          <p className="text-sm text-gray-900 dark:text-gray-100 whitespace-pre-wrap">{item.admin_response}</p>
                          {(item.responded_by || item.responded_at) && (
                            <p className="text-xs text-blue-700/70 dark:text-blue-400/70 mt-2">{item.responded_by || 'admin'}{item.responded_at ? ` • ${new Date(item.responded_at).toLocaleString('hu-HU')}` : ''}</p>
                          )}
                        </div>
                      )}

                      {item.admin_note && (
                        <div className="rounded-md bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 p-3">
                          <h4 className="text-sm font-medium text-amber-800 dark:text-amber-300 mb-1">Belső jegyzet</h4>
                          <p className="text-sm text-gray-900 dark:text-gray-100 whitespace-pre-wrap">{item.admin_note}</p>
                        </div>
                      )}

                      {item.ai_draft_response && (
                        <div className="rounded-md bg-violet-50 dark:bg-violet-900/20 border border-violet-200 dark:border-violet-800 p-3">
                          <div className="flex items-center justify-between gap-2 mb-1">
                            <h4 className="text-sm font-medium text-violet-800 dark:text-violet-300">🤖 AI-javasolt válasz (piszkozat)</h4>
                            <button
                              type="button"
                              onClick={() => setResponseDraft(prev => ({ ...prev, [item.id]: item.ai_draft_response || '' }))}
                              className="text-xs font-medium text-violet-700 dark:text-violet-300 underline hover:no-underline"
                            >
                              Beillesztés a válaszba
                            </button>
                          </div>
                          <p className="text-sm text-gray-900 dark:text-gray-100 whitespace-pre-wrap">{item.ai_draft_response}</p>
                          <p className="text-xs text-violet-700/70 dark:text-violet-400/70 mt-2">Nem ment ki automatikusan — ellenőrizd, szükség szerint szerkeszd, majd küldd el.{item.ai_draft_at ? ` • ${new Date(item.ai_draft_at).toLocaleString('hu-HU')}` : ''}</p>
                        </div>
                      )}

                      <div className="border-t border-gray-200 dark:border-gray-800 pt-3 space-y-3">
                        <div>
                          <label htmlFor={`feedback-answer-${item.id}`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Válasz a bejelentőnek</label>
                          <textarea id={`feedback-answer-${item.id}`}
                            value={responseDraft[item.id] ?? ''}
                            onChange={e => setResponseDraft(prev => ({ ...prev, [item.id]: e.target.value }))}
                            rows={3}
                            placeholder={item.admin_response ? 'Új / módosított válasz…' : 'Írja meg a választ…'}
                            className="form-input w-full text-sm"
                          />
                        </div>
                        <div>
                          <label htmlFor={`feedback-note-${item.id}`} className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Belső jegyzet (nem megy ki a bejelentőnek)</label>
                          <textarea id={`feedback-note-${item.id}`}
                            value={noteDraft[item.id] ?? ''}
                            onChange={e => setNoteDraft(prev => ({ ...prev, [item.id]: e.target.value }))}
                            rows={2}
                            placeholder={item.admin_note ? 'Jegyzet felülírása…' : 'Belső jegyzet…'}
                            className="form-input w-full text-sm"
                          />
                        </div>
                        <div className="flex items-center justify-between gap-3 flex-wrap">
                          <label className={`flex items-center gap-2 text-sm ${item.user_email ? 'text-gray-700 dark:text-gray-300' : 'text-gray-400 dark:text-gray-600'}`}>
                            <input
                              type="checkbox"
                              checked={(notifyReporter[item.id] ?? true) && !!item.user_email}
                              disabled={!item.user_email}
                              onChange={e => setNotifyReporter(prev => ({ ...prev, [item.id]: e.target.checked }))}
                            />
                            {item.user_email ? `Email küldése a bejelentőnek (${item.user_email})` : 'Nincs bejelentő email cím — nem küldhető értesítés'}
                          </label>
                          <button
                            type="button"
                            onClick={() => saveFeedbackResponse(item)}
                            disabled={savingFeedback === item.id}
                            className="btn-primary text-sm disabled:opacity-50"
                          >
                            {savingFeedback === item.id ? 'Mentés…' : 'Válasz mentése'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
