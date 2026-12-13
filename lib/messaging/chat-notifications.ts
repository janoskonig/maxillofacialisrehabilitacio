/** A döntés egy kérésen belül végig ugyanaz marad, az INSERT-től a válaszig. */
export function chatNotificationOutboxEnabled() {
  return process.env.CHAT_NOTIFICATION_OUTBOX === 'true';
}

/** Csak időtartamokat adunk vissza, üzenet- és felhasználóadatok nélkül. */
export function chatSendTiming() {
  const started = performance.now();
  let saveMs = 0;
  let emitMs = 0;
  let emitStart = 0;
  let notifyStart = 0;
  return {
    saved() { saveMs = performance.now() - started; },
    beforeEmit() { emitStart = performance.now(); },
    emitted() {
      notifyStart = performance.now();
      emitMs = notifyStart - emitStart;
    },
    headers() {
      const notifyMs = notifyStart ? performance.now() - notifyStart : 0;
      return { 'Server-Timing': [
        'save;dur=' + saveMs.toFixed(1), 'socket;dur=' + emitMs.toFixed(1),
        'notifications;dur=' + notifyMs.toFixed(1),
      ].join(', ') };
    },
  };
}
