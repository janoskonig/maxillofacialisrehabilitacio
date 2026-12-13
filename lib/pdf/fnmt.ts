import { HttpError } from '@/lib/auth-server';
import { PDFDocument } from 'pdf-lib';
import { getDejaVuFont } from './fonts';
import { projectRootCandidates, readFileFromCandidates } from './fs';
import { wrapTextLines } from './layout';
import type { Patient } from '@/lib/types';

export function identityFields(patient: Patient) {
  const values: Record<string, string> = {
    'Biztosított neve': patient.nev ?? '',
    'Születési helye és ideje': patient.szuletesiDatum?.slice(0, 10).replace(/-/g, '.') ?? '',
    'Lakcíme levelezési címe': [patient.iranyitoszam, patient.varos, patient.cim].filter(Boolean).join(' '),
  };
  const digits = (patient.taj ?? '').replace(/\D/g, '');
  if (digits.length === 9) {
    Array.from(digits).forEach((digit, i) => { values[`TAJ száma ${i + 1}`] = digit; });
  }
  return values;
}

/**
 * Use the real widget rectangles of the bundled forms. Do not match by substring
 * (e.g. the institutional contact has its own field). The original print layout
 * stays intact and the text never goes through the WinAnsi appearance provider.
 */
export async function fillFnmt(
  number: 150 | 152, fields: Record<string, string>, overflowReferences: Record<string, string> = {},
) {
  const template = readFileFromCandidates(projectRootCandidates('public', 'templates', `FNMT.${number}.K.pdf`));
  const pdf = await PDFDocument.load(new Uint8Array(template), { ignoreEncryption: true, updateMetadata: false });
  const form = pdf.getForm();
  const font = await getDejaVuFont(pdf);
  const pages = pdf.getPages();
  const content = Object.entries(fields).filter(([, value]) => value?.trim()).map(([key, value]) => {
    const field = form.getTextField(key);
    const widget = field.acroField.getWidgets()[0];
    const page = pages.find(p => p.ref === widget.P()) ?? pages.find(p =>
      p.node.Annots()?.asArray().some(ref => pdf.context.lookup(ref) === widget.dict));
    if (!page) throw new Error(`FNMT.${number} – a mező oldala nem azonosítható (${key}).`);
    return { key, value, page, box: widget.getRectangle(), multiline: field.isMultiline() };
  });
  form.flatten();
  for (const { key, value, page, box, multiline } of content) {
    const { x, y, width, height } = box;
    const digit = key.startsWith('TAJ száma ');
    const available = width - (digit ? 1 : 5);
    const fit = (s: string) => {
      for (let size = 10; size >= 6.5; size -= 0.5) {
        const lines = wrapTextLines(s, font, size, available);
        if ((!multiline && lines.length > 1) || lines.length * size * 1.18 > height - 1) continue;
        return { size, lines };
      }
    };
    const result = fit(value.normalize('NFC')) || (overflowReferences[key] && fit(overflowReferences[key]));
    if (!result) throw new HttpError(422, `FNMT.${number} – nem fér el olvashatóan a következő adat: ${key}.`);
    const { size, lines } = result;
    lines.forEach((line, i) => page.drawText(line, {
      x: digit ? x + (width - font.widthOfTextAtSize(line, size)) / 2 : x + 2.5,
      y: y + (lines.length === 1 ? (height - size) / 2 + 1 : height - size - i * size * 1.18),
      font, size,
    }));
  }
  return Buffer.from(await pdf.save({ updateFieldAppearances: false }));
}
