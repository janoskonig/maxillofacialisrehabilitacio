import { chatNotificationOutboxEnabled, chatSendTiming } from '@/lib/messaging/chat-notifications';
import { historyPage } from '@/lib/messaging/history-page';
import { NextRequest, NextResponse } from 'next/server';
import { authedHandler } from '@/lib/api/route-handler';
import { sendDoctorMessage, getDoctorMessages, getDoctorConversations, getGroupMessages, getGroupParticipants } from '@/lib/doctor-communication';
import { sendDoctorMessageNotification } from '@/lib/email';
import { logActivityWithAuth } from '@/lib/activity';
import { getDbPool } from '@/lib/db';
import { sendPushNotification } from '@/lib/push-notifications';
import { logger } from '@/lib/logger';
import { emitNewDoctorMessage } from '@/lib/socket-server';
import { checkRateLimitAsync, buildRateLimitedResponse } from '@/lib/api/rate-limit';
import { humanizeMessagePreview } from '@/lib/messaging/message-preview-text';

export const dynamic = 'force-dynamic';

export const POST = authedHandler(async (req, { auth }) => {
  const body = await req.json();
  const { recipientId, groupId, subject, message, replyToMessageId, clientMessageId, confirmedPatientIds } = body;
  const normalizedConfirmedPatientIds = Array.isArray(confirmedPatientIds)
    ? confirmedPatientIds.filter((id: unknown): id is string => typeof id === 'string')
    : [];

  if (!message || message.trim().length === 0) {
    return NextResponse.json(
      { error: 'Üzenet tartalma kötelező' },
      { status: 400 }
    );
  }

  if (!recipientId && !groupId) {
    return NextResponse.json(
      { error: 'Címzett orvos ID vagy csoport ID megadása kötelező' },
      { status: 400 }
    );
  }

  // Slice 0.8: rate limit (30 POST/perc/user, csatorna-független).
  const rl = await checkRateLimitAsync({
    key: `msg-doctor:${auth.userId}`,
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

  const pool = getDbPool();
  const senderResult = await pool.query(
    `SELECT doktor_neve FROM users WHERE id = $1`,
    [auth.userId]
  );
  const senderName = senderResult.rows.length > 0 ? senderResult.rows[0].doktor_neve : null;
  // Értesítésekben a markerek helyett olvasható címke (📷 Kép / 📎 Dokumentum).
  const previewText = humanizeMessagePreview(message);
  const queueNotifications = chatNotificationOutboxEnabled();

  if (groupId) {
    const participantResult = await pool.query(
      `SELECT user_id FROM doctor_message_group_participants WHERE group_id = $1 AND user_id = $2`,
      [groupId, auth.userId]
    );

    if (participantResult.rows.length === 0) {
      return NextResponse.json(
        { error: 'Nincs jogosultsága üzenetet küldeni ehhez a csoporthoz' },
        { status: 403 }
      );
    }

    const timing = chatSendTiming();
    const newMessage = await sendDoctorMessage({
      queueNotifications,
      recipientId: undefined,
      senderId: auth.userId,
      senderEmail: auth.email,
      senderName,
      subject: subject || null,
      message: message.trim(),
      groupId,
      replyToMessageId: replyToMessageId ?? null,
      clientMessageId: clientMessageId ?? null,
      confirmedPatientIds: normalizedConfirmedPatientIds,
    });
    timing.saved();
    if (newMessage.replayed) return NextResponse.json({ success: true, message: newMessage });

    const participants = await getGroupParticipants(groupId);

    await logActivityWithAuth(
      req,
      auth,
      'doctor_group_message_sent',
      `Üzenet küldve csoportos beszélgetésbe`
    );

    // Slice 0.7: realtime kézbesítés a csoport szobának.
    timing.beforeEmit();
    try {
      emitNewDoctorMessage({
        recipientUserIds: participants.map((participant) => participant.userId),
        groupId,
        message: newMessage,
      });
    } catch (socketError) {
      logger.error('Hiba a Socket.io új csoport üzenet emit során:', socketError);
    }

    timing.emitted();
    if (queueNotifications) {
      return NextResponse.json({ success: true, message: newMessage }, { headers: timing.headers() });
    }

    try {
      const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 
        (req.headers.get('origin') || 'http://localhost:3000');

      for (const participant of participants) {
        if (participant.userId !== auth.userId) {
          try {
            await sendDoctorMessageNotification(
              participant.userEmail,
              participant.userName,
              senderName || auth.email,
              subject || null,
              previewText,
              baseUrl
            );
            
            try {
              await sendPushNotification(participant.userId, {
                title: "Új üzenet (csoport)",
                body: `${senderName || auth.email}: ${subject || previewText.substring(0, 50)}${previewText.length > 50 ? '...' : ''}`,
                icon: "/icon-192x192.png",
                tag: `doctor-message-group-${groupId}-${newMessage.id}`,
                data: {
                  url: `/messages?tab=doctor-doctor&groupId=${groupId}`,
                  type: "message",
                  id: newMessage.id,
                },
              });
            } catch (pushError) {
              logger.error(`Failed to send push notification to participant ${participant.userId}:`, pushError);
            }
          } catch (emailError) {
            logger.error(`Hiba az email értesítés küldésekor ${participant.userEmail}-nak:`, emailError);
          }
        }
      }
    } catch (emailError) {
      logger.error('Hiba az email értesítések küldésekor:', emailError);
    }

    return NextResponse.json({
      success: true,
      message: newMessage,
    }, { headers: timing.headers() });
  }

  if (!recipientId) {
    return NextResponse.json(
      { error: 'Címzett orvos ID megadása kötelező egy-egy beszélgetéshez' },
      { status: 400 }
    );
  }

  const recipientResult = await pool.query(
    `SELECT id, email, doktor_neve, active FROM users WHERE id = $1`,
    [recipientId]
  );

  if (recipientResult.rows.length === 0) {
    return NextResponse.json(
      { error: 'Címzett orvos nem található' },
      { status: 404 }
    );
  }

  if (!recipientResult.rows[0].active) {
    return NextResponse.json(
      { error: 'Címzett orvos nem aktív' },
      { status: 403 }
    );
  }

  if (auth.userId === recipientId) {
    return NextResponse.json(
      { error: 'Nem küldhet üzenetet saját magának' },
      { status: 400 }
    );
  }

  const timing = chatSendTiming();
  const newMessage = await sendDoctorMessage({
    queueNotifications,
    recipientId,
    senderId: auth.userId,
    senderEmail: auth.email,
    senderName,
    subject: subject || null,
    message: message.trim(),
    replyToMessageId: replyToMessageId ?? null,
    clientMessageId: clientMessageId ?? null,
    confirmedPatientIds: normalizedConfirmedPatientIds,
  });
  timing.saved();
  if (newMessage.replayed) return NextResponse.json({ success: true, message: newMessage });

  await logActivityWithAuth(
    req,
    auth,
    'doctor_message_sent',
    `Üzenet küldve orvosnak: ${recipientResult.rows[0].doktor_neve || recipientResult.rows[0].email}`
  );

  // Slice 0.7: realtime kézbesítés a címzett `user:{id}` szobájába.
  timing.beforeEmit();
  try {
    emitNewDoctorMessage({
      recipientUserIds: [recipientId],
      groupId: null,
      message: newMessage,
    });
  } catch (socketError) {
    logger.error('Hiba a Socket.io új 1:1 üzenet emit során:', socketError);
  }

  timing.emitted();
  if (queueNotifications) {
    return NextResponse.json({ success: true, message: newMessage }, { headers: timing.headers() });
  }

  try {
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL || 
      (req.headers.get('origin') || 'http://localhost:3000');

    const recipient = recipientResult.rows[0];
    await sendDoctorMessageNotification(
      recipient.email,
      recipient.doktor_neve || recipient.email,
      senderName || auth.email,
      subject || null,
      previewText,
      baseUrl
    );
    
    try {
      await sendPushNotification(recipientId, {
        title: "Új üzenet",
        body: `${senderName || auth.email}: ${subject || previewText.substring(0, 50)}${previewText.length > 50 ? '...' : ''}`,
        icon: "/icon-192x192.png",
        tag: `doctor-message-${newMessage.id}`,
        data: {
          url: `/messages?tab=doctor-doctor&doctorId=${auth.userId}`,
          type: "message",
          id: newMessage.id,
        },
      });
    } catch (pushError) {
      logger.error('Failed to send push notification to recipient:', pushError);
    }
  } catch (emailError) {
    logger.error('Hiba az email értesítés küldésekor:', emailError);
  }

  return NextResponse.json({
    success: true,
    message: newMessage,
  }, { headers: timing.headers() });
});

export const GET = authedHandler(async (req, { auth }) => {
  const page = historyPage(req);
  const searchParams = req.nextUrl.searchParams;
  const recipientId = searchParams.get('recipientId');
  const groupId = searchParams.get('groupId');
  const sentOnly = searchParams.get('sentOnly') === 'true';
  const receivedOnly = searchParams.get('receivedOnly') === 'true';
  const unreadOnly = searchParams.get('unreadOnly') === 'true';
  const conversations = searchParams.get('conversations') === 'true';
  const limit = searchParams.get('limit') ? parseInt(searchParams.get('limit')!, 10) : undefined;
  const offset = searchParams.get('offset') ? parseInt(searchParams.get('offset')!, 10) : undefined;

  if (conversations) {
    const conversationsList = await getDoctorConversations(auth.userId);
    return NextResponse.json({
      success: true,
      conversations: conversationsList,
    });
  }

  if (groupId) {
    const messages = await getGroupMessages(groupId, auth.userId, {
      limit,
      offset,
      viewerRole: auth.role, page,
    });

    return NextResponse.json({
      success: true,
      messages,
      hasMore: page?.hasMore,
    }, { headers: { 'Cache-Control': 'private, no-store', Vary: 'X-Chat-Page, X-Chat-Portal, Cookie' } });
  }

  const messages = await getDoctorMessages(auth.userId, {
    recipientId: recipientId || undefined,
    sentOnly,
    receivedOnly,
    unreadOnly,
    limit,
    offset,
    viewerRole: auth.role, page,
  });

  return NextResponse.json({
    success: true,
    messages,
    hasMore: page?.hasMore,
  }, { headers: { 'Cache-Control': 'private, no-store', Vary: 'X-Chat-Page, X-Chat-Portal, Cookie' } });
});
