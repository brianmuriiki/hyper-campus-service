const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'

export async function sendPushNotifications(messages) {
  const valid = messages.filter((message) => typeof message.to === 'string' && /^ExponentPushToken\[.+\]$/.test(message.to))
  if (!valid.length) return { sent: 0, failed: 0 }
  let sent = 0
  let failed = 0
  for (let index = 0; index < valid.length; index += 100) {
    const batch = valid.slice(index, index + 100)
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Accept-encoding': 'gzip, deflate', 'Content-Type': 'application/json' },
        body: JSON.stringify(batch),
        signal: AbortSignal.timeout(12_000),
      })
      const payload = await response.json()
      if (!response.ok || !Array.isArray(payload.data)) { failed += batch.length; continue }
      payload.data.forEach((ticket, ticketIndex) => {
        if (ticket.status === 'ok') sent += 1
        else {
          failed += 1
          if (ticket.details?.error === 'DeviceNotRegistered') {
            void import('./db.js').then(({ pool }) => pool.query('DELETE FROM notification_devices WHERE expo_push_token=$1', [batch[ticketIndex]?.to]).catch(() => {}))
          }
        }
      })
    } catch {
      failed += batch.length
    }
  }
  return { sent, failed }
}

export async function pushToUsers(pool, userIds, { title, body, data = {}, preference = 'announcements' }) {
  if (!userIds.length) return { sent: 0, failed: 0 }
  const { rows } = await pool.query(
    `SELECT DISTINCT d.expo_push_token FROM notification_devices d
      JOIN notification_preferences p ON p.user_id=d.user_id
      WHERE d.user_id=ANY($1::uuid[]) AND p.allow_push=true AND p.${preference}=true`,
    [userIds],
  )
  return sendPushNotifications(rows.map(({ expo_push_token }) => ({ to: expo_push_token, sound: 'default', title, body, data })))
}
