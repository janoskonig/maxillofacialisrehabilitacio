import { sendEmail, type SendEmailOptions } from './config';
import { formatDateForEmail, formatDateForEmailShort, getBaseUrlForEmail } from './templates';
import { queueAdminNotification } from './admin-notification-queue';
import { ohip14TimepointOptions } from '@/lib/types';

/** For callers that record a sent timestamp or report the number delivered. */
async function submitStaffEmail(options: SendEmailOptions): Promise<boolean> {
  let submitted = true;
  await sendEmail({ ...options, onSkipped: () => { submitted = false; } });
  return submitted;
}

function patientGreeting(name: string | null, nem?: string | null, fallback = 'Betegünk'): string {
  if (name) return `Kedves ${name.trim()}`;
  if (nem === 'no') return 'Tisztelt Asszonyom';
  if (nem === 'ferfi') return 'Tisztelt Uram';
  return `Kedves ${fallback}`;
}

/**
 * Send user approval email
 */
export async function sendApprovalEmail(userEmail: string): Promise<void> {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Fiók jóváhagyva</h2>
      <p>Kedves felhasználó,</p>
      <p>Örömmel értesítjük, hogy fiókja jóváhagyásra került. Most már be tud jelentkezni a rendszerbe.</p>
      <p>Bejelentkezéshez kérjük, használja a regisztrációkor megadott email címét és jelszavát.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    emailType: 'account',
    to: userEmail,
    subject: 'Fiók jóváhagyva - Maxillofaciális Rehabilitáció',
    html,
  });
}

/**
 * Jelszó-visszaállítás helyett küldött tájékoztató inaktív fiókhoz: kimondja,
 * hogy NEM a jelszó hibás, ezért visszaállító link nem is megy.
 */
export async function sendAccountInactiveNoticeEmail(
  userEmail: string,
  kind: 'deactivated' | 'pending_approval' | 'unknown'
): Promise<void> {
  const explanation =
    kind === 'deactivated'
      ? 'Ehhez a fiókhoz jelszó-visszaállítást kért, de a fiókot az adminisztrátor <strong>inaktiválta</strong>. A jelszava nem hibás, és a visszaállítás nem segítene, ezért visszaállító linket nem küldtünk.'
      : kind === 'pending_approval'
        ? 'Ehhez a fiókhoz jelszó-visszaállítást kért, de a fiók <strong>még jóváhagyásra vár</strong>. A jelszava nem hibás, a jóváhagyás után ugyanazzal be tud majd jelentkezni; a jóváhagyásról külön e-mailt küldünk.'
        : 'Ehhez a fiókhoz jelszó-visszaállítást kért, de a fiók <strong>inaktív</strong>. A jelszava nem hibás, és a visszaállítás nem segítene, ezért visszaállító linket nem küldtünk.';
  const nextStep =
    kind === 'pending_approval'
      ? 'Ha sürgős, kérjük, jelezze az adminisztrátornak.'
      : 'Ha úgy gondolja, hogy ez tévedés, vagy újra hozzáférésre van szüksége, kérjük, forduljon az adminisztrátorhoz — csak ő tudja a fiókot újraaktiválni.';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #b45309;">A fiók inaktív — a jelszó nem hibás</h2>
      <p>Kedves felhasználó,</p>
      <p>${explanation}</p>
      <p>${nextStep}</p>
      <p style="color: #666; font-size: 12px; margin-top: 30px;">
        Ha nem Ön kérte a jelszó-visszaállítást, kérjük, hagyja figyelmen kívül ezt az e-mailt.
      </p>
      <p style="color: #666; font-size: 12px;">
        Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer
      </p>
    </div>
  `;

  await sendEmail({
    to: userEmail,
    subject: 'A fiók inaktív - a jelszó nem hibás - Maxillofaciális Rehabilitáció',
    html,
    emailType: 'account_inactive_notice',
  });
}

/**
 * Send password reset email
 */
export async function sendPasswordResetEmail(
  userEmail: string,
  resetToken: string,
  request?: { headers?: { get: (name: string) => string | null }; nextUrl?: { origin: string } }
): Promise<void> {
  const baseUrl = getBaseUrlForEmail(request);
  const resetUrl = `${baseUrl}/reset-password?token=${resetToken}`;

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Jelszó-visszaállítás</h2>
      <p>Kedves felhasználó,</p>
      <p>Kérvényt kaptunk a jelszó-visszaállításához. Ha Ön kérte ezt, kattintson az alábbi linkre:</p>
      <p style="margin: 20px 0;">
        <a href="${resetUrl}" 
           clicktracking="off"
           style="background-color: #2563eb; color: white; padding: 12px 24px; 
                  text-decoration: none; border-radius: 5px; display: inline-block;">
          Jelszó visszaállítása
        </a>
      </p>
      <p>Vagy másolja be ezt a linket a böngészőbe:</p>
      <p style="word-break: break-all; color: #666;">${resetUrl}</p>
      <p style="color: #dc2626; font-size: 12px; margin-top: 20px;">
        <strong>Fontos:</strong> Ez a link 1 órán belül lejár. Ha nem Ön kérte a jelszó-visszaállítást, kérjük hagyja figyelmen kívül ezt az emailt. A jelszava nem változik meg.
      </p>
      <p style="color: #666; font-size: 12px; margin-top: 30px;">
        Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer
      </p>
    </div>
  `;

  await sendEmail({
    emailType: 'account',
    to: userEmail,
    subject: 'Jelszó-visszaállítás - Maxillofaciális Rehabilitáció',
    html,
  });
}

/**
 * Send appointment booking notification
 */
export async function sendAppointmentBookingNotification(
  dentistEmail: string,
  patientName: string | null,
  patientTaj: string | null,
  appointmentTime: Date,
  surgeonName: string,
  icsFile: Buffer,
  cim?: string | null,
  teremszam?: string | null
): Promise<void> {
  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
  const displayCim = cim || DEFAULT_CIM;
  
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Új időpont foglalás</h2>
      <p>Kedves fogpótlástanász,</p>
      <p>Egy új időpont lett lefoglalva:</p>
      <ul>
        <li><strong>Beteg neve:</strong> ${patientName || 'Név nélküli'}</li>
        <li><strong>TAJ szám:</strong> ${patientTaj || 'Nincs megadva'}</li>
        <li><strong>Időpont:</strong> ${formatDateForEmail(appointmentTime)}</li>
        <li><strong>Cím:</strong> ${displayCim}</li>
        ${teremszam ? `<li><strong>Teremszám:</strong> ${teremszam}</li>` : ''}
        <li><strong>Beutaló orvos:</strong> ${surgeonName}</li>
      </ul>
      <p>Az időpont részleteit a mellékelt naptár fájlban találja, amelyet importálhat naptárkezelő alkalmazásába.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    emailType: 'appointment',
    to: dentistEmail,
    subject: 'Új időpont foglalás - Maxillofaciális Rehabilitáció',
    html,
    attachments: [
      {
        filename: 'appointment.ics',
        content: icsFile,
        contentType: 'text/calendar',
      },
    ],
  });
}

/**
 * Send appointment booking notification to patient
 */
export async function sendAppointmentBookingNotificationToPatient(
  patientEmail: string,
  patientName: string | null,
  patientNem: string | null,
  appointmentTime: Date,
  dentistFullName: string,
  dentistEmail: string,
  icsFile: Buffer,
  patientId: string,
  cim?: string | null,
  teremszam?: string | null,
  adminEmail?: string | null,
): Promise<void> {
  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
  const displayCim = cim || DEFAULT_CIM;
  
  const formattedDate = formatDateForEmail(appointmentTime);
  
  let formattedAddress = displayCim.replace(/,/g, '');
  if (teremszam) {
    formattedAddress = `${formattedAddress.replace(/\.$/, '')}. ${teremszam}. terem`;
  } else {
    formattedAddress = formattedAddress.replace(/\.$/, '');
  }
  
  const greeting = patientGreeting(patientName, patientNem);
  
  let contactText = 'rendszerünkön keresztül';
  if (adminEmail && dentistEmail) {
    const adminEmailLower = adminEmail.toLowerCase();
    const dentistEmailLower = dentistEmail.toLowerCase();
    
    if (adminEmailLower === dentistEmailLower) {
      contactText = `az adminisztrátorral (${adminEmail}) vagy a kezelőorvossal (${dentistEmail})`;
    } else {
      const parts: string[] = [];
      parts.push(`az adminisztrátorral (${adminEmail})`);
      parts.push(`a kezelőorvossal (${dentistEmail})`);
      contactText = parts.join(' vagy ');
    }
  } else if (adminEmail) {
    contactText = `az adminisztrátorral (${adminEmail})`;
  } else if (dentistEmail) {
    contactText = `a kezelőorvossal (${dentistEmail})`;
  }
  
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Új időpont foglalás</h2>
      <p>${greeting}!</p>
      <p>Időpontfoglalását sikeresen rögzítettük:</p>
      <ul>
        <li><strong>Időpont:</strong> ${formattedDate}</li>
        <li><strong>Cím:</strong> ${formattedAddress}</li>
        <li><strong>Kezelőorvos:</strong> ${dentistFullName}</li>
      </ul>
      <p>Kérjük pontosan érkezzen! Ha bármilyen kérdése van, vagy módosítani szeretné az időpontot, kérjük, lépjen kapcsolatba velünk a ${contactText} elérhetőségeken.</p>
      <p>Az időpont részleteit a mellékelt naptár fájlban találja, amelyet importálhat naptárkezelő alkalmazásába.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    to: patientEmail,
    subject: 'Új időpont foglalás - Maxillofaciális Rehabilitáció',
    html,
    attachments: [
      {
        filename: 'appointment.ics',
        content: icsFile,
        contentType: 'text/calendar',
      },
    ],
    patientId,
  });
}

/**
 * No-op: admin notification is handled by the approve route → daily summary pipeline.
 */
export async function sendAppointmentBookingNotificationToAdmins(
  _adminEmails: string[],
  _patientName: string | null,
  _patientTaj: string | null,
  _appointmentTime: Date,
  _surgeonName: string,
  _dentistName: string,
  _icsFile: Buffer,
  _cim?: string | null,
  _teremszam?: string | null
): Promise<void> {}

/**
 * Send appointment cancellation notification to dentist
 */
export async function sendAppointmentCancellationNotification(
  dentistEmail: string,
  patientName: string | null,
  patientTaj: string | null,
  appointmentTime: Date,
  cancelledBy: string,
  cancellationReason?: string | null,
  onSkipped?: SendEmailOptions['onSkipped'],
): Promise<void> {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #dc2626;">Időpont lemondva</h2>
      <p>Kedves fogpótlástanász,</p>
      <p>Egy időpont lemondásra került:</p>
      <ul>
        <li><strong>Beteg neve:</strong> ${patientName || 'Név nélküli'}</li>
        <li><strong>TAJ szám:</strong> ${patientTaj || 'Nincs megadva'}</li>
        <li><strong>Időpont:</strong> ${formatDateForEmail(appointmentTime)}</li>
        <li><strong>Lemondta:</strong> ${cancelledBy}</li>
        ${cancellationReason ? `<li><strong>Lemondás indoka:</strong> ${cancellationReason}</li>` : ''}
      </ul>
      <p>Az időpont újra elérhetővé vált a rendszerben.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    emailType: 'appointment',
    onSkipped,
    to: dentistEmail,
    subject: 'Időpont lemondva - Maxillofaciális Rehabilitáció',
    html,
  });
}

/**
 * Send appointment cancellation notification to patient
 */
export async function sendAppointmentCancellationNotificationToPatient(
  patientEmail: string,
  patientName: string | null,
  appointmentTime: Date,
  dentistName: string,
  patientId: string,
  onSkipped?: SendEmailOptions['onSkipped'],
): Promise<void> {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #dc2626;">Időpont lemondva</h2>
      <p>Kedves ${patientName || 'Beteg'}!</p>
      <p>Időpontfoglalását lemondtuk:</p>
      <ul>
        <li><strong>Időpont:</strong> ${formatDateForEmail(appointmentTime)}</li>
        <li><strong>Fogpótlástanász:</strong> ${dentistName}</li>
      </ul>
      <p>Ha új időpontot szeretne foglalni, kérjük, lépjen kapcsolatba velünk.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    onSkipped,
    to: patientEmail,
    subject: 'Időpont lemondva - Maxillofaciális Rehabilitáció',
    html,
    patientId,
  });
}

/**
 * Send appointment modification notification to dentist
 */
export async function sendAppointmentModificationNotification(
  dentistEmail: string,
  patientName: string | null,
  patientTaj: string | null,
  oldAppointmentTime: Date,
  newAppointmentTime: Date,
  modifiedBy: string,
  icsFile: Buffer,
  onSkipped?: SendEmailOptions['onSkipped'],
): Promise<void> {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #f59e0b;">Időpont módosítva</h2>
      <p>Kedves fogpótlástanász,</p>
      <p>Egy időpont módosításra került:</p>
      <ul>
        <li><strong>Beteg neve:</strong> ${patientName || 'Név nélküli'}</li>
        <li><strong>TAJ szám:</strong> ${patientTaj || 'Nincs megadva'}</li>
        <li><strong>Régi időpont:</strong> ${formatDateForEmail(oldAppointmentTime)}</li>
        <li><strong>Új időpont:</strong> ${formatDateForEmail(newAppointmentTime)}</li>
        <li><strong>Módosította:</strong> ${modifiedBy}</li>
      </ul>
      <p>Az új időpont részleteit a mellékelt naptár fájlban találja, amelyet importálhat naptárkezelő alkalmazásába.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    emailType: 'appointment',
    onSkipped,
    to: dentistEmail,
    subject: 'Időpont módosítva - Maxillofaciális Rehabilitáció',
    html,
    attachments: [
      {
        filename: 'appointment.ics',
        content: icsFile,
        contentType: 'text/calendar',
      },
    ],
  });
}

/**
 * Send appointment modification notification to patient
 */
export async function sendAppointmentModificationNotificationToPatient(
  patientEmail: string,
  patientName: string | null,
  oldAppointmentTime: Date,
  newAppointmentTime: Date,
  dentistName: string,
  icsFile: Buffer,
  patientId: string,
  onSkipped?: SendEmailOptions['onSkipped'],
): Promise<void> {
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #f59e0b;">Időpont módosítva</h2>
      <p>Kedves ${patientName || 'Beteg'}!</p>
      <p>Időpontfoglalását módosítottuk:</p>
      <ul>
        <li><strong>Régi időpont:</strong> ${formatDateForEmail(oldAppointmentTime)}</li>
        <li><strong>Új időpont:</strong> ${formatDateForEmail(newAppointmentTime)}</li>
        <li><strong>Fogpótlástanász:</strong> ${dentistName}</li>
      </ul>
      <p>Kérjük, hogy az új időpontot tartsa be. Ha bármilyen kérdése van, kérjük, lépjen kapcsolatba velünk.</p>
      <p>Az új időpont részleteit a mellékelt naptár fájlban találja, amelyet importálhat naptárkezelő alkalmazásába.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    onSkipped,
    to: patientEmail,
    subject: 'Időpont módosítva - Maxillofaciális Rehabilitáció',
    html,
    attachments: [
      {
        filename: 'appointment.ics',
        content: icsFile,
        contentType: 'text/calendar',
      },
    ],
    patientId,
  });
}

/**
 * Send appointment time slot freed notification (when patient is deleted).
 * For admin recipients (string[]) the notification is queued for daily summary.
 * For individual dentists (string) the email is sent immediately.
 */
export async function sendAppointmentTimeSlotFreedNotification(
  recipientEmail: string | string[],
  patientName: string | null,
  patientTaj: string | null,
  appointmentTime: Date,
  deletedBy: string,
  dentistEmail?: string | null
): Promise<void> {
  const isAdmin = Array.isArray(recipientEmail);

  if (isAdmin) {
    const name = patientName || 'Név nélküli';
    const time = formatDateForEmailShort(appointmentTime);
    await queueAdminNotification(
      'time_slot_freed',
      `${name} – ${time}, törölte: ${deletedBy}`,
      { patientName: name, patientTaj, appointmentTime: appointmentTime.toISOString(), deletedBy, dentistEmail }
    );
    return;
  }

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #059669;">Időpont felszabadult</h2>
      <p>Kedves fogpótlástanász,</p>
      <p>Egy időpont felszabadult, mert a beteg törölve lett a rendszerből:</p>
      <ul>
        <li><strong>Beteg neve:</strong> ${patientName || 'Név nélküli'}</li>
        <li><strong>TAJ szám:</strong> ${patientTaj || 'Nincs megadva'}</li>
        <li><strong>Időpont:</strong> ${formatDateForEmail(appointmentTime)}</li>
        ${dentistEmail ? `<li><strong>Fogpótlástanász:</strong> ${dentistEmail}</li>` : ''}
        <li><strong>Törölte:</strong> ${deletedBy}</li>
      </ul>
      <p>Az időpont újra elérhetővé vált a rendszerben és újra lefoglalható.</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    emailType: 'appointment',
    to: recipientEmail,
    subject: 'Időpont felszabadult - Maxillofaciális Rehabilitáció',
    html,
  });
}

/**
 * Páciensportál-regisztráció → admin összegyűjtő email (batch, alapértelmezett 3 óra).
 */
export async function sendPatientRegistrationNotificationToAdmins(
  _adminEmails: string[],
  patientEmail: string,
  patientName: string | null,
  patientTaj: string | null,
  registrationDate: Date
): Promise<void> {
  const name = patientName || 'Név nélküli';
  await queueAdminNotification(
    'patient_portal_registered',
    `${name} (${patientEmail}, TAJ: ${patientTaj || '–'})`,
    {
      patientEmail,
      patientName: name,
      patientTaj,
      registrationDate: registrationDate.toISOString(),
    }
  );
}

/**
 * Queue patient login notification for admin daily summary
 */
export async function sendPatientLoginNotificationToAdmins(
  adminEmails: string[],
  patientEmail: string,
  patientName: string | null,
  patientTaj: string | null,
  loginTime: Date,
  ipAddress: string | null
): Promise<void> {
  if (adminEmails.length === 0) return;

  const name = patientName || 'Név nélküli';
  await queueAdminNotification(
    'patient_login',
    `${name} (${patientEmail})`,
    { patientEmail, patientName: name, patientTaj, loginTime: loginTime.toISOString(), ipAddress }
  );
}

/**
 * Send conditional appointment request to patient
 * Patient can approve or reject the appointment
 */
export async function sendConditionalAppointmentRequestToPatient(
  patientEmail: string,
  patientName: string | null,
  patientNem: string | null,
  appointmentTime: Date,
  dentistFullName: string,
  approvalToken: string,
  baseUrl: string,
  patientId: string,
  alternativeSlots?: Array<{ id: string; startTime: Date; cim: string | null; teremszam: string | null }>,
  cim?: string | null,
  teremszam?: string | null,
  showAlternatives?: boolean,
  onSkipped?: SendEmailOptions['onSkipped'],
): Promise<void> {
  const formattedDate = formatDateForEmail(appointmentTime);
  const greeting = patientGreeting(patientName, patientNem);
  
  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
  const displayCim = cim || DEFAULT_CIM;
  const displayTeremszam = teremszam || null;
  
  let formattedAddress = displayCim.replace(/,/g, '');
  if (displayTeremszam) {
    formattedAddress = `${formattedAddress.replace(/\.$/, '')}. ${displayTeremszam}. terem`;
  } else {
    formattedAddress = formattedAddress.replace(/\.$/, '');
  }

  const approveUrl = `${baseUrl}/api/appointments/approve?token=${approvalToken}`;
  const rejectUrl = `${baseUrl}/api/appointments/reject?token=${approvalToken}`;
  
  let alternativeSlotsHtml = '';
  if (showAlternatives && alternativeSlots && alternativeSlots.length > 0) {
    const altSlotsList = alternativeSlots.map((slot, index) => {
      const altDate = formatDateForEmailShort(slot.startTime);
      const altCim = slot.cim || DEFAULT_CIM;
      const altTerem = slot.teremszam ? ` (${slot.teremszam}. terem)` : '';
      return `<li><strong>Alternatíva ${index + 1}:</strong> ${altDate} - ${altCim.replace(/,/g, '')}${altTerem}</li>`;
    }).join('');
    alternativeSlotsHtml = `
      <p style="margin-top: 20px;"><strong>Alternatív időpontok:</strong></p>
      <ul style="margin-top: 10px;">
        ${altSlotsList}
      </ul>
      <p style="color: #6b7280; font-size: 14px; margin-top: 10px;">
        Ha ez az időpont sem megfelelő, az elvetés után automatikusan a következő alternatívát fogjuk felajánlani.
      </p>
    `;
  }
  
  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Időpontválasztás jóváhagyása</h2>
      <p>${greeting}!</p>
      <p>Időpontfoglalást javasoltunk Önnek:</p>
      <ul>
        <li><strong>Időpont:</strong> ${formattedDate}</li>
        <li><strong>Cím:</strong> ${formattedAddress}</li>
        <li><strong>Kezelőorvos:</strong> ${dentistFullName}</li>
      </ul>
      ${alternativeSlotsHtml}
      <p style="margin-top: 20px; color: #6b7280; font-size: 14px;">
        <strong>Fontos:</strong> Kérjük, válaszát az időpontig küldje el.
      </p>
      <p style="margin-top: 20px;">Kérjük, válassza ki az alábbi lehetőségek közül:</p>
      <div style="margin: 30px 0; text-align: center;">
        <a href="${approveUrl}" style="display: inline-block; background-color: #10b981; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 5px; font-weight: bold;">✓ Elfogadom</a>
        <a href="${rejectUrl}" style="display: inline-block; background-color: #ef4444; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 5px; font-weight: bold;">✗ Elvetem</a>
      </div>
      <p style="color: #6b7280; font-size: 14px; margin-top: 30px;">
        Ha a gombok nem működnek, másolja be az alábbi linkeket a böngészőjébe:<br>
        Elfogadás: <a href="${approveUrl}" style="color: #3b82f6;">${approveUrl}</a><br>
        Elvetés: <a href="${rejectUrl}" style="color: #3b82f6;">${rejectUrl}</a>
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    onSkipped,
    to: patientEmail,
    subject: 'Időpontválasztás jóváhagyása - Maxillofaciális Rehabilitáció',
    html,
    patientId,
  });
}

/**
 * Lemondás + új időpont-ajánlat EGY levélben a betegnek.
 *
 * A „Lemondás és új időpont ajánlása" folyamat (POST
 * /api/appointments/[id]/cancel-and-offer) használja: a régi időpont
 * lemondásáról és az új, jóváhagyásra váró ajánlatról nem két külön levél
 * megy, hanem egy — az Elfogadom / Elvetem gombok ugyanazok, mint a
 * feltételes időpontnál (approve / reject token-linkek).
 */
export async function sendCancellationWithNewOfferToPatient(params: {
  patientEmail: string;
  patientName: string | null;
  patientNem: string | null;
  cancelledTime: Date;
  newTime: Date;
  dentistFullName: string;
  approvalToken: string;
  baseUrl: string;
  patientId: string;
  cim?: string | null;
  teremszam?: string | null;
  hasAlternatives?: boolean;
  onSkipped?: SendEmailOptions['onSkipped'];
}): Promise<void> {
  const {
    patientEmail,
    patientName,
    patientNem,
    cancelledTime,
    newTime,
    dentistFullName,
    approvalToken,
    baseUrl,
    patientId,
    cim,
    teremszam,
    hasAlternatives,
  } = params;

  const greeting = patientGreeting(patientName, patientNem);
  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
  const displayCim = cim || DEFAULT_CIM;
  let formattedAddress = displayCim.replace(/,/g, '').replace(/\.$/, '');
  if (teremszam) {
    formattedAddress = `${formattedAddress}. ${teremszam}. terem`;
  }

  const approveUrl = `${baseUrl}/api/appointments/approve?token=${approvalToken}`;
  const rejectUrl = `${baseUrl}/api/appointments/reject?token=${approvalToken}`;

  const alternativesNote = hasAlternatives
    ? `<p style="color: #6b7280; font-size: 14px; margin-top: 10px;">
        Ha ez az időpont nem megfelelő, az elvetés után automatikusan másik időpontot ajánlunk Önnek.
      </p>`
    : '';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Időpontja lemondásra került — új időpontot ajánlunk</h2>
      <p>${greeting}!</p>
      <p>Sajnáljuk, de az alábbi időpontját le kellett mondanunk:</p>
      <ul>
        <li><strong>Lemondott időpont:</strong> ${formatDateForEmail(cancelledTime)}</li>
      </ul>
      <p>Helyette új időpontot ajánlunk Önnek:</p>
      <ul>
        <li><strong>Új időpont:</strong> ${formatDateForEmail(newTime)}</li>
        <li><strong>Cím:</strong> ${formattedAddress}</li>
        <li><strong>Kezelőorvos:</strong> ${dentistFullName}</li>
      </ul>
      ${alternativesNote}
      <p style="margin-top: 20px; color: #6b7280; font-size: 14px;">
        <strong>Fontos:</strong> Kérjük, válaszát az új időpontig küldje el. Az új időpont csak az elfogadás után válik véglegessé.
      </p>
      <p style="margin-top: 20px;">Kérjük, válassza ki az alábbi lehetőségek közül:</p>
      <div style="margin: 30px 0; text-align: center;">
        <a href="${approveUrl}" style="display: inline-block; background-color: #10b981; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 5px; font-weight: bold;">✓ Elfogadom</a>
        <a href="${rejectUrl}" style="display: inline-block; background-color: #ef4444; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; margin: 5px; font-weight: bold;">✗ Elvetem</a>
      </div>
      <p style="color: #6b7280; font-size: 14px; margin-top: 30px;">
        Ha a gombok nem működnek, másolja be az alábbi linkeket a böngészőjébe:<br>
        Elfogadás: <a href="${approveUrl}" style="color: #3b82f6;">${approveUrl}</a><br>
        Elvetés: <a href="${rejectUrl}" style="color: #3b82f6;">${rejectUrl}</a>
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    onSkipped: params.onSkipped,
    to: patientEmail,
    subject: 'Időpontja lemondásra került — új időpontot ajánlunk - Maxillofaciális Rehabilitáció',
    html,
    patientId,
    emailType: 'cancellation_with_new_offer',
  });
}

/**
 * Queue conditional appointment notification for admin daily summary
 */
export async function sendConditionalAppointmentNotificationToAdmin(
  adminEmails: string[],
  patientName: string | null,
  patientTaj: string | null,
  patientEmail: string | null,
  appointmentTime: Date,
  dentistFullName: string,
  cim: string | null,
  teremszam: string | null,
  alternativeSlots: Array<{ id: string; startTime: Date; cim: string | null; teremszam: string | null }>,
  createdBy: string
): Promise<void> {
  if (adminEmails.length === 0) return;

  const name = patientName || 'Név nélküli';
  const time = formatDateForEmailShort(appointmentTime);
  await queueAdminNotification(
    'conditional_appointment',
    `${name} – ${time}, kezelőorvos: ${dentistFullName}, létrehozta: ${createdBy}`,
    { patientName: name, patientTaj, patientEmail, appointmentTime: appointmentTime.toISOString(), dentistFullName, cim, teremszam, alternativeSlots: alternativeSlots.length, createdBy }
  );
}

/**
 * Queue new appointment request notification for admin daily summary
 */
export async function sendNewAppointmentRequestToAdmin(
  adminEmails: string[],
  patientName: string | null,
  patientTaj: string | null,
  patientEmail: string | null,
  oldAppointmentTime: Date,
  appointmentId: string
): Promise<void> {
  if (adminEmails.length === 0) return;

  const name = patientName || 'Név nélküli';
  const time = formatDateForEmailShort(oldAppointmentTime);
  await queueAdminNotification(
    'new_appointment_request',
    `${name} (${patientEmail || '–'}) – eredeti időpont: ${time}`,
    { patientName: name, patientTaj, patientEmail, oldAppointmentTime: oldAppointmentTime.toISOString(), appointmentId }
  );
}

/**
 * Send new message notification to recipient
 * Called when a new message is sent (doctor to patient or patient to doctor)
 */
export async function sendNewMessageNotification(
  recipientEmail: string,
  recipientName: string | null,
  recipientNem: string | null,
  senderName: string | null,
  senderType: 'doctor' | 'patient',
  messageSubject: string | null,
  messagePreview: string,
  baseUrl: string,
  patientId?: string,
): Promise<void> {
  const fallback = senderType === 'doctor' ? 'Betegünk' : 'Doktor Úr/Hölgy';
  const greeting = patientGreeting(recipientName, recipientNem, fallback);

  const senderLabel = senderType === 'doctor' ? 'orvosától' : 'betegétől';
  const portalLink = senderType === 'doctor' 
    ? `${baseUrl}/patient-portal/messages`
    : `${baseUrl}/messages`;

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Új üzenet érkezett</h2>
      <p>${greeting}!</p>
      <p><strong>Új üzenete érkezett ${senderName ? `a ${senderName} ${senderLabel}` : senderLabel}!</strong></p>
      ${messageSubject ? `<p><strong>Tárgy:</strong> ${messageSubject}</p>` : ''}
      <p style="margin-top: 20px; color: #374151;">
        Az üzenet tartalmának megtekintéséhez kérjük, jelentkezzen be az oldalra.
      </p>
      <p style="margin-top: 20px;">
        <a href="${portalLink}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Bejelentkezés és üzenet megtekintése
        </a>
      </p>
      <p style="color: #6b7280; font-size: 14px; margin-top: 20px;">
        Ha a gomb nem működik, másolja be az alábbi linket a böngészőjébe:<br>
        <a href="${portalLink}" style="color: #3b82f6;">${portalLink}</a>
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    emailType: 'message',
    to: recipientEmail,
    subject: messageSubject 
      ? `Új üzenet: ${messageSubject} - Maxillofaciális Rehabilitáció`
      : 'Új üzenet - Maxillofaciális Rehabilitáció',
    html,
    patientId: senderType === 'doctor' ? patientId : undefined,
  });
}

/**
 * Send doctor-to-doctor message notification
 */
export async function sendDoctorMessageNotification(
  recipientEmail: string,
  recipientName: string | null,
  senderName: string | null,
  messageSubject: string | null,
  messagePreview: string,
  baseUrl: string
): Promise<void> {
  let greeting = 'Tisztelt';
  if (recipientName) {
    const nameParts = recipientName.trim().split(/\s+/);
    if (nameParts.length >= 2) {
      const vezeteknev = nameParts[0];
      const keresztnev = nameParts.slice(1).join(' ');
      greeting = `Tisztelt ${vezeteknev} ${keresztnev}`;
    } else {
      greeting = `Tisztelt ${recipientName}`;
    }
  } else {
    greeting = 'Tisztelt Kolléga';
  }

  const portalLink = `${baseUrl}/messages`;

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Új üzenet érkezett kollégától</h2>
      <p>${greeting}!</p>
      <p><strong>Új üzenete érkezett ${senderName ? `a ${senderName} kollégától` : 'egy orvoskollégától'}!</strong></p>
      ${messageSubject ? `<p><strong>Tárgy:</strong> ${messageSubject}</p>` : ''}
      <p style="margin-top: 20px; color: #374151;">
        Az üzenet tartalmának megtekintéséhez kérjük, jelentkezzen be az oldalra.
      </p>
      <p style="margin-top: 20px;">
        <a href="${portalLink}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Bejelentkezés és üzenet megtekintése
        </a>
      </p>
      <p style="color: #6b7280; font-size: 14px; margin-top: 20px;">
        Ha a gomb nem működik, másolja be az alábbi linket a böngészőjébe:<br>
        <a href="${portalLink}" style="color: #3b82f6;">${portalLink}</a>
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    emailType: 'message',
    to: recipientEmail,
    subject: messageSubject 
      ? `Új üzenet kollégától: ${messageSubject} - Maxillofaciális Rehabilitáció`
      : 'Új üzenet kollégától - Maxillofaciális Rehabilitáció',
    html,
  });
}

/**
 * Konzílium előkészítő link kiküldése egy címzettnek (regisztrált felhasználó vagy
 * szabad e-mail cím). A linket bárki megnyithatja, akinek bejelentkezése van — ezért
 * a levél is hangsúlyozza, hogy bejelentkezés szükséges. Ha a címzett még nincs
 * regisztrálva, a regisztrációs/bejelentkezési oldalon kell kezdenie.
 */
export async function sendConsiliumPrepShareEmail(
  recipientEmail: string,
  recipientName: string | null,
  senderName: string | null,
  patientName: string | null,
  prepUrl: string,
  baseUrl: string,
  note: string | null,
): Promise<boolean> {
  const escapeHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  let greeting = 'Tisztelt Kolléga';
  if (recipientName) {
    const trimmed = recipientName.trim();
    if (trimmed) greeting = `Tisztelt ${trimmed}`;
  }

  const senderLine = senderName
    ? `${escapeHtml(senderName)} kolléga konzílium-előkészítő linket osztott meg Önnel.`
    : 'Egy kolléga konzílium-előkészítő linket osztott meg Önnel.';
  const patientLine = patientName
    ? `<p style="margin: 6px 0;"><strong>Beteg:</strong> ${escapeHtml(patientName)}</p>`
    : '';
  const noteBlock = note?.trim()
    ? `<div style="margin: 16px 0; padding: 10px 12px; background:#ecfeff; border-left: 3px solid #06b6d4; color:#155e75; white-space: pre-wrap;">${escapeHtml(
        note.trim(),
      )}</div>`
    : '';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #0e7490;">Konzílium előkészítő megosztva</h2>
      <p>${escapeHtml(greeting)}!</p>
      <p>${senderLine}</p>
      ${patientLine}
      ${noteBlock}
      <p style="margin-top: 18px;">
        <a href="${prepUrl}" style="display:inline-block; background-color:#0e7490; color:white; padding:12px 24px; text-decoration:none; border-radius:6px; font-weight:bold;">
          Előkészítő megnyitása
        </a>
      </p>
      <p style="color:#374151; font-size: 14px; margin-top: 16px;">
        A megnyitáshoz bejelentkezés szükséges. Ha még nincs fiókja a rendszerben,
        a link megnyitása után regisztrálnia kell, és bejelentkezés után újra meg kell
        nyitnia ezt a linket.
      </p>
      <p style="color:#6b7280; font-size: 13px; margin-top: 16px;">
        Ha a gomb nem működik, másolja be az alábbi linket a böngészőbe:<br>
        <a href="${prepUrl}" style="color:#0e7490;">${prepUrl}</a>
      </p>
      <p style="color:#9ca3af; font-size:12px; margin-top:24px;">
        Rendszer: <a href="${baseUrl}" style="color:#9ca3af;">${baseUrl}</a>
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  return submitStaffEmail({
    emailType: 'consilium_prep',
    to: recipientEmail,
    subject: patientName
      ? `Konzílium előkészítő – ${patientName} – Maxillofaciális Rehabilitáció`
      : 'Konzílium előkészítő megosztva – Maxillofaciális Rehabilitáció',
    html,
  });
}

/**
 * Konzílium meghívó kiküldése egy jelenlévőnek RSVP linkkel.
 * Az RSVP oldalon a címzett három opció közül választhat: "Ott leszek",
 * "Kések", illetve "Máskor lenne jó" — utóbbihoz dátumot/időt kell megadnia.
 * A linket bárki megnyithatja, akinél a token van — ezért a lehető legkevesebb
 * adatot tüntetjük fel a levélben (cím, időpont, küldő neve).
 */
export async function sendConsiliumInvitationEmail(
  recipientEmail: string,
  recipientName: string | null,
  organizerName: string | null,
  sessionTitle: string,
  sessionScheduledAt: Date,
  rsvpUrl: string,
  baseUrl: string,
  noteFromOrganizer: string | null,
  agenda?: { patientCount: number; agendaUrl: string | null } | null,
  logContext?: {
    sessionId: string;
    invitationId: string;
    sentBy?: string;
  },
): Promise<boolean> {
  const escapeHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  let greeting = 'Tisztelt Kolléga';
  if (recipientName) {
    const trimmed = recipientName.trim();
    if (trimmed) greeting = `Tisztelt ${trimmed}`;
  }

  const formattedDate = formatDateForEmail(sessionScheduledAt);
  const organizerLine = organizerName
    ? `${escapeHtml(organizerName)} kolléga konzíliumra hívja Önt.`
    : 'Konzíliumra hívjuk Önt.';

  const noteBlock = noteFromOrganizer?.trim()
    ? `<div style="margin: 16px 0; padding: 10px 12px; background:#ecfeff; border-left: 3px solid #06b6d4; color:#155e75; white-space: pre-wrap;">${escapeHtml(
        noteFromOrganizer.trim(),
      )}</div>`
    : '';

  // Csak a darabszámot emlegetjük emailben — a betegnevek érzékeny adatok, ezért
  // a részletes lista csak bejelentkezés után, az auth-gated agenda oldalon érhető el.
  let agendaBlock = '';
  if (agenda) {
    const countText =
      agenda.patientCount > 0
        ? `${agenda.patientCount} beteg napirenden`
        : 'Jelenleg nincs beteg a napirenden';
    const linkLine = agenda.agendaUrl
      ? `<p style="margin: 6px 0 0 0; font-size: 13px; color:#0e7490;">
           <a href="${agenda.agendaUrl}" style="color:#0e7490; text-decoration: underline;">
             Összes beteg megtekintése (bejelentkezés szükséges)
           </a>
         </p>
         <p style="margin: 10px 0 0 0;">
           <a href="${agenda.agendaUrl}" style="display:inline-block; background-color:#0e7490; color:white; padding:10px 14px; text-decoration:none; border-radius:6px; font-weight:bold;">
             Teljes konzíliumi anyag megnyitása
           </a>
         </p>`
      : '';
    agendaBlock = `
      <div style="margin: 12px 0; padding: 10px 12px; background:#f9fafb; border: 1px solid #e5e7eb; border-radius: 6px;">
        <p style="margin: 0; font-size: 14px; color:#111827;">
          <strong>${countText}</strong>
        </p>
        <p style="margin: 4px 0 0 0; font-size: 12px; color:#6b7280;">
          A betegek névsora és részletei nem szerepelnek ebben az emailben.
        </p>
        ${linkLine}
      </div>
    `;
  }

  const teaserBlock = agenda?.agendaUrl
    ? `<div style="margin: 12px 0; padding: 10px 12px; background:#eef6ff; border: 1px solid #bfdbfe; border-radius: 6px;">
         <p style="margin: 0; font-size: 13px; color:#1e3a8a;">
           <strong>Ízelítő az előkészítő anyagból:</strong>
         </p>
         <ul style="margin: 6px 0 0 18px; padding: 0; color:#1f2937; font-size: 13px;">
           <li>betegenként képi előnézet (OP + fotók)</li>
           <li>napirendi pontok és meglévő válaszok</li>
           <li>előkészítő megjegyzések és kérdések</li>
         </ul>
       </div>`
    : '';

  const instructionsBlock = agenda?.agendaUrl
    ? `<div style="margin: 12px 0; padding: 10px 12px; background:#f8fafc; border: 1px dashed #cbd5e1; border-radius: 6px;">
         <p style="margin: 0; font-size: 13px; color:#0f172a;">
           <strong>Rövid útmutató:</strong>
         </p>
         <ol style="margin: 6px 0 0 18px; padding: 0; color:#334155; font-size: 13px;">
           <li>Kattintson a <em>Teljes konzíliumi anyag megnyitása</em> gombra.</li>
           <li>Jelentkezzen be a rendszerbe (ha még nincs bejelentkezve).</li>
           <li>Nézze át a beteganyagokat, és rögzítse az előkészítő kérdéseket/megjegyzéseket.</li>
           <li>Végül itt, a levélben jelezze vissza a részvételét az RSVP gombokkal.</li>
         </ol>
       </div>`
    : '';

  // Egy-kattintásos pre-fill linkek a leggyakoribb két válaszhoz; az RSVP-oldal
  // mindig megerősítést kér mielőtt rögzítené a választ.
  const goingUrl = `${rsvpUrl}?response=going`;
  const lateUrl = `${rsvpUrl}?response=late`;
  const rescheduleUrl = `${rsvpUrl}?response=reschedule`;

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #0e7490;">Konzílium meghívó</h2>
      <p>${escapeHtml(greeting)}!</p>
      <p>${organizerLine}</p>
      <ul style="margin: 12px 0; padding-left: 20px; color: #111827;">
        <li><strong>Téma:</strong> ${escapeHtml(sessionTitle)}</li>
        <li><strong>Időpont:</strong> ${formattedDate}</li>
      </ul>
      ${agendaBlock}
      ${teaserBlock}
      ${noteBlock}
      ${instructionsBlock}
      <p style="margin-top: 18px; color: #374151;">
        Kérjük, jelezze vissza, hogy számíthatunk-e Önre:
      </p>
      <div style="margin: 20px 0; text-align: center;">
        <a href="${goingUrl}" style="display:inline-block; background-color:#10b981; color:white; padding:12px 18px; text-decoration:none; border-radius:6px; font-weight:bold; margin: 4px;">
          ✓ Ott leszek
        </a>
        <a href="${lateUrl}" style="display:inline-block; background-color:#f59e0b; color:white; padding:12px 18px; text-decoration:none; border-radius:6px; font-weight:bold; margin: 4px;">
          ⏱ Kések
        </a>
        <a href="${rescheduleUrl}" style="display:inline-block; background-color:#6366f1; color:white; padding:12px 18px; text-decoration:none; border-radius:6px; font-weight:bold; margin: 4px;">
          📅 Máskor lenne jó
        </a>
      </div>
      <p style="color:#6b7280; font-size: 13px; margin-top: 16px;">
        Ha a gombok nem működnek, másolja be ezt a linket a böngészőbe:<br>
        <a href="${rsvpUrl}" style="color:#0e7490;">${rsvpUrl}</a>
      </p>
      <p style="color:#9ca3af; font-size:12px; margin-top:24px;">
        Rendszer: <a href="${baseUrl}" style="color:#9ca3af;">${baseUrl}</a>
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  return submitStaffEmail({
    to: recipientEmail,
    subject: `Konzílium meghívó – ${sessionTitle} – Maxillofaciális Rehabilitáció`,
    html,
    emailType: 'consilium_invitation',
    sentBy: logContext?.sentBy,
    metadata: logContext
      ? {
          sessionId: logContext.sessionId,
          invitationId: logContext.invitationId,
        }
      : undefined,
  });
}

/**
 * Send appointment reminder email to patient (24 hours before)
 */
export async function sendAppointmentReminderEmail(
  patientEmail: string,
  patientName: string | null,
  patientNem: string | null,
  appointmentTime: Date,
  dentistName: string,
  patientId: string,
  cim?: string | null,
  teremszam?: string | null,
): Promise<void> {
  const DEFAULT_CIM = '1088 Budapest, Szentkirályi utca 47';
  const displayCim = cim || DEFAULT_CIM;
  const formattedDate = formatDateForEmail(appointmentTime);
  
  const greeting = patientGreeting(patientName, patientNem);
  
  let formattedAddress = displayCim.replace(/,/g, '');
  if (teremszam) {
    formattedAddress = `${formattedAddress.replace(/\.$/, '')}. ${teremszam}. terem`;
  } else {
    formattedAddress = formattedAddress.replace(/\.$/, '');
  }

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Időpont emlékeztető</h2>
      <p>${greeting}!</p>
      <p>Emlékeztetjük, hogy <strong>holnap</strong> van időpontja:</p>
      <ul>
        <li><strong>Időpont:</strong> ${formattedDate}</li>
        <li><strong>Cím:</strong> ${formattedAddress}</li>
        <li><strong>Fogpótlástanász:</strong> ${dentistName}</li>
      </ul>
      <p style="margin-top: 20px; color: #374151;">
        Kérjük, hogy időben érkezzen az időpontra. Ha bármilyen kérdése van vagy módosítani szeretné az időpontot, kérjük, lépjen kapcsolatba velünk.
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    to: patientEmail,
    subject: 'Időpont emlékeztető - Maxillofaciális Rehabilitáció',
    html,
    patientId,
  });
}

/**
 * Send OHIP-14 questionnaire reminder to patient
 */
export async function sendOhipReminderEmail(
  patientEmail: string,
  patientName: string | null,
  patientNem: string | null,
  timepoint: string,
  windowClosesAt: Date | null,
  portalUrl: string,
  logContext: {
    patientId: string;
    episodeId: string;
    sentBy?: string;
  },
  adminEmails?: string[],
): Promise<void> {
  const label =
    ohip14TimepointOptions.find((tp) => tp.value === timepoint)?.description || timepoint;

  const greeting = patientGreeting(patientName, patientNem);

  // The next window starts at Budapest midnight, outside this questionnaire's deadline.
  const deadlineHtml = windowClosesAt
    ? `<p style="color: #b45309; font-size: 14px; margin-top: 15px;">
        <strong>Határidő:</strong> ${new Date(windowClosesAt.getTime() - 1).toLocaleDateString('hu-HU', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'Europe/Budapest' })}
      </p>`
    : '';

  const baseUrl = portalUrl.replace(/\/patient-portal.*$/, '');
  const privacyUrl = `${baseUrl}/privacy-hu`;
  const termsUrl = `${baseUrl}/terms-hu`;

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">OHIP-14 kérdőív kitöltése</h2>
      <p>${greeting}!</p>
      <p>Kérjük, töltse ki a szájegészségével kapcsolatos <strong>OHIP-14</strong> kérdőívet.</p>
      <p>Kitöltendő mérési pont: <strong>${timepoint} – ${label}</strong></p>
      ${deadlineHtml}
      <p style="margin-top: 20px;">A kitöltés néhány percet vesz igénybe, és segít orvosának az Ön kezelésének nyomon követésében.</p>
      <p style="margin-top: 20px;">
        <a href="${portalUrl}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Kérdőív kitöltése
        </a>
      </p>
      <p style="color: #6b7280; font-size: 14px; margin-top: 20px;">
        Ha a gomb nem működik, másolja be az alábbi linket a böngészőjébe:<br>
        <a href="${portalUrl}" style="color: #3b82f6;">${portalUrl}</a>
      </p>
      <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #e5e7eb;">
        <p style="color: #6b7280; font-size: 12px; line-height: 1.6; margin: 0;">
          <strong>Adatkezelési tájékoztató:</strong> Az OHIP-14 kérdőív válaszait a Semmelweis Egyetem Maxillofaciális Rehabilitáció 
          Rendszere az Ön kezelésének tudományos értékelése és a protetikai ellátás minőségének javítása céljából kezeli. 
          Az adatkezelés jogalapja az Ön önkéntes hozzájárulása (GDPR 6. cikk (1) a) és 9. cikk (2) a) pont). 
          A kérdőív kitöltése nem kötelező, és bármikor kérheti adatai törlését a páciens portálon keresztül.
        </p>
        <p style="color: #6b7280; font-size: 12px; margin-top: 8px;">
          <a href="${privacyUrl}" style="color: #3b82f6;">Adatvédelmi Irányelvek</a> &middot; 
          <a href="${termsUrl}" style="color: #3b82f6;">Felhasználási Feltételek</a>
        </p>
      </div>
    </div>
  `;

  await sendEmail({
    to: patientEmail,
    subject: `OHIP-14 kérdőív kitöltése (${timepoint}) - Maxillofaciális Rehabilitáció`,
    html,
    bcc: adminEmails && adminEmails.length > 0 ? adminEmails : undefined,
    emailType: 'ohip_reminder',
    sentBy: logContext?.sentBy ?? 'system',
    patientId: logContext?.patientId,
    metadata: logContext
      ? {
          patientId: logContext.patientId,
          episodeId: logContext.episodeId,
          timepoint,
        }
      : { timepoint },
  });
}

/**
 * Beleegyezési felszólítás / emlékeztető a páciensnek: GDPR adatkezelési és/vagy
 * kutatási hozzájárulás megadására. Adaptív szöveg — csak a még hiányzó tételt
 * említi. Regisztrációkor és a napi emlékeztető cronból is ezt küldjük.
 */
export async function sendConsentRequestEmail(
  patientEmail: string,
  patientName: string | null,
  patientNem: string | null,
  needs: { needsNoticeAck: boolean; needsResearch: boolean },
  logContext: { patientId: string; sentBy?: string; isReminder?: boolean },
): Promise<void> {
  const greeting = patientGreeting(patientName, patientNem);
  const baseUrl = getBaseUrlForEmail();
  const portalUrl = `${baseUrl}/patient-portal/profile`;
  const privacyUrl = `${baseUrl}/privacy-hu`;
  const termsUrl = `${baseUrl}/terms-hu`;

  const items: string[] = [];
  if (needs.needsNoticeAck) {
    items.push(
      'az <strong>adatkezelési tájékoztató</strong> megismerése és tudomásulvétele',
    );
  }
  if (needs.needsResearch) {
    items.push(
      'a <strong>kutatási regiszter hozzájárulás</strong> elfogadása vagy elutasítása (önkéntes)',
    );
  }
  const itemsHtml = items.map((i) => `<li style="margin-bottom: 6px;">${i}</li>`).join('');

  const intro = logContext?.isReminder
    ? 'Emlékeztetjük, hogy az alábbi nyilatkozat(ok) megtételére még nem került sor:'
    : 'A regisztrációt követően kérjük, tegye meg az alábbi nyilatkozato(ka)t:';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Nyilatkozat szükséges</h2>
      <p>${greeting}!</p>
      <p>${intro}</p>
      <ul style="font-size: 15px; color: #111827;">${itemsHtml}</ul>
      <p style="margin-top: 16px;">A nyilatkozatot a páciens portálon, az <strong>Adataim</strong> oldalon teheti meg.</p>
      <p style="margin-top: 20px;">
        <a href="${portalUrl}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Nyilatkozom a portálon
        </a>
      </p>
      <p style="color: #6b7280; font-size: 14px; margin-top: 20px;">
        Ha a gomb nem működik, másolja be az alábbi linket a böngészőjébe:<br>
        <a href="${portalUrl}" style="color: #3b82f6;">${portalUrl}</a>
      </p>
      <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #e5e7eb;">
        <p style="color: #6b7280; font-size: 12px; line-height: 1.6; margin: 0;">
          A kutatási hozzájárulás önkéntes, és bármikor visszavonható; elutasítása nem befolyásolja az Ön ellátását.
          Az adatkezelési tájékoztató megismerése az ellátás dokumentálásához és nyújtásához kapcsolódik;
          az ellátási adatkezelés jogalapja a GDPR 9. cikk (2) h) pontja és az 1997. évi CLIV. törvény.
        </p>
        <p style="color: #6b7280; font-size: 12px; margin-top: 8px;">
          <a href="${privacyUrl}" style="color: #3b82f6;">Adatvédelmi Irányelvek</a> &middot;
          <a href="${termsUrl}" style="color: #3b82f6;">Felhasználási Feltételek</a>
        </p>
      </div>
    </div>
  `;

  await sendEmail({
    to: patientEmail,
    subject: 'Nyilatkozat szükséges – Maxillofaciális Rehabilitáció',
    html,
    emailType: 'consent_request',
    sentBy: logContext?.sentBy ?? 'system',
    patientId: logContext?.patientId,
    metadata: {
      patientId: logContext?.patientId ?? null,
      needsNoticeAck: needs.needsNoticeAck,
      needsResearch: needs.needsResearch,
      isReminder: logContext?.isReminder ?? false,
    },
  });
}

/**
 * Munkatárs feladat-emlékeztető emailje a felelősnek a határidő közeledtével
 * (vagy lejárta után). A `remindEmail=true` jelölésű kézi feladatokra küldi a
 * reminder cron.
 */
export async function sendTaskReminderEmail(params: {
  onSkipped?: SendEmailOptions['onSkipped'];
  to: string;
  assigneeName: string | null;
  title: string;
  dueAt: Date;
  overdue: boolean;
  patientName?: string | null;
  taskId: string;
}): Promise<void> {
  const { to, assigneeName, title, dueAt, overdue, patientName, taskId } = params;
  const baseUrl = getBaseUrlForEmail();
  const tasksUrl = `${baseUrl}/tasks`;
  const dueLabel = formatDateForEmail(dueAt);
  const greeting = assigneeName?.trim() ? `Kedves ${assigneeName.trim()}` : 'Kedves Kolléga';
  const heading = overdue ? 'Lejárt teendő' : 'Közelgő teendő határidő';
  const intro = overdue
    ? 'Az alábbi teendő határideje lejárt:'
    : 'Az alábbi teendő határideje közeledik:';

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: ${overdue ? '#dc2626' : '#2563eb'};">${heading}</h2>
      <p>${greeting}!</p>
      <p>${intro}</p>
      <ul>
        <li><strong>Teendő:</strong> ${title}</li>
        <li><strong>Határidő:</strong> ${dueLabel}${overdue ? ' (lejárt)' : ''}</li>
        ${patientName ? `<li><strong>Beteg:</strong> ${patientName}</li>` : ''}
      </ul>
      <p style="margin-top: 20px;">
        <a href="${tasksUrl}" style="display: inline-block; background-color: #2563eb; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; font-weight: bold;">
          Feladataim megnyitása
        </a>
      </p>
      <p style="color: #6b7280; font-size: 14px; margin-top: 20px;">
        Ha a gomb nem működik, másolja be az alábbi linket a böngészőjébe:<br>
        <a href="${tasksUrl}" style="color: #3b82f6;">${tasksUrl}</a>
      </p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  await sendEmail({
    to,
    subject: `${overdue ? 'Lejárt teendő' : 'Teendő emlékeztető'} – Maxillofaciális Rehabilitáció`,
    html,
    emailType: 'task_reminder',
    onSkipped: params.onSkipped,
    sentBy: 'system',
    metadata: { taskId },
  });
}

const FEEDBACK_TYPE_LABELS_HU: Record<string, string> = {
  bug: 'Hiba',
  error: 'Hiba (error)',
  crash: 'Összeomlás',
  suggestion: 'Javaslat',
  other: 'Egyéb',
};

const FEEDBACK_STATUS_LABELS_HU: Record<string, string> = {
  open: 'Nyitott',
  in_progress: 'Folyamatban',
  resolved: 'Megoldva',
  closed: 'Lezárva',
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Admin válasz a beküldött visszajelzésre / bug jelentésre. A bejelentőnek megy
 * (a feedback.user_email címre), tartalmazza az eredeti bejelentést, az admin
 * válaszát és a ticket aktuális állapotát.
 */
export async function sendFeedbackResponseEmail(params: {
  to: string;
  feedbackId: string;
  type: string;
  title: string | null;
  originalDescription: string;
  response: string;
  status: string;
}): Promise<boolean> {
  const { to, feedbackId, type, title, originalDescription, response, status } = params;
  const typeLabel = FEEDBACK_TYPE_LABELS_HU[type] || type;
  const statusLabel = FEEDBACK_STATUS_LABELS_HU[status] || status;
  const subjectTitle = title?.trim() || `${typeLabel} visszajelzés`;

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
      <h2 style="color: #2563eb;">Válasz a visszajelzésére</h2>
      <p>Kedves Bejelentő,</p>
      <p>Köszönjük a visszajelzését. Az alábbi bejelentésére reagálunk:</p>
      <div style="background:#f3f4f6;border-left:4px solid #9ca3af;padding:12px 16px;margin:16px 0;border-radius:4px;">
        <p style="margin:0 0 4px;font-weight:bold;">${escapeHtml(subjectTitle)} <span style="font-weight:normal;color:#6b7280;">(${escapeHtml(typeLabel)})</span></p>
        <p style="margin:0;color:#4b5563;white-space:pre-wrap;">${escapeHtml(originalDescription)}</p>
      </div>
      <h3 style="color:#111827;margin-bottom:4px;">Válaszunk</h3>
      <p style="white-space:pre-wrap;">${escapeHtml(response)}</p>
      <p style="margin-top:16px;color:#6b7280;font-size:14px;">A bejelentés jelenlegi állapota: <strong>${escapeHtml(statusLabel)}</strong></p>
      <p style="margin-top:24px;">Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  return submitStaffEmail({
    to,
    subject: `Válasz a visszajelzésére – ${subjectTitle}`,
    html,
    emailType: 'feedback_response',
    sentBy: 'system',
    metadata: { feedbackId, status },
  });
}

/** Egy beteg tétele az összesített hiányzó-betegadat e-mailben. */
export interface MissingDataDigestEntry {
  patientId: string;
  patientName: string | null;
  /** `severity: 'warning'` = ajánlott (nem kötelező) tétel — külön, enyhébb blokkban jelenik meg. */
  missingItems: { label: string; group: 'clinical' | 'research'; severity?: 'error' | 'warning' }[];
  /** Igaz, ha erről a betegről már ment korábban emlékeztető ennek a címzettnek. */
  isFollowUp: boolean;
}

/**
 * A címzett szerepe az összesítőben — ez határozza meg a levél hangvételét:
 *  - `kezeloorvos`: a beteg kijelölt (vagy fallback) felelőse,
 *  - `beutalo`: a beutaló orvos, csak a beutaláshoz kötődő mezőkről,
 *  - `escalation`: admin, akihez a tartósan pótolatlan betegek felkerültek.
 */
export type MissingDataDigestKind = 'kezeloorvos' | 'beutalo' | 'escalation';

/**
 * Összesített (digest) e-mail a hiányzó betegadatokról — címzettenként EGY levél,
 * amely az összes érintett beteget felsorolja. Szándékosan nem betegenként
 * küldünk külön levelet: az orvosok korábban e-mail-dömpinget kaptak, ami
 * elnyomta a tényleges információt.
 */
export async function sendMissingDataDigestEmail(params: {
  onSkipped?: SendEmailOptions['onSkipped'];
  to: string;
  recipientName: string | null;
  kind: MissingDataDigestKind;
  entries: MissingDataDigestEntry[];
}): Promise<void> {
  const { to, recipientName, kind, entries } = params;
  if (entries.length === 0) return;

  const escapeHtml = (s: string) =>
    s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const baseUrl = getBaseUrlForEmail();
  const greeting = recipientName?.trim()
    ? `Kedves ${escapeHtml(recipientName.trim())}`
    : 'Kedves Kolléga';
  const patientLabel = (name: string | null) =>
    name?.trim() ? escapeHtml(name.trim()) : 'Név nélküli beteg';

  const patientCount = entries.length;
  const itemCount = entries.reduce((sum, e) => sum + e.missingItems.length, 0);
  const followUpCount = entries.filter((e) => e.isFollowUp).length;

  const headingColor =
    kind === 'escalation' ? '#b91c1c' : kind === 'beutalo' ? '#0f766e' : '#2563eb';
  const heading =
    kind === 'escalation'
      ? 'Eszkaláció – tartósan hiányzó betegadatok'
      : kind === 'beutalo'
        ? 'Pótlandó beutalási adatok'
        : 'Hiányzó betegadatok – heti összesítő';

  const intro =
    kind === 'escalation'
      ? `Az alábbi betegeknél az érintett orvosok többszöri emlékeztető ellenére sem pótolták a hiányzó adatokat. Kérjük, adminisztrátorként intézkedjen (pótlás, a felelős megkeresése, vagy a mező N/A-ként jelölése):`
      : kind === 'beutalo'
        ? `Az Ön által beutalt betegeknél az alábbi, a beutaláshoz kapcsolódó adatok hiányoznak (beutaló indoklás, műtéti adatok, szövettan, BNO/TNM kód). Ezeket Ön ismeri a legpontosabban:`
        : `Az alábbi betegeknél hiányoznak olyan adatok, amelyek pótlása az Ön közreműködését igényli:`;

  const summaryLine = `
    <p style="margin: 0 0 16px 0; padding: 10px 14px; background: #f3f4f6; border-radius: 6px; color: #374151; font-size: 14px;">
      <strong>${patientCount}</strong> érintett beteg &middot;
      <strong>${itemCount}</strong> hiányzó adat${
        followUpCount > 0
          ? ` &middot; ebből <strong>${followUpCount}</strong> beteg már korábban is szerepelt`
          : ''
      }
    </p>`;

  const renderGroup = (
    title: string,
    items: { label: string }[]
  ) =>
    items.length
      ? `<p style="margin: 6px 0 2px 0; font-size: 13px; color: #4b5563;"><strong>${title}:</strong></p>
         <ul style="margin: 0 0 4px 0; padding-left: 20px;">${items
           .map((i) => `<li style="font-size: 14px;">${escapeHtml(i.label)}</li>`)
           .join('')}</ul>`
      : '';

  const cards = entries
    .map((e) => {
      const patientUrl = `${baseUrl}/patients/${e.patientId}/view`;
      const badge = e.isFollowUp
        ? `<span style="margin-left: 8px; padding: 2px 8px; background: #fee2e2; color: #b91c1c; border-radius: 10px; font-size: 12px;">ismételt</span>`
        : '';
      return `
        <div style="border: 1px solid #e5e7eb; border-left: 4px solid ${headingColor}; border-radius: 6px; padding: 12px 16px; margin-bottom: 12px;">
          <p style="margin: 0 0 6px 0; font-size: 16px;"><strong>${patientLabel(e.patientName)}</strong>${badge}</p>
          ${renderGroup('Klinikai minimum', e.missingItems.filter((i) => i.group === 'clinical' && i.severity !== 'warning'))}
          ${renderGroup('Kutatási adatok', e.missingItems.filter((i) => i.group === 'research' && i.severity !== 'warning'))}
          ${renderGroup('Ajánlott, nem kötelező (csak egyszer jelezzük)', e.missingItems.filter((i) => i.severity === 'warning'))}
          <p style="margin: 10px 0 0 0;">
            <a href="${patientUrl}" style="color: #2563eb; font-weight: bold; text-decoration: none;">Karton megnyitása &rarr;</a>
          </p>
        </div>`;
    })
    .join('');

  const hasRecommended = entries.some((e) => e.missingItems.some((i) => i.severity === 'warning'));
  const footer =
    kind === 'escalation'
      ? 'Amennyiben az adatok pótlásra kerülnek (vagy N/A-ként jelölik), az értesítő automatikusan megszűnik.'
      : 'Amennyiben az adatok pótlásra kerülnek, az értesítő automatikusan megszűnik. Ellenkező esetben egy hét múlva küldünk újabb összesítőt — betegenként legfeljebb hetente egyszer.' +
        (hasRecommended
          ? ' Az ajánlott, nem kötelező adatokról (pl. email) csak ez az egyszeri jelzés megy ki, további emlékeztetőt nem küldünk.'
          : '');

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto;">
      <h2 style="color: ${headingColor};">${heading}</h2>
      <p>${greeting}!</p>
      <p>${intro}</p>
      ${summaryLine}
      ${cards}
      <p style="color: #6b7280; font-size: 13px;">${footer}</p>
      <p>Üdvözlettel,<br>Maxillofaciális Rehabilitáció Rendszer</p>
    </div>
  `;

  const subjectPrefix =
    kind === 'escalation'
      ? 'Eszkaláció: hiányzó betegadatok'
      : kind === 'beutalo'
        ? 'Pótlandó beutalási adatok'
        : 'Hiányzó betegadatok';
  // Egy betegnél a név informatívabb, mint a darabszám.
  const subjectScope =
    patientCount === 1
      ? (entries[0].patientName?.trim() || 'Név nélküli beteg')
      : `${patientCount} beteg`;

  await sendEmail({
    onSkipped: params.onSkipped,
    to,
    subject: `${subjectPrefix} – ${subjectScope} – Maxillofaciális Rehabilitáció`,
    html,
    emailType:
      kind === 'escalation'
        ? 'missing_data_escalation'
        : kind === 'beutalo'
          ? 'missing_data_referrer_digest'
          : 'missing_data_reminder',
    sentBy: 'system',
    metadata: {
      kind,
      patientCount,
      itemCount,
      patientIds: entries.map((e) => e.patientId).join(','),
    },
  });
}
