import { getDbPool } from '@/lib/db';
import { sendMissingDataDigestEmail, type MissingDataDigestKind } from '@/lib/email';
import { queueAdminNotification } from '@/lib/email/admin-notification-queue';
import { insertUserTask } from '@/lib/user-tasks';
import {
  getPatientDataCompleteness,
  isRecommendedMissingItem,
  type MissingItem,
  type PatientCompletenessRow,
} from '@/lib/patient-data-completeness';
import { logger } from '@/lib/logger';

/**
 * Hiányzó betegadat-emlékeztetők az érintett orvosoknak.
 *
 * Minden olyan betegnél, akinek hiányzó klinikai vagy kutatási adata van,
 * értesítjük (e-mailben + feladatként):
 *  - a kezelőorvost (elsődleges és egyetlen rendes felelős), vagy ha nincs
 *    kijelölve, a beutaló orvost (ha a `patient_referral.beutalo_orvos` név egy
 *    `beutalo_orvos` szerepű felhasználóra illeszthető) + a legutóbbi
 *    fogpótlástanászt, akinél a betegnek időpontja volt.
 *
 * ÖSSZESÍTETT (digest) KÜLDÉS: egy futásból egy címzett típusonként (kezelő-
 * orvosi / beutalói / eszkalációs) PONTOSAN EGY e-mailt kap, amely az összes
 * érintett betegét felsorolja. Korábban betegenként külön levél ment, ami
 * e-mail-dömpingként érkezett és elnyomta a tényleges információt. A ciklus
 * ezért csak összegyűjti a tételeket (`queueDigestEntry`), a kiküldés a végén,
 * egyben történik (`flushDigests`).
 *
 * Idempotens / ismétlődő: a `missing_data_reminder_log` garantálja, hogy egy
 * (beteg, címzett) párnak 7 naponta legfeljebb egyszer kelljen szerepelnie egy
 * levélben. Ha egy hét után is hiányzik az adat, a következő futás összesítője
 * "ismételt" jelöléssel hozza a beteget. Ha az adat pótlásra kerül, a nyitott
 * `missing_data` feladatokat lezárjuk.
 *
 * AJÁNLOTT (nem kötelező) tételek — pl. email (`severity: 'warning'` a
 * lib/clinical-rules.ts-ben): ezekről az orvos LEGFELJEBB EGY figyelmeztetést
 * kap (az első összesítőben szerepelnek), utána nem ismétlődnek, nem nyitnak
 * feladatot és nem eszkalálódnak. Ha egy betegnél csak ajánlott tétel hiányzik,
 * a beteg az emlékeztetők szempontjából teljesnek számít.
 */

const REMINDER_COOLDOWN_DAYS = 7;
const PROSTHODONTIST_ROLE = 'fogpótlástanász';
const REFERRER_ROLE = 'beutalo_orvos';
/**
 * A kezelőorvos a betegadat-teljességért felelős EGYETLEN személy. Ez nem
 * DB-szerep, hanem címzett-címke: a kezelőorvos technikailag fogpótlástanász
 * vagy admin, de az emlékeztetők szempontjából külön, elsődleges felelős.
 */
const KEZELOORVOS_ROLE = 'kezeloorvos';

/**
 * Ennyi (heti) emlékeztető után az érintett orvost már nem nyaggatjuk tovább:
 * a beteget az adminhoz eszkaláljuk (a feladat nyitva marad).
 */
export const ESCALATION_AFTER = 3;

/** Eszkaláljunk-e? — az orvosnak eddig küldött emlékeztetők száma alapján. */
export function shouldEscalate(priorReminderCount: number): boolean {
  return priorReminderCount >= ESCALATION_AFTER;
}

/**
 * Ajánlott (nem kötelező) tételről — pl. email — ennyi figyelmeztetés mehet ki
 * egy (beteg, címzett) párnak összesen. Utána csend: se levél, se feladat.
 */
export const RECOMMENDED_REMINDER_LIMIT = 1;

/** Szerepeljen-e még az ajánlott tétel a levélben? — az eddigi emlékeztetők száma alapján. */
export function shouldRemindRecommended(priorReminderCount: number): boolean {
  return priorReminderCount < RECOMMENDED_REMINDER_LIMIT;
}

export interface MissingDataReminderResult {
  patientsWithMissing: number;
  /** Ténylegesen kiküldött e-mailek száma (címzettenként/típusonként EGY összesítő). */
  emailsSent: number;
  emailsDeferred: number;
  tasksCreated: number;
  tasksClosed: number;
  /** Eszkalált betegek száma (nem levélszám — az adminok is összesítőt kapnak). */
  escalations: number;
  /** Hiányos betegek kijelölt kezelőorvos nélkül (adminhoz jelezve). */
  noOwner: number;
  skipped: number;
  errors: number;
}

type RecipientRole =
  | typeof KEZELOORVOS_ROLE
  | typeof REFERRER_ROLE
  | typeof PROSTHODONTIST_ROLE
  | 'admin';

export type Recipient = {
  userId: string;
  email: string;
  name: string | null;
  role: RecipientRole;
};

/**
 * Az elsődleges címzettek eldöntése (tiszta, DB-mentes — így unit-tesztelhető).
 * A kezelőorvos az EGYETLEN rendes felelős; ha nincs kijelölve, a beutaló orvos
 * + legutóbbi fogpótlástanász a fallback, és `noOwner=true` (admin-jelzés).
 */
export function resolvePrimaryRecipients(
  kezeloorvos: Recipient | null,
  fallback: (Recipient | null)[]
): { recipients: Recipient[]; noOwner: boolean } {
  if (kezeloorvos) return { recipients: [kezeloorvos], noOwner: false };
  return { recipients: dedupeRecipients(fallback), noOwner: true };
}

/** Az érintett orvosok deduplikálása user-id alapján (egy orvos egyszer kap értesítőt). */
export function dedupeRecipients(recipients: (Recipient | null)[]): Recipient[] {
  const byId = new Map<string, Recipient>();
  for (const r of recipients) {
    if (r && r.email && !byId.has(r.userId)) byId.set(r.userId, r);
  }
  return Array.from(byId.values());
}

/** A hiányzó tételek rövid, ember által olvasható összegzése (logoláshoz / feladat-leíráshoz). */
export function formatMissingSummary(items: MissingItem[]): string {
  return items.map((i) => i.label).join(', ');
}

/**
 * A páciens által kitöltendő tételek, amelyekről az orvosok NEM kapnak
 * értesítőt / feladatot — ezeket a beteg a portálon pótolja (külön
 * emlékeztetőkkel, pl. OHIP-14). A kulcsok a getPatientDataCompleteness()
 * MissingItem.key értékeivel egyeznek.
 */
export const PATIENT_FILLABLE_KEYS: ReadonlySet<string> = new Set([
  'ohipT0',
  // Életmód-anamnézis + fogpótlás-elégedettség: a beteg a hiteles forrás,
  // a portálon tölti ki (lib/patient-selffill-reminders nudge-olja).
  'dohanyzas',
  'alkohol',
  'felsoFogpotlasElegedett',
  'alsoFogpotlasElegedett',
]);

/**
 * Az orvosi intézkedést igénylő (KÖTELEZŐ) hiányok: a teljes hiánylistából
 * kiszűrve a páciens által kitöltendő és az ajánlott (nem blokkoló) tételeket.
 * Ez nyit feladatot, ez ismétlődik hetente és ez eszkalálódik.
 */
export function doctorActionableMissing(row: PatientCompletenessRow): MissingItem[] {
  return [...row.clinicalMissing, ...row.researchMissing].filter(
    (i) => !PATIENT_FILLABLE_KEYS.has(i.key) && !isRecommendedMissingItem(i)
  );
}

/**
 * Az ajánlott (nem kötelező) hiányok — pl. email. Ezekről csak egyetlen
 * figyelmeztetés megy (RECOMMENDED_REMINDER_LIMIT), feladat és eszkaláció nélkül.
 */
export function recommendedMissing(row: PatientCompletenessRow): MissingItem[] {
  return [...row.clinicalMissing, ...row.researchMissing].filter(
    (i) => !PATIENT_FILLABLE_KEYS.has(i.key) && isRecommendedMissingItem(i)
  );
}

/**
 * A beutaló orvos által pótolható tételek: a beutalás-kori klinikai adatok
 * (indoklás, műtét, szövettan) és a kódolás (BNO, TNM). Ezekről elsődlegesen
 * a beutaló orvos kap emlékeztetőt — a kezelőorvosra csak akkor szállnak
 * vissza, ha a beutaló ESCALATION_AFTER emlékeztető után sem pótolta, vagy
 * nincs feloldható beutaló orvos.
 */
export const REFERRER_FILLABLE_KEYS: ReadonlySet<string> = new Set([
  'beutaloIndokolas',
  'mutetLeiras',
  'mutetIdeje',
  'szovettan',
  'bno',
  'tnmStaging',
]);

/**
 * Hiánylista felosztása felelős szerint (tiszta, DB-mentes — unit-tesztelhető).
 */
export function splitByResponsible(items: MissingItem[]): {
  referrerItems: MissingItem[];
  kezeloItems: MissingItem[];
} {
  return {
    referrerItems: items.filter((i) => REFERRER_FILLABLE_KEYS.has(i.key)),
    kezeloItems: items.filter((i) => !REFERRER_FILLABLE_KEYS.has(i.key)),
  };
}

/** Egy beteg tétele egy címzett összesítőjében. */
export interface DigestEntry {
  patientId: string;
  patientName: string | null;
  items: MissingItem[];
  /** Ment már erről a betegről emlékeztető ennek a címzettnek? */
  isFollowUp: boolean;
}

type DigestBucket = { recipient: Recipient; kind: MissingDataDigestKind; entries: DigestEntry[] };
type DigestMap = Map<string, DigestBucket>;

/**
 * Digest-kulcs: címzettenként ÉS levéltípusonként pontosan egy összesítő megy ki
 * (a beutalói lista más hangvételű és más mezőkről szól, mint a kezelőorvosi,
 * ezért nem olvad össze — de mindkettőből legfeljebb egy levél).
 */
export function digestKey(kind: MissingDataDigestKind, userId: string): string {
  return `${kind}:${userId}`;
}

/** Beteg hozzáadása egy címzett összesítőjéhez (e-mail még nem megy ki). */
function queueDigestEntry(
  digests: DigestMap,
  kind: MissingDataDigestKind,
  recipient: Recipient,
  entry: DigestEntry
): void {
  const key = digestKey(kind, recipient.userId);
  const bucket = digests.get(key) ?? { recipient, kind, entries: [] };
  bucket.entries.push(entry);
  digests.set(key, bucket);
}

// Other workflows use missing_data too, including episode-specific OHIP follow-up.
// Older data-completeness tasks may have no source.
const staffDataTasks = `task_type = 'missing_data' AND assignee_kind = 'staff'
  AND (metadata->>'source' IS NULL OR metadata->>'source' IN ('missing_data_reminder', 'missing_data_no_owner'))`;

export async function sendMissingDataReminders(): Promise<MissingDataReminderResult> {
  const pool = getDbPool();
  const result: MissingDataReminderResult = {
    patientsWithMissing: 0,
    emailsSent: 0,
    emailsDeferred: 0,
    tasksCreated: 0,
    tasksClosed: 0,
    escalations: 0,
    noOwner: 0,
    skipped: 0,
    errors: 0,
  };

  const report = await getPatientDataCompleteness();

  // Csak az orvosi intézkedést igénylő hiányokat vesszük figyelembe — a páciens
  // által kitöltendő tételek (pl. OHIP-14) nem váltanak ki orvosi értesítőt.
  // Az ajánlott tételek (pl. email) csak egyetlen figyelmeztetést érnek: a
  // feladat-lezárás szempontjából a csak-ajánlott hiányú beteg teljesnek számít.
  const incomplete = report.patients.filter(
    (p) => doctorActionableMissing(p).length > 0 || recommendedMissing(p).length > 0
  );
  const completeIds = report.patients
    .filter((p) => doctorActionableMissing(p).length === 0)
    .map((p) => p.patientId);

  result.patientsWithMissing = incomplete.length;

  // 1) Ha egy betegnél már minden adat megvan, a hozzá tartozó nyitott
  //    'missing_data' feladatokat automatikusan lezárjuk.
  if (completeIds.length > 0) {
    const closed = await pool.query(
      `UPDATE user_tasks
          SET status = 'done', completed_at = NOW()
        WHERE ${staffDataTasks}
          AND status = 'open'
          AND patient_id = ANY($1::uuid[])`,
      [completeIds]
    );
    result.tasksClosed = closed.rowCount ?? 0;
  }

  // 2) Hiányos betegenként az érintett orvosok feladatainak karbantartása és a
  //    címzettenkénti összesítők ÖSSZEÁLLÍTÁSA — e-mail ebben a ciklusban NEM
  //    megy ki. Egy orvos egy futásból pontosan egy levelet kap (típusonként),
  //    az összes érintett betegével; korábban betegenként külön levél ment, ami
  //    e-mail-dömpingként érkezett.
  //    A beutaló orvos által pótolható tételek (REFERRER_FILLABLE_KEYS)
  //    elsődlegesen a BEUTALÓHOZ kerülnek; a kezelőorvosra csak eszkalációként
  //    vagy feloldhatatlan beutalónál szállnak vissza. Minden más tétel a
  //    kezelőorvosé marad.
  const digests: DigestMap = new Map();

  for (const row of incomplete) {
    const patientId = row.patientId;
    try {
      const allMissing = doctorActionableMissing(row);
      const recommended = recommendedMissing(row);
      const { referrerItems, kezeloItems: baseKezeloItems } = splitByResponsible(allMissing);
      let kezeloItems = baseKezeloItems;

      // --- Beutaló-ág ---
      if (referrerItems.length > 0) {
        const referrer = await resolveReferrer(pool, patientId);
        if (!referrer) {
          // Nincs feloldható beutaló → a kezelőorvos örökli a tételeket.
          kezeloItems = [...kezeloItems, ...referrerItems];
        } else {
          const priorCount = await reminderCount(pool, patientId, referrer.userId);
          if (shouldEscalate(priorCount)) {
            // A beutalót eleget emlékeztettük — visszaszáll a kezelőorvosra
            // (a beutaló nyitott feladata megmarad, de több levelet nem kap).
            kezeloItems = [...kezeloItems, ...referrerItems];
            result.escalations++;
          } else {
            const taskCreated = await ensureMissingDataTask(
              pool,
              patientId,
              row.patientName,
              referrer,
              formatMissingSummary(referrerItems)
            );
            if (taskCreated) result.tasksCreated++;
            queueDigestEntry(digests, 'beutalo', referrer, {
              patientId,
              patientName: row.patientName,
              items: referrerItems,
              isFollowUp: priorCount > 0,
            });
          }
        }
      } else {
        // A beutaló-tételek rendben → a beutaló nyitott feladatai lezárhatók.
        result.tasksClosed += await closeRoleTasks(pool, patientId, REFERRER_ROLE);
      }

      if (kezeloItems.length === 0) {
        // A kezelőorvosnak nincs KÖTELEZŐ teendője ennél a betegnél — a nyitott
        // kezelőorvosi feladatait lezárjuk.
        result.tasksClosed += await closeRoleTasks(pool, patientId, KEZELOORVOS_ROLE);
        if (recommended.length > 0) {
          // Csak ajánlott tétel (pl. email) hiányzik: egyetlen figyelmeztetés,
          // feladat, eszkaláció és admin-jelzés nélkül — utána csend.
          await queueRecommendedOnlyWarning(pool, digests, row, recommended, result);
        }
        continue;
      }

      const missingItems = kezeloItems;
      const summary = formatMissingSummary(missingItems);

      // A kezelőorvos az elsődleges és EGYETLEN rendes felelős. Ha ki van
      // jelölve, csak ő kapja az emlékeztetőt (a beutaló orvost / fogpótlás-
      // tanászt nem nyaggatjuk — egy beteg = egy számon kérhető felelős).
      // Ha NINCS kezelőorvos, ez maga is elszámoltathatósági hiba: jelezzük az
      // adminnak (kezelőorvost kell kijelölni), és visszaesünk a beutaló orvosra
      // + legutóbbi fogpótlástanászra, hogy az adat addig is gazdára találjon.
      const kezeloorvos = await resolveKezeloorvos(pool, patientId);
      // A fallback címzetteket csak akkor oldjuk fel, ha nincs kezelőorvos
      // (rövidre zárás — kezelőorvossal nincs felesleges DB-hívás).
      const fallback = kezeloorvos
        ? []
        : [
            await resolveReferrer(pool, patientId),
            await resolveLatestProsthodontist(pool, patientId),
          ];
      const { recipients, noOwner } = resolvePrimaryRecipients(kezeloorvos, fallback);

      if (noOwner) {
        await flagNoOwner(pool, patientId, row.patientName, summary, result);
      }

      if (recipients.length === 0) {
        result.skipped++;
        continue;
      }

      let needsEscalation = false;
      for (const recipient of recipients) {
        // Nyitott feladat biztosítása (a cooldown / eszkaláció előtt), hogy a
        // teendő látható maradjon, amíg a hiány fennáll.
        const taskCreated = await ensureMissingDataTask(
          pool,
          patientId,
          row.patientName,
          recipient,
          summary
        );
        if (taskCreated) result.tasksCreated++;

        // Eddig hány emlékeztetőt küldtünk ennek az orvosnak erről a betegről?
        const priorCount = await reminderCount(pool, patientId, recipient.userId);

        if (shouldEscalate(priorCount)) {
          // Az orvost már elégszer (>= ESCALATION_AFTER) emlékeztettük — nem
          // nyaggatjuk tovább; a feladata nyitva marad, a beteget eszkaláljuk.
          needsEscalation = true;
          result.skipped++;
          continue;
        }

        queueDigestEntry(digests, 'kezeloorvos', recipient, {
          patientId,
          patientName: row.patientName,
          // Az ajánlott tételek (pl. email) csak az ELSŐ levélben szerepelnek —
          // egy figyelmeztetés után nem ismételjük őket.
          items: shouldRemindRecommended(priorCount)
            ? [...missingItems, ...recommended]
            : missingItems,
          isFollowUp: priorCount > 0,
        });
      }

      // Eszkaláció az adminokhoz, ha valamelyik orvos elérte a küszöböt. Az
      // adminok is EGY összesítőt kapnak az összes eszkalált beteggel.
      if (needsEscalation) {
        result.escalations++;
        const admins = await resolveAdmins(pool);
        for (const admin of admins) {
          const taskCreated = await ensureMissingDataTask(
            pool,
            patientId,
            row.patientName,
            admin,
            summary
          );
          if (taskCreated) result.tasksCreated++;

          const priorCount = await reminderCount(pool, patientId, admin.userId);
          queueDigestEntry(digests, 'escalation', admin, {
            patientId,
            patientName: row.patientName,
            items: missingItems,
            isFollowUp: priorCount > 0,
          });
        }
      }
    } catch (err) {
      logger.error(`[missing-data-reminders] Hiba a(z) ${patientId} betegnél:`, err);
      result.errors++;
    }
  }

  // 3) Címzettenként EGY összesítő e-mail kiküldése (betegenkénti cooldownnal:
  //    csak azok a betegek kerülnek a levélbe, akikről 7 napja nem ment
  //    értesítő az adott címzettnek).
  await flushDigests(pool, digests, result);

  return result;
}

/**
 * A felgyűlt összesítők kiküldése: címzettenként egy e-mail, benne minden
 * esedékes beteg. A 7 napos cooldown betegenként külön érvényesül — a friss
 * (nemrég jelzett) betegek kimaradnak a levélből, a többi mehet.
 */
async function flushDigests(
  pool: ReturnType<typeof getDbPool>,
  digests: DigestMap,
  result: MissingDataReminderResult
): Promise<void> {
  for (const digest of Array.from(digests.values())) {
    const { recipient, kind } = digest;
    try {
      const due: DigestEntry[] = [];
      for (const entry of digest.entries) {
        const recent = await hasRecentReminder(pool, entry.patientId, recipient.userId);
        if (recent) result.skipped++;
        else due.push(entry);
      }
      if (due.length === 0) continue;

      let deferred = false;
      await sendMissingDataDigestEmail({
        onSkipped: reason => { deferred = reason === 'deferred'; },
        to: recipient.email,
        recipientName: recipient.name,
        kind,
        entries: due.map((e) => ({
          patientId: e.patientId,
          patientName: e.patientName,
          missingItems: e.items,
          isFollowUp: e.isFollowUp,
        })),
      });
      // The durable digest entry also consumes the weekly reminder. Otherwise
      // each of the 60 cron runs would add the same notice again.
      if (deferred) result.emailsDeferred++;
      else result.emailsSent++;

      for (const entry of due) {
        await pool.query(
          `INSERT INTO missing_data_reminder_log
             (patient_id, recipient_user_id, recipient_role, email_to, missing_summary)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            entry.patientId,
            recipient.userId,
            recipient.role,
            recipient.email,
            formatMissingSummary(entry.items),
          ]
        );
      }

      // A saját összefoglaló már tartalmazza a várakozó tételt.
      if (deferred) continue;
      // Az admin-digestbe is EGY sor kerül levelenként (nem betegenként).
      await queueAdminNotification(
        kind === 'escalation' ? 'missing_data_escalated' : 'missing_data_reminder_sent',
        `${DIGEST_NOTIFICATION_LABEL[kind]} — ${recipient.name ?? recipient.email} (${due.length} beteg)`,
        {
          recipientUserId: recipient.userId,
          role: recipient.role,
          kind,
          patientCount: due.length,
          patientIds: due.map((e) => e.patientId),
          escalation: kind === 'escalation',
        }
      ).catch(() => {});
    } catch (err) {
      logger.error(`[missing-data-reminders] Összesítő hiba (${recipient.email}):`, err);
      result.errors++;
    }
  }
}

/**
 * Csak ajánlott (nem kötelező) hiányú beteg — pl. csak az email nincs meg:
 * a felelős orvos EGYETLEN figyelmeztetést kap az összesítőben, feladat,
 * eszkaláció és „nincs kezelőorvos" admin-jelzés nélkül. Ha erről a betegről
 * már ment neki emlékeztető, többé nem szerepel a levélben.
 */
async function queueRecommendedOnlyWarning(
  pool: ReturnType<typeof getDbPool>,
  digests: DigestMap,
  row: PatientCompletenessRow,
  recommended: MissingItem[],
  result: MissingDataReminderResult
): Promise<void> {
  const patientId = row.patientId;
  const kezeloorvos = await resolveKezeloorvos(pool, patientId);
  const fallback = kezeloorvos
    ? []
    : [await resolveReferrer(pool, patientId), await resolveLatestProsthodontist(pool, patientId)];
  const { recipients } = resolvePrimaryRecipients(kezeloorvos, fallback);
  if (recipients.length === 0) {
    result.skipped++;
    return;
  }

  for (const recipient of recipients) {
    const priorCount = await reminderCount(pool, patientId, recipient.userId);
    if (!shouldRemindRecommended(priorCount)) {
      result.skipped++;
      continue;
    }
    queueDigestEntry(digests, 'kezeloorvos', recipient, {
      patientId,
      patientName: row.patientName,
      items: recommended,
      isFollowUp: false,
    });
  }
}

const DIGEST_NOTIFICATION_LABEL: Record<MissingDataDigestKind, string> = {
  kezeloorvos: 'Kezelőorvosi összesítő',
  beutalo: 'Beutalói összesítő',
  escalation: 'Eszkalációs összesítő',
};

/**
 * Egy adott szerep-címkéjű címzett nyitott 'missing_data' feladatainak lezárása
 * egy betegnél — akkor hívjuk, ha az adott felelős tétel-listája kiürült.
 */
async function closeRoleTasks(
  pool: ReturnType<typeof getDbPool>,
  patientId: string,
  role: RecipientRole
): Promise<number> {
  const res = await pool.query(
    `UPDATE user_tasks
        SET status = 'done', completed_at = NOW()
      WHERE ${staffDataTasks}
        AND status = 'open'
        AND patient_id = $1
        AND metadata->>'role' = $2`,
    [patientId, role]
  );
  return res.rowCount ?? 0;
}

/** Volt-e e-mail ennek a (beteg, címzett) párnak a cooldown-ablakon belül? */
async function hasRecentReminder(
  pool: ReturnType<typeof getDbPool>,
  patientId: string,
  recipientUserId: string
): Promise<boolean> {
  const res = await pool.query(
    `SELECT 1 FROM missing_data_reminder_log
      WHERE patient_id = $1 AND recipient_user_id = $2
        AND sent_at > NOW() - INTERVAL '${REMINDER_COOLDOWN_DAYS} days'
      LIMIT 1`,
    [patientId, recipientUserId]
  );
  return res.rows.length > 0;
}

/** Eddig hány emlékeztetőt logoltunk ennek a (beteg, címzett) párnak. */
async function reminderCount(
  pool: ReturnType<typeof getDbPool>,
  patientId: string,
  recipientUserId: string,
): Promise<number> {
  const res = await pool.query(
    `SELECT count(*)::int AS c FROM missing_data_reminder_log
      WHERE patient_id = $1 AND recipient_user_id = $2`,
    [patientId, recipientUserId],
  );
  return (res.rows[0]?.c as number) ?? 0;
}

/** Aktív admin felhasználók (e-maillel) — az eszkaláció címzettjei. */
async function resolveAdmins(
  pool: ReturnType<typeof getDbPool>,
): Promise<Recipient[]> {
  const res = await pool.query(
    `SELECT id, email, doktor_neve
       FROM users
      WHERE role = 'admin' AND active IS NOT FALSE
        AND email IS NOT NULL AND btrim(email) <> ''`,
  );
  return res.rows.map((r) => ({
    userId: r.id as string,
    email: r.email as string,
    name: (r.doktor_neve as string) ?? null,
    role: 'admin' as const,
  }));
}

/**
 * A beutaló orvos feloldása felhasználói fiókra. A `patient_referral.beutalo_orvos`
 * csak szabad szöveges név, ezért normalizált (kisbetűs, trimmelt) névegyezést
 * keresünk a `beutalo_orvos` szerepű felhasználók között. Ha nincs egyértelmű
 * találat, `null` (a beutaló orvost kihagyjuk).
 */
/**
 * Egyetlen beteg orvosi intézkedést igénylő hiányai (a heti riporttal azonos
 * forrásból, hogy ne térjen el a logika). Üres tömb = nincs mit pótolniuk az
 * orvosoknak (a páciens-kitöltendő tételek, pl. OHIP-14, és az ajánlott, nem
 * kötelező tételek, pl. email, ki vannak szűrve).
 */
export async function getDoctorActionableMissingForPatient(
  patientId: string,
): Promise<MissingItem[]> {
  const report = await getPatientDataCompleteness({ patientId });
  const row = report.patients[0];
  if (!row) return [];
  return doctorActionableMissing(row);
}

/**
 * A beteghez tartozó nyitott 'missing_data' feladatok lezárása, AMINT a hiányzó
 * adat bekerült (bárki — staff vagy maga a beteg — pótolta). Így a feladat nem
 * csak kézi kipipálással szűnik meg. Visszatérés: a lezárt feladatok száma.
 */
export async function reconcileMissingDataTasks(patientId: string): Promise<number> {
  const missing = await getDoctorActionableMissingForPatient(patientId);
  if (missing.length > 0) return 0;

  const pool = getDbPool();
  const closed = await pool.query(
    `UPDATE user_tasks
        SET status = 'done', completed_at = NOW()
      WHERE ${staffDataTasks}
        AND status = 'open'
        AND patient_id = $1`,
    [patientId],
  );
  return closed.rowCount ?? 0;
}

/**
 * Fire-and-forget burkoló a betegadat-mentési útvonalakhoz — sosem dob, csak
 * logol (a `recomputeKezeleoorvosSilent` mintájára). A hívó tranzakció
 * commitja UTÁN hívd, hogy a friss adatot lássa.
 */
export function reconcileMissingDataTasksSilent(patientId: string): void {
  reconcileMissingDataTasks(patientId).catch((err) => {
    logger.error(`[missing-data-reminders] reconcile hiba (${patientId}):`, err);
  });
}

/**
 * A beteg kijelölt kezelőorvosa (`patients.kezeleoorvos_user_id`) mint elsődleges
 * felelős. Csak aktív, e-mail-címmel rendelkező felhasználót ad vissza; ha nincs
 * kijelölve vagy nincs e-mailje, `null` (ekkor a hívó no-owner ágra esik).
 */
async function resolveKezeloorvos(
  pool: ReturnType<typeof getDbPool>,
  patientId: string
): Promise<Recipient | null> {
  const res = await pool.query(
    `SELECT u.id, u.email, u.doktor_neve
       FROM patients p
       JOIN users u
         ON u.id = p.kezeleoorvos_user_id
        AND u.active IS NOT FALSE
      WHERE p.id = $1
      LIMIT 1`,
    [patientId]
  );
  const r = res.rows[0];
  if (!r || !r.email) return null;
  return { userId: r.id, email: r.email, name: r.doktor_neve ?? null, role: KEZELOORVOS_ROLE };
}

/**
 * Kezelőorvos nélküli, hiányos beteg jelzése az adminoknak: a napi összegző
 * digestbe (`missing_data_no_owner`) + nyitott admin-feladatként, hogy a
 * vezetés kijelölhessen egy felelős kezelőorvost. Idempotens: betegenként és
 * adminonként legfeljebb egy nyitott no-owner feladat.
 */
async function flagNoOwner(
  pool: ReturnType<typeof getDbPool>,
  patientId: string,
  patientName: string | null,
  summary: string,
  result: MissingDataReminderResult
): Promise<void> {
  result.noOwner++;

  await queueAdminNotification(
    'missing_data_no_owner',
    `${patientName ?? 'Beteg'} — nincs kijelölt kezelőorvos (hiányzó adat: ${summary})`,
    { patientId, missing: summary }
  ).catch(() => {});

  const betegLabel = patientName?.trim() ? patientName.trim() : 'beteg';
  const admins = await resolveAdmins(pool);
  for (const admin of admins) {
    const existing = await pool.query(
      `SELECT 1 FROM user_tasks
        WHERE ${staffDataTasks}
          AND status = 'open'
          AND patient_id = $1
          AND assignee_user_id = $2
          AND metadata->>'source' = 'missing_data_no_owner'
        LIMIT 1`,
      [patientId, admin.userId]
    );
    if (existing.rows.length > 0) continue;

    await insertUserTask({
      assigneeKind: 'staff',
      assigneeUserId: admin.userId,
      assigneePatientId: null,
      patientId,
      taskType: 'missing_data',
      title: `Kezelőorvos kijelölése szükséges – ${betegLabel}`,
      description: summary ? `Hiányos beteg felelős nélkül. Hiányzó adatok: ${summary}` : 'Hiányos beteg kijelölt kezelőorvos nélkül.',
      metadata: { source: 'missing_data_no_owner' },
      createdByUserId: admin.userId,
    });
    result.tasksCreated++;
  }
}

async function resolveReferrer(
  pool: ReturnType<typeof getDbPool>,
  patientId: string
): Promise<Recipient | null> {
  // Elsődlegesen a feloldott FK (megbízható); ha nincs, visszaesünk a
  // normalizált név-egyezésre (régi, FK nélküli rekordokra).
  const res = await pool.query(
    `SELECT u.id, u.email, u.doktor_neve
       FROM patient_referral pr
       JOIN users u
         ON u.role = $2
        AND u.active IS NOT FALSE
        AND (
          u.id = pr.beutalo_orvos_user_id
          OR (
            pr.beutalo_orvos_user_id IS NULL
            AND pr.beutalo_orvos IS NOT NULL
            AND btrim(pr.beutalo_orvos) <> ''
            AND lower(btrim(u.doktor_neve)) = lower(btrim(pr.beutalo_orvos))
          )
        )
      WHERE pr.patient_id = $1
      LIMIT 1`,
    [patientId, REFERRER_ROLE]
  );
  const r = res.rows[0];
  if (!r || !r.email) return null;
  return { userId: r.id, email: r.email, name: r.doktor_neve ?? null, role: REFERRER_ROLE };
}

/**
 * A legutóbbi fogpótlástanász, akinél a betegnek időpontja volt. Az
 * `appointments.dentist_email` alapján joinolunk a `fogpótlástanász` szerepű
 * felhasználókra, a lemondott / elutasított időpontokat kihagyva.
 */
async function resolveLatestProsthodontist(
  pool: ReturnType<typeof getDbPool>,
  patientId: string
): Promise<Recipient | null> {
  const res = await pool.query(
    `SELECT u.id, u.email, u.doktor_neve
       FROM appointments a
       JOIN users u
         ON lower(btrim(u.email)) = lower(btrim(a.dentist_email))
        AND u.role = $2
        AND u.active IS NOT FALSE
      WHERE a.patient_id = $1
        AND (a.appointment_status IS NULL
             OR a.appointment_status NOT IN ('cancelled_by_doctor', 'cancelled_by_patient'))
        AND (a.approval_status IS NULL OR a.approval_status <> 'rejected')
      ORDER BY a.start_time DESC NULLS LAST
      LIMIT 1`,
    [patientId, PROSTHODONTIST_ROLE]
  );
  const r = res.rows[0];
  if (!r || !r.email) return null;
  return { userId: r.id, email: r.email, name: r.doktor_neve ?? null, role: PROSTHODONTIST_ROLE };
}

/**
 * Nyitott 'missing_data' feladat biztosítása az adott (beteg, címzett) párra.
 * Ha már van nyitott ilyen feladat, nem hozunk létre újat. Visszatérés: `true`,
 * ha most jött létre feladat.
 */
async function ensureMissingDataTask(
  pool: ReturnType<typeof getDbPool>,
  patientId: string,
  patientName: string | null,
  recipient: Recipient,
  summary: string
): Promise<boolean> {
  const existing = await pool.query(
    `SELECT 1 FROM user_tasks
      WHERE ${staffDataTasks}
        AND status = 'open'
        AND patient_id = $1
        AND assignee_user_id = $2
      LIMIT 1`,
    [patientId, recipient.userId]
  );
  if (existing.rows.length > 0) return false;

  const betegLabel = patientName?.trim() ? patientName.trim() : 'beteg';
  await insertUserTask({
    assigneeKind: 'staff',
    assigneeUserId: recipient.userId,
    assigneePatientId: null,
    patientId,
    taskType: 'missing_data',
    title: `Hiányzó betegadatok pótlása – ${betegLabel}`,
    description: summary ? `Hiányzó adatok: ${summary}` : null,
    metadata: { source: 'missing_data_reminder', role: recipient.role },
    createdByUserId: recipient.userId,
  });
  return true;
}
