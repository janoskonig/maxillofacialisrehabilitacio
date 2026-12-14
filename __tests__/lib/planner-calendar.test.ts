import { expect, it } from 'vitest';
import { generateIcsFile } from '@/lib/calendar';

it.each([
  [null, '20270112T093000Z'],
  [45, '20270112T094500Z'],
  [60, '20270112T100000Z'],
  [90, '20270112T103000Z'],
] as const)('uses the booked duration of %s minutes in the invitation', async (durationMinutes, end) => {
  const exportFile = await generateIcsFile({
    startTime: new Date('2027-01-12T09:00:00Z'), durationMinutes,
    patientName: 'Teszt', patientTaj: null, surgeonName: 'Orvos',
  });
  expect(exportFile.toString()).toContain('DTSTART:20270112T090000Z');
  expect(exportFile.toString()).toContain('DTEND:' + end);
});
