import { PDFDocument, PDFFont, PDFImage, PDFPage, PageSizes, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import type { Patient } from '@/lib/types';
import type { EpisodeClinicalReview } from '@/lib/episode-clinical/model';
import type { NeakTreatmentContent } from '@/lib/neak-treatment-content';
import { DENTAL_CODES, buildDentalExportContent, dentalProsthesisLines } from '@/lib/neak-dental-content';
import { BASE_LABELS } from '@/components/patient-form/odontogram/tooth-conditions';
import { projectRootCandidates, readFileFromCandidates } from './fs';
import { getDejaVuFont, getDejaVuBoldFont } from './fonts';
import { wrapTextLines } from './layout';

const [width, height] = PageSizes.A4;
const left = 62, right = width - left, measure = right - left;
const navy = rgb(0.08, 0.16, 0.35), ink = rgb(0.09, 0.12, 0.17), muted = rgb(0.28, 0.34, 0.46);
const rule = rgb(0.64, 0.69, 0.76);
const titles = ['Kísérőlevél', 'Kórtörténet és szakorvosi vélemény', 'Fogazati státusz', 'Kezelési terv'];
const asset = (...parts: string[]) => readFileFromCandidates(projectRootCandidates('public', ...parts));
const longDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  ? new Date(d + 'T12:00:00Z').toLocaleDateString('hu-HU', { dateStyle: 'long', timeZone: 'Europe/Budapest' }) : d;

interface Issue {
  patient: Patient;
  review: EpisodeClinicalReview;
  examinedOn: string;
  issuedOn: string;
  preprinted: boolean;
  treatment: NeakTreatmentContent;
}

/** All distances are points measured down from the top of an A4 sheet. */
class Letter {
  page!: PDFPage;
  y = 0;
  serif!: PDFFont;
  strong!: PDFFont;
  sans!: PDFFont;
  bold!: PDFFont;
  seal?: PDFImage;
  brand?: PDFImage;

  constructor(readonly pdf: PDFDocument, readonly index: number, readonly issue: Issue) {}

  static async create(index: number, issue: Issue) {
    // No implicit current timestamp. Identical reviewed content must reproduce the same bytes.
    const pdf = await PDFDocument.create({ updateMetadata: false });
    pdf.setTitle(titles[index]);
    pdf.registerFontkit(fontkit);
    const doc = new Letter(pdf, index, issue);
    doc.serif = await pdf.embedFont(asset('fonts', 'EBGaramond-Regular.ttf'), { subset: true });
    doc.strong = await pdf.embedFont(asset('fonts', 'EBGaramond-Semibold.ttf'), { subset: true });
    doc.sans = await getDejaVuFont(pdf);
    doc.bold = await getDejaVuBoldFont(pdf);
    if (!issue.preprinted) {
      doc.seal = await pdf.embedPng(asset('fok-cimer.png'));
      doc.brand = await pdf.embedPng(asset('se-emblema.png'));
    }
    doc.newPage();
    return doc;
  }

  line(x: number, y: number, x2: number, y2 = y, color = rule, thickness = 0.55) {
    this.page.drawLine({ start: { x, y: height - y }, end: { x: x2, y: height - y2 }, color, thickness });
  }

  print(x: number, y: number, value: string, font = this.serif, size = 13, color = ink, align: 'left' | 'right' | 'center' = 'left') {
    const offset = align === 'left' ? 0 : font.widthOfTextAtSize(value, size) / (align === 'right' ? 1 : 2);
    this.page.drawText(value, { x: x - offset, y: height - y, size, font, color });
  }

  newPage() {
    this.page = this.pdf.addPage(PageSizes.A4);
    if (this.seal && this.brand) {
      this.page.drawImage(this.seal, { x: left - 1, y: height - 118, width: 82, height: 82 });
      this.line(left + 98, 37, left + 98, 116, navy, 1);
      this.print(left + 115, 55, 'SEMMELWEIS EGYETEM', this.bold, 12, navy);
      this.print(left + 115, 73, 'FOGORVOSTUDOMÁNYI KAR', this.sans, 9.5, navy);
      this.line(left + 115, 83, left + 158, 83, navy, 0.8);
      this.print(left + 115, 103, 'Fogpótlástani Klinika', this.strong, 16, navy);
      this.line(left, 754, right, 754, navy, 1.2);
      this.page.drawImage(this.brand, { x: left - 3, y: height - 823.5, width: 125, height: 62.5 });
      this.line(left + 131, 769, left + 131, 811, navy, 0.8);
      this.print(left + 144, 778, '1088 Budapest, Szentkirályi utca 47.', this.sans, 8.5, navy);
      this.print(left + 144, 792, '+36 1 338 4380   ·   fogpotlastan@semmelweis.hu', this.sans, 8.5, navy);
      this.print(left + 144, 806, 'semmelweis.hu/fogpotlastan', this.bold, 8.5, navy);
      this.print(right, 785, this.index === 1 ? 'Szakorvosi vélemény' : titles[this.index], this.strong, 10.5, navy, 'right');
    }
    const first = this.pdf.getPageCount() === 1;
    const label = this.index ? this.index + '. MELLÉKLET' : 'Nemzeti Egészségbiztosítási Alapkezelő részére';
    if (first) this.print(left, 158, label, this.index ? this.bold : this.serif, this.index ? 9 : 13, muted);
    const title = titles[this.index];
    const titleSize = Math.min(first ? 27 : 18, measure / this.strong.widthOfTextAtSize(title, 1));
    this.print(left, first ? 192 : 156, title, this.strong, titleSize, navy);
    if (first && !this.index) this.print(left, 213, 'A fogorvosi ellátás támogatása iránti méltányossági kérelemhez', this.serif, 13, muted);
    const y = first ? (this.index ? 211 : 231) : 173;
    const name = (this.issue.patient.nev ?? '').normalize('NFC');
    const names = wrapTextLines(name, this.strong, 13.5, measure - 168);
    this.line(left, y, right, y, navy, 0.8);
    this.print(left, y + 20, 'BETEG', this.bold, 8, muted);
    names.forEach((s, i) => this.print(left + 46, y + 20 + i * 16, s, this.strong, 13.5));
    this.print(right - 110, y + 20, 'TAJ', this.bold, 8, muted);
    this.print(right, y + 20, (this.issue.patient.taj ?? '').replace(/\D/g, '').replace(/(\d{3})(?=\d)/g, '$1 '), this.sans, 11, ink, 'right');
    this.y = y + 31 + Math.max(0, names.length - 1) * 16;
    this.line(left, this.y, right);
    this.y += 25;
  }

  reserve(points: number) {
    if (this.y + points > 728) this.newPage();
  }

  heading(text: string) {
    this.reserve(122);
    this.print(left, this.y + 4, text, this.strong, 14.5, navy);
    this.y += 24;
  }

  paragraph(text: string, size = 13.2) {
    const lines = text.normalize('NFC').trim().split(/\r?\n/).flatMap(p => wrapTextLines(p, this.serif, size, measure));
    lines.forEach((line, i) => {
      this.reserve(i === lines.length - 1 ? 94 : size * 1.35);
      this.print(left, this.y, line, this.serif, size);
      this.y += size * 1.35;
    });
    this.y += 10;
  }

  async finish() {
    this.reserve(70);
    const y = Math.max(650, this.y);
    this.print(left, y + 4, 'Budapest, ' + longDate(this.issue.issuedOn));
    this.line(right - 195, y + 45, right, y + 45, muted);
    this.print(right - 97.5, y + 61, 'A kezelőorvos aláírása és bélyegzője', this.serif, 11.5, muted, 'center');
    const pages = this.pdf.getPages();
    pages.forEach((page, i) => {
      this.page = page;
      this.print(right, this.issue.preprinted ? 743 : 803, `${i + 1} / ${pages.length}. oldal`, this.sans, 8.5, muted, 'right');
    });
    return { buffer: Buffer.from(await this.pdf.save()), count: pages.length };
  }
}

async function cover(issue: Issue, counts: number[]) {
  const d = await Letter.create(0, issue);
  d.heading('Tisztelt Bíráló!');
  d.paragraph('Betegünk fogorvosi ellátásának támogatása iránti méltányossági kérelméhez mellékeljük a klinikánkon végzett vizsgálat eredményét, a szakorvosi véleményt és a jóváhagyott kezelési tervet.');
  d.paragraph('Kérjük, hogy a kérelem elbírálásakor a mellékletekben ismertetett körülményeket szíveskedjék figyelembe venni.');
  d.y += 10;
  d.reserve(140);
  d.print(left, d.y, 'KLINIKAI MELLÉKLETEK', d.bold, 9, muted);
  counts.forEach((count, i) => {
    d.y += 25;
    d.line(left, d.y - 17, right);
    d.print(left, d.y, `${i + 1}.   ${titles[i + 1]}`);
    d.print(right, d.y, `${count} oldal`, d.sans, 9, muted, 'right');
  });
  d.y += 38;
  d.paragraph('Tisztelettel,');
  return d.finish();
}

async function history(issue: Issue) {
  const d = await Letter.create(1, issue);
  const p = issue.patient;
  const { surgeries, surgicalHistory } = issue.review.content;
  d.heading('A jelentkezés oka');
  d.paragraph([p.kezelesreErkezesIndoka, p.beutaloIndokolas].filter(Boolean).join(' — '));
  d.heading('Műtéti előzmények');
  for (const s of surgeries) {
    d.paragraph([s.occurredOn ? longDate(s.occurredOn) : s.approximateDate, s.procedure, s.indication, s.institution].filter(Boolean).join(' · '));
  }
  if (p.primerMutetLeirasa && !surgeries.some(s => s.procedure === p.primerMutetLeirasa && s.occurredOn === p.mutetIdeje)) {
    d.paragraph([p.mutetIdeje && longDate(p.mutetIdeje), p.primerMutetLeirasa].filter(Boolean).join(' · '));
  }
  if (p.veleszuletettMutetekLeirasa) d.paragraph(p.veleszuletettMutetekLeirasa);
  if (!surgeries.length && !p.primerMutetLeirasa && !p.veleszuletettMutetekLeirasa) {
    d.paragraph(surgicalHistory === 'none' ? 'A felülvizsgálatkor nem jeleztek korábbi műtétet.' : 'Műtéti előzmény nem ismert.');
  }
  d.heading('Kórtörténet és diagnózis');
  d.paragraph([longDate(issue.review.effectiveOn), p.diagnozis, p.bno].filter(Boolean).join(' · '));
  if (p.kortortenetiOsszefoglalo) d.paragraph(p.kortortenetiOsszefoglalo);
  d.heading('Szakorvosi vélemény');
  d.paragraph(p.szakorvosiVelemény ?? '');
  return d.finish();
}

async function status(issue: Issue) {
  const d = await Letter.create(2, issue);
  const content = buildDentalExportContent(issue.patient);
  d.paragraph('A vizsgálat időpontja    ' + longDate(issue.examinedOn));
  ['Felső állcsont', 'Alsó állcsont'].forEach((title, i) => {
    d.reserve(88);
    d.print(left, d.y, title, d.strong, 14.5, navy);
    d.print(right, d.y, 'A beteg jobb oldalától a bal felé', d.sans, 8.5, muted, 'right');
    d.y += 11;
    const cell = measure / 16;
    content.rows.slice(16 * i, 16 * (i + 1)).forEach((row, j) => {
      const x = left + j * cell;
      const missing = row.code === 'H';
      d.page.drawRectangle({ x, y: height - d.y - 42, width: cell, height: 42, color: missing ? navy : rgb(.95, .96, .98), borderColor: rule, borderWidth: .45 });
      const color = missing ? rgb(1, 1, 1) : navy;
      d.print(x + cell / 2, d.y + 13, String(row.number), d.sans, 8, color, 'center');
      d.print(x + cell / 2, d.y + 33, row.code, d.bold, Math.min(11, (cell - 3) / d.bold.widthOfTextAtSize(row.code, 1)), color, 'center');
    });
    d.y += 67;
  });
  const labels = Object.entries(DENTAL_CODES)
    .filter(([, code]) => content.rows.some(row => row.code.split('+')[0] === code))
    .map(([base, code]) => code + '  ' + BASE_LABELS[base as keyof typeof BASE_LABELS].toLowerCase());
  if (content.rows.some(row => row.code.endsWith('D'))) labels.push('D  szuvasodás');
  labels.push('?  nincs rögzített alapállapot');
  d.paragraph(labels.join('     ·     '), 11.5);
  const extras = content.rows.filter(row => row.explicit && row.detail !== BASE_LABELS[row.base]);
  const implants = Object.entries(issue.patient.meglevoImplantatumok ?? {}).map(([pos, desc]) => `${pos}. foghely — implantátum ${desc ?? ''}`);
  const details = [
    ...extras.map(row => `${row.number}. foghely — ${row.detail}`),
    ...implants,
    ...(['upper', 'lower'] as const).flatMap(jaw => {
      const lines = dentalProsthesisLines(issue.patient, jaw).filter(line => !line.endsWith('nincs adat'));
      return lines.length ? [(jaw === 'upper' ? 'Felső' : 'Alsó') + ' állcsont — ' + lines.join(' · ')] : [];
    }),
    issue.patient.nemIsmertPoziciokbanImplantatumRészletek,
  ].filter(Boolean);
  const missing = content.rows.filter(row => row.code === 'H').map(row => row.number);
  if (missing.length) {
    d.heading('Hiányzó fogak');
    d.paragraph(missing.join(', ') + '.');
  }
  if (details.length) {
    d.heading('Kiegészítő megállapítások');
    details.forEach(line => d.paragraph(line!, 12));
  }
  return d.finish();
}

async function treatment(issue: Issue) {
  const d = await Letter.create(3, issue);
  for (const section of issue.treatment.sections) {
    d.heading(section.title);
    for (const text of section.lines) d.paragraph(text);
  }
  return d.finish();
}

export async function generateNeakLetters(issue: Issue) {
  const attachments = [await history(issue), await status(issue), await treatment(issue)];
  const first = await cover(issue, attachments.map(item => item.count));
  return [first.buffer, ...attachments.map(item => item.buffer)];
}
