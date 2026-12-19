'use client';
import { LegacyPatientRoute } from '@/components/patient-chart/LegacyPatientRoute';

import { TreatmentCareWorkspace } from '@/components/patient-chart/TreatmentCareWorkspace';

export default function PatientStagesPage() {
  return <LegacyPatientRoute panel="care"><TreatmentCareWorkspace /></LegacyPatientRoute>;
}
