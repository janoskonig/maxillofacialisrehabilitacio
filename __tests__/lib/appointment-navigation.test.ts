import { describe, expect, it } from 'vitest';
import { appointmentChartHref, rebookAppointmentHref, calendarVisitHref, clinicDay, nextVisit, visitLabel, visitTime } from '@/lib/appointment-navigation';
import { rememberStaffPage, resumeStaffPage } from '@/lib/staff-return';

describe('daily schedule', () => {
  const base = { id: 'a', patientId: 'p', episodeId: 'e', startTime: '2026-03-29T07:00:00Z', durationMinutes: 45 };
  it('carries visit and treatment independently, without guessing a missing treatment', () => {
    expect(appointmentChartHref(base)).toBe('/patients/p/view?appointmentId=a&episodeId=e');
    expect(appointmentChartHref({...base, episodeId:null})).toBe('/patients/p/view?appointmentId=a');
    expect(calendarVisitHref(base)).toBe('/calendar?view=day&date=2026-03-29&appointmentId=a');
  });

  it('opens the visit board with the exact reopened phase, using a step code only for old records', () => {
    expect(rebookAppointmentHref({...base, workPhaseId: 'w', stepCode: 'próba'}))
      .toBe('/patients/p/episodes?episodeId=e&rebookPhase=w#kezelesi-alkalmak');
    expect(rebookAppointmentHref({...base, stepCode: 'A & B'}))
      .toBe('/patients/p/episodes?episodeId=e&rebookStep=A+%26+B#kezelesi-alkalmak');
    expect(rebookAppointmentHref({...base, episodeId: null})).toBe('/patients/p/view?appointmentId=a');
  });

  it('uses the Budapest calendar day and one booked time for all phases', () => {
    expect(clinicDay(new Date('2026-03-28T23:15:00Z'))).toBe('2026-03-29');
    expect(visitTime(base)).toMatchObject({from:'09:00', until:'09:45'});
    expect(visitLabel({phaseLabels:['Próba','Igazítás'], stepLabel:'Próba'})).toBe('Próba, Igazítás');
    expect(visitTime({...base, timePrecision:'day'}).until).toBe('');
  });

  it('does not present a stale or cancelled visit as the next patient', () => {
    const next = {...base, id:'b', startTime:'2026-03-29T08:00:00Z'};
    const visits = [base, {...next, appointmentStatus:'cancelled_by_patient'}, {...next, timePrecision:'day' as const},next];
    expect(nextVisit(visits, Date.parse('2026-03-29T07:44:59Z'))).toBe(base);
    expect(nextVisit(visits, Date.parse('2026-03-29T07:45:00Z'))).toBe(next);
    expect(nextVisit(visits, Date.parse('2026-03-29T08:46:00Z'))).toBeUndefined();
  });

  it('restores a permitted internal route once, without the patient search string', () => {
    window.history.replaceState({}, '', '/patients/p/view?tab=adminisztracio&episodeId=e&q=sensitive');
    rememberStaffPage();
    expect(resumeStaffPage('admin')).toBe('/patients/p/view?tab=adminisztracio&episodeId=e');
    expect(resumeStaffPage('admin')).toBe('/today');
    window.history.replaceState({}, '', '/admin');
    rememberStaffPage();
    expect(resumeStaffPage('technikus')).toBe('/today');
    sessionStorage.setItem('maxrehab.return', JSON.stringify({href:'https://example.test/today',at:Date.now()}));
    expect(resumeStaffPage('admin')).toBe('/today');
  });
});
