import { portalRecipientsSql } from '@/lib/messaging/patient-message-scope';
import { chatNotificationOutboxEnabled, chatSendTiming } from '@/lib/messaging/chat-notifications';
import { historyPage } from '@/lib/messaging/history-page';
import { NextRequest, NextResponse } from 'next/server';
import { verifyAuth } from '@/lib/auth-server';
import { verifyPatientPortalSession, getPatientPortalSessionInfo } from '@/lib/patient-portal-server';
import { sendMessage, getPatientMessages } from '@/lib/communication';
import { sendNewMessageNotification } from '@/lib/email';
import { getPatientForNotification, getDoctorForNotification } from '@/lib/communication';
import { logActivityWithAuth, logActivity } from '@/lib/activity';
import { getDbPool } from '@/lib/db';
import { emitNewMessage } from '@/lib/socket-server';
import { validateUUID, validateMessageText, validateSubject, validateLimit, validateOffset } from '@/lib/validation';
import { sendPushNotification } from '@/lib/push-notifications';
import { logger } from '@/lib/logger';
import { apiHandler } from '@/lib/api/route-handler';
import { detectDocumentRequest } from '@/lib/document-request-detector';
import { hasEverTreatedPatient } from '@/lib/patient-doctor-access';
import { parseReplyToMessageId, ReplyTargetNotFoundError, type PatientReplySender } from '@/lib/message-reply';
import { checkRateLimitAsync, buildRateLimitedResponse } from '@/lib/api/rate-limit';
import { resolveContextLinkViewer } from '@/lib/messaging/context-link-viewer';
import { humanizeMessagePreview } from '@/lib/messaging/message-preview-text';

export const dynamic = 'force-dynamic';

export const POST = apiHandler(async (req) => {
  const body = await req.json();
  const { patientId, subject, message, recipientDoctorId, replyToMessageId, clientMessageId } = body;

  let finalPatientId: string;
  let finalMessage: string;
  let finalSubject: string | null;
  let finalRecipientDoctorId: string | null;
  let normalizedReplyToMessageId: string | null;

  try {
    finalPatientId = validateUUID(patientId, 'Beteg ID');
    finalMessage = validateMessageText(message);
    finalSubject = validateSubject(subject);
    finalRecipientDoctorId = recipientDoctorId ? validateUUID(recipientDoctorId, 'Címzett orvos ID') : null;
    normalizedReplyToMessageId = parseReplyToMessageId(replyToMessageId);
  } catch (validationError: any) {
    return NextResponse.json(
      { error: validationError.message || 'Érvénytelen adatok' },
      { status: 400 }
    );
  }

  const auth = req.headers.get('X-Chat-Portal') === '1' ? null : await verifyAuth(req);
  const patientSessionId = req.headers.get('X-Chat-Portal') === '0' ? null : await verifyPatientPortalSession(req);

  let senderType: 'doctor' | 'patient';
  let senderId: string;
  let senderEmail: string;
  let senderName: string | null = null;
  let recipientDoctorIdFinal: string | null = null;
  let replySender: PatientReplySender | undefined;

  if (patientSessionId && patientSessionId === finalPatientId) {
    const docReq = detectDocumentRequest(finalMessage);
    if (docReq.isDocumentRequest) {
      return NextResponse.json(
        { error: 'A dokumentum bekérése csak az orvosi rendszerből indítható' },
        { status: 403 }
      );
    }

    senderType = 'patient';
    senderId = patientSessionId;
    
    const pool = getDbPool();
    const patientResult = await pool.query(
      `SELECT email, nev, kezeleoorvos_user_id, kezeleoorvos FROM patients WHERE id = $1`,
      [finalPatientId]
    );

    if (patientResult.rows.length === 0) {
      return NextResponse.json(
        { error: 'Beteg nem található' },
        { status: 404 }
      );
    }

    senderEmail = patientResult.rows[0].email || '';
    senderName = patientResult.rows[0].nev;
    
    if (!senderEmail || senderEmail.trim() === '') {
      return NextResponse.json(
        { error: 'A betegnek nincs email címe, ezért nem küldhet üzenetet' },
        { status: 400 }
      );
    }

    const patientData = patientResult.rows[0];
    const eligible = finalRecipientDoctorId
      ? await pool.query(portalRecipientsSql + ' AND viewer.id = $2', [finalPatientId, finalRecipientDoctorId])
      : await pool.query(
          portalRecipientsSql + `
            AND (viewer.id = $2 OR viewer.email = $3 OR viewer.doktor_neve = $3 OR viewer.role = 'admin')
            ORDER BY CASE WHEN viewer.id = $2 THEN 0
                          WHEN viewer.email = $3 OR viewer.doktor_neve = $3 THEN 1 ELSE 2 END,
                     viewer.id LIMIT 1`,
          [finalPatientId, patientData.kezeleoorvos_user_id, patientData.kezeleoorvos || null],
        );
    if (!eligible.rows.length) {
      return NextResponse.json({ error: 'A címzett nem elérhető ebben a beszélgetésben.' }, { status: 404 });
    }
    recipientDoctorIdFinal = eligible.rows[0].id;

    if (normalizedReplyToMessageId) {
      replySender = {
        kind: 'patient',
        patientId: finalPatientId,
        laneDoctorId: recipientDoctorIdFinal,
      };
    }
  } else if (auth) {
    senderType = 'doctor';
    senderId = auth.userId;
    senderEmail = auth.email;
    
    const pool = getDbPool();
    const patientResult = await pool.query(
      `SELECT id FROM patients WHERE id = $1`,
      [finalPatientId]
    );

    if (patientResult.rows.length === 0) {
      return NextResponse.json(
        { error: 'Beteg nem található' },
        { status: 404 }
      );
    }

    // Jogosultság: admin → szabad. Egyébként a felhasználónak valamikor
    // kezelnie kellett a beteget (jelenlegi vagy korábbi kezelőorvos /
    // epizód provider / volt időpontja). Lásd lib/patient-doctor-access.ts.
    const isAdmin = auth.role === 'admin';
    let isTreating = false;
    if (!isAdmin) {
      isTreating = await hasEverTreatedPatient(auth.userId, finalPatientId);
      if (!isTreating) {
        return NextResponse.json(
          { error: 'Nincs jogosultsága üzenetet küldeni ennek a betegnek' },
          { status: 403 }
        );
      }
    }

    const userResult = await pool.query(
      `SELECT doktor_neve FROM users WHERE id = $1`,
      [auth.userId]
    );
    senderName = userResult.rows.length > 0 ? userResult.rows[0].doktor_neve : auth.email;

    if (normalizedReplyToMessageId) {
      replySender = {
        kind: 'doctor',
        doctorId: auth.userId,
        isAdmin,
        isTreating,
      };
    }
  } else {
    return NextResponse.json(
      { error: 'Nincs jogosultsága üzenetet küldeni' },
      { status: 401 }
    );
  }

  // Slice 0.8: rate limit a tényleges sender alapján (senderId már ismert
  // ezen a ponton, függetlenül a patient portal / authed doctor ágtól).
  const rl = await checkRateLimitAsync({
    key: `msg-patient:${senderId}`,
    limit: 30,
    windowMs: 60_000,
  });
  if (!rl.allowed) {
    const { body: rlBody, retryAfterSeconds } = buildRateLimitedResponse(rl);
    return NextResponse.json(rlBody, {
      status: 429,
      headers: { 'Retry-After': String(retryAfterSeconds) },
    });
  }

  const queueNotifications = chatNotificationOutboxEnabled();
  const timing = chatSendTiming();
  const newMessage = await sendMessage({
    queueNotifications,
    patientId: finalPatientId,
    senderType,
    senderId,
    senderEmail,
    subject: finalSubject,
    message: finalMessage,
    recipientDoctorId: recipientDoctorIdFinal,
    replyToMessageId: normalizedReplyToMessageId,
    replySender,
    clientMessageId: typeof clientMessageId === 'string' ? clientMessageId : null,
  });
  timing.saved();
  if (newMessage.replayed) return NextResponse.json({ success: true, message: newMessage });

  if (auth) {
    await logActivityWithAuth(
      req,
      auth,
      'message_sent',
      `Üzenet küldve betegnek: ${patientId}`
    );
  } else {
    const sessionInfo = await getPatientPortalSessionInfo(req);
    if (sessionInfo?.impersonatedBy) {
      const pool = getDbPool();
      const impersonatorResult = await pool.query(
        `SELECT email FROM users WHERE id = $1`,
        [sessionInfo.impersonatedBy]
      );
      if (impersonatorResult.rows.length > 0) {
        await logActivity(
          req,
          impersonatorResult.rows[0].email,
          'message_sent_impersonated',
          `Üzenet küldve beteg nevében (impersonate): ${patientId}`
        );
      }
    }
  }

  timing.beforeEmit();
  try {
    await emitNewMessage(finalPatientId, newMessage);
  } catch (socketError) {
    logger.error('Hiba a Socket.io event küldésekor:', socketError);
  }

  timing.emitted();
  if (queueNotifications) {
    return NextResponse.json({ success: true, message: newMessage }, { headers: timing.headers() });
  }

  try {
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 
      (req.headers.get('origin') || 'http://localhost:3000');
    // Értesítésekben a markerek helyett olvasható címke (📷 Kép / 📎 Dokumentum).
    const previewText = humanizeMessagePreview(finalMessage);

    if (senderType === 'doctor') {
      const patient = await getPatientForNotification(finalPatientId);
      if (patient && patient.email) {
        await sendNewMessageNotification(
          patient.email,
          patient.nev,
          patient.nem,
          senderName,
          'doctor',
          finalSubject,
          previewText,
          baseUrl,
          finalPatientId,
        );
        
        try {
          const pool = getDbPool();
          const patientUserResult = await pool.query(
            'SELECT id FROM users WHERE email = $1 AND active = true',
            [patient.email]
          );
          
          if (patientUserResult.rows.length > 0) {
            const patientUserId = patientUserResult.rows[0].id;
            await sendPushNotification(patientUserId, {
              title: "Új üzenet",
              body: `${senderName || 'Orvos'}: ${finalSubject || previewText.substring(0, 50)}${previewText.length > 50 ? '...' : ''}`,
              icon: "/icon-192x192.png",
              tag: `message-${newMessage.id}`,
              data: {
                url: `/patient-portal/messages`,
                type: "message",
                id: newMessage.id,
              },
            }, { patientId: finalPatientId });
          }
        } catch (pushError) {
          logger.error('Failed to send push notification to patient:', pushError);
        }
      }
    } else {
      const pool = getDbPool();
      let doctor: { email: string; name: string } | null = null;

      if (recipientDoctorIdFinal) {
        const doctorResult = await pool.query(
          `SELECT email, doktor_neve FROM users WHERE id = $1 AND active = true`,
          [recipientDoctorIdFinal]
        );
        if (doctorResult.rows.length > 0) {
          doctor = {
            email: doctorResult.rows[0].email,
            name: doctorResult.rows[0].doktor_neve || doctorResult.rows[0].email,
          };
        }
      } else {
        doctor = await getDoctorForNotification(finalPatientId);
      }

      if (doctor) {
        const patient = await getPatientForNotification(finalPatientId);
        await sendNewMessageNotification(
          doctor.email,
          doctor.name,
          null,
          patient?.nev || senderName,
          'patient',
          finalSubject,
          previewText,
          baseUrl
        );
        
        try {
          if (recipientDoctorIdFinal) {
            await sendPushNotification(recipientDoctorIdFinal, {
              title: "Új üzenet",
              body: `${patient?.nev || senderName || 'Beteg'}: ${finalSubject || previewText.substring(0, 50)}${previewText.length > 50 ? '...' : ''}`,
              icon: "/icon-192x192.png",
              tag: `message-${newMessage.id}`,
              data: {
                url: `/messages?tab=doctor-patient&patientId=${finalPatientId}`,
                type: "message",
                id: newMessage.id,
              },
            });
          }
        } catch (pushError) {
          logger.error('Failed to send push notification to doctor:', pushError);
        }
      } else {
        const adminResult = await pool.query(
          `SELECT email, doktor_neve FROM users WHERE role = 'admin' AND active = true`
        );
        
        if (adminResult.rows.length > 0) {
          const patient = await getPatientForNotification(finalPatientId);
          const admin = adminResult.rows[0];
          await sendNewMessageNotification(
            admin.email,
            admin.doktor_neve || admin.email,
            null,
            patient?.nev || senderName,
            'patient',
            finalSubject,
            previewText,
            baseUrl
          );
        } else {
          console.warn(`[Messages] Beteg üzenet - kezelőorvos és admin sem található beteghez: ${finalPatientId}`);
        }
      }
    }
  } catch (emailError) {
    logger.error('Hiba az email értesítés küldésekor:', emailError);
  }

  return NextResponse.json({
    success: true,
    message: newMessage,
  }, { headers: timing.headers() });
});

export const GET = apiHandler(async (req) => {
  const page = historyPage(req);
  const searchParams = req.nextUrl.searchParams;
  const patientId = searchParams.get('patientId');
  const unreadOnly = searchParams.get('unreadOnly') === 'true';
  
  let validatedPatientId: string;
  let validatedLimit: number | undefined;
  let validatedOffset: number | undefined;
  
  try {
    validatedPatientId = validateUUID(patientId, 'Beteg ID');
    const limitParam = searchParams.get('limit');
    const offsetParam = searchParams.get('offset');
    validatedLimit = validateLimit(limitParam ? parseInt(limitParam, 10) : undefined);
    validatedOffset = validateOffset(offsetParam ? parseInt(offsetParam, 10) : undefined);
  } catch (validationError: any) {
    return NextResponse.json(
      { error: validationError.message || 'Érvénytelen paraméterek' },
      { status: 400 }
    );
  }

  const auth = req.headers.get('X-Chat-Portal') === '1' ? null : await verifyAuth(req);
  const patientSessionId = req.headers.get('X-Chat-Portal') === '0' ? null : await verifyPatientPortalSession(req);

  if (!auth && !patientSessionId) {
    return NextResponse.json(
      { error: 'Nincs jogosultsága az üzenetek megtekintéséhez' },
      { status: 401 }
    );
  }

  if (!auth && patientSessionId && patientSessionId !== validatedPatientId) {
    return NextResponse.json(
      { error: 'Csak saját üzeneteit tekintheti meg' },
      { status: 403 }
    );
  }

  if (auth) {
    const pool = getDbPool();
    const patientResult = await pool.query(
      `SELECT id FROM patients WHERE id = $1`,
      [validatedPatientId]
    );

    if (patientResult.rows.length === 0) {
      return NextResponse.json(
        { error: 'Beteg nem található' },
        { status: 404 }
      );
    }

    // Jogosultság: admin → szabad. Egyébként ha a felhasználó valaha
    // kezelte a beteget, láthatja az üzeneteket. Lásd
    // lib/patient-doctor-access.ts.
    if (auth.role !== 'admin') {
      const allowed = await hasEverTreatedPatient(auth.userId, validatedPatientId);
      if (!allowed) {
        return NextResponse.json(
          { error: 'Nincs jogosultsága az üzenetek megtekintéséhez' },
          { status: 403 }
        );
      }
    }
  }

  const isAdmin = auth?.role === 'admin';

  let filterDoctorId: string | undefined;
  if (auth) {
    filterDoctorId = auth.userId;
  } else if (patientSessionId) {
    const doctorIdParam = searchParams.get('doctorId');
    if (doctorIdParam) {
      try {
        filterDoctorId = validateUUID(doctorIdParam, 'Orvos ID');
      } catch {
        return NextResponse.json(
          { error: 'Érvénytelen orvos ID' },
          { status: 400 }
        );
      }
    }
  }

  const contextLinkViewer = await resolveContextLinkViewer(req);

  const messages = await getPatientMessages(validatedPatientId, {
    unreadOnly,
    page,
    limit: validatedLimit,
    offset: validatedOffset,
    doctorId: filterDoctorId,
    isAdmin: isAdmin,
    isPatientPortal: !!patientSessionId && !auth,
    contextLinkViewer: contextLinkViewer ?? undefined,
  });

  return NextResponse.json({
    success: true,
    messages,
    hasMore: page?.hasMore,
  }, { headers: { 'Cache-Control': 'private, no-store', Vary: 'X-Chat-Page, X-Chat-Portal, Cookie' } });
});
