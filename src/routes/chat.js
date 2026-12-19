import express, { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'
import { embedTexts } from '../embeddings.js'
import { getProvider } from '../aiProvider.js'
import { extractText } from '../extract.js'
import { randomUUID } from 'node:crypto'

export const chatRouter = Router()
chatRouter.use(authenticate)

chatRouter.post('/attachments', async (req, res, next) => {
  try {
    await pool.query(`DELETE FROM chat_attachments WHERE message_id IS NULL AND created_at < now() - interval '24 hours'`)
    const { filename, contentType, byteSize } = req.body || {}
    const supported = new Set(['application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'image/png', 'image/jpeg', 'image/webp'])
    if (!supported.has(contentType) || typeof filename !== 'string' || !Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > 25 * 1024 * 1024) {
      throw new ApiError(400, 'invalid_attachment', 'Use a supported file smaller than 25 MB.')
    }
    const id = randomUUID()
    await pool.query('INSERT INTO chat_attachments(id,user_id,filename,content_type,byte_size) VALUES($1,$2,$3,$4,$5)', [id, req.auth.sub, filename.slice(0,255), contentType, byteSize])
    res.status(201).json({ attachment: { storageKey: id, name: filename.slice(0, 255), type: contentType }, uploadUrl: `/chat/attachments/${id}/content`, method: 'PUT' })
  } catch (error) { next(error) }
})
chatRouter.put('/attachments/:id/content', express.raw({ type: () => true, limit: 25 * 1024 * 1024 }), async (req,res,next)=>{try{
  if (!Buffer.isBuffer(req.body)) throw new ApiError(400,'invalid_attachment','Attachment bytes are missing.')
  const result=await pool.query('UPDATE chat_attachments SET content=$3 WHERE id=$1 AND user_id=$2 AND byte_size=$4',[req.params.id,req.auth.sub,req.body,req.body.length])
  if(!result.rowCount) throw new ApiError(400,'invalid_attachment','Attachment upload is missing, oversized, or has the wrong size.')
  res.status(204).end()
}catch(e){next(e)}})
chatRouter.get('/attachments/:id',async(req,res,next)=>{try{
  const {rows}=await pool.query('SELECT a.content,a.filename,a.content_type FROM chat_attachments a WHERE a.id=$1 AND a.user_id=$2',[req.params.id,req.auth.sub])
  if(!rows[0]?.content) throw new ApiError(404,'attachment_not_found','Attachment not found.')
  res.setHeader('Content-Type',rows[0].content_type);res.setHeader('Content-Disposition',`attachment; filename*=UTF-8''${encodeURIComponent(rows[0].filename)}`);res.send(rows[0].content)
}catch(e){next(e)}})

chatRouter.get('/citations', async (req, res, next) => {
  try {
    const ids = String(req.query.ids || '').split(',').filter(Boolean).slice(0, 10)
    if (!ids.length) return res.json({ citations: [] })
    const { rows } = await pool.query(
      `SELECT c.id, c.source_location, json_build_object('id', f.id, 'original_filename', f.original_filename,
         'file_type', f.file_type, 'unit_id', f.unit_id) AS files
       FROM chunks c JOIN files f ON f.id=c.file_id JOIN units u ON u.id=f.unit_id
       WHERE c.id=ANY($1::uuid[]) AND u.owner_id=$2`, [ids, req.auth.sub],
    )
    res.json({ citations: rows })
  } catch (error) { next(error) }
})

chatRouter.post('/message', async (req, res, next) => {
  const { sessionId, message, model, attachmentStorageKey, attachmentName, attachmentType } = req.body || {}
  if (typeof message !== 'string' || !message.trim() || message.length > 20_000) return next(new ApiError(400, 'invalid_message', 'Message is required and must be under 20,000 characters.'))
  let session
  try {
    const owned = await pool.query('SELECT * FROM chat_sessions WHERE id=$1 AND user_id=$2', [sessionId, req.auth.sub])
    session = owned.rows[0]
    if (!session) throw new ApiError(404, 'session_not_found', 'Chat session not found.')
  } catch (error) { return next(error) }

  res.setHeader('Content-Type', 'text/event-stream')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.flushHeaders?.()
  const abort = new AbortController()
  res.on('close', () => { if (!res.writableEnded) abort.abort() })

  try {
    const [queryVector] = await embedTexts([message], 'retrieval.query')
    const vector = `[${queryVector.join(',')}]`
    const { rows: matches } = await pool.query(
      `SELECT id, content FROM chunks WHERE owner_id=$2 AND ($3::uuid IS NULL OR unit_id=$3)
       ORDER BY embedding <=> $1::vector LIMIT 5`, [vector, req.auth.sub, session.unit_id],
    )
    let attachmentContext = ''
    let attachment = null
    if (attachmentStorageKey) {
      const found = await pool.query('SELECT * FROM chat_attachments WHERE id=$1 AND user_id=$2 AND content IS NOT NULL', [attachmentStorageKey, req.auth.sub])
      attachment = found.rows[0]
      if (!attachment || attachment.content_type !== attachmentType || attachment.filename !== attachmentName) throw new ApiError(400, 'attachment_invalid', 'The uploaded attachment is unavailable.')
      const buffer = attachment.content
      const types = { 'application/pdf': 'pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx' }
      const fileType = types[attachmentType] || (attachmentType?.startsWith('image/') ? 'image' : null)
      if (fileType) attachmentContext = (await extractText(buffer, fileType, attachmentName)).slice(0, 6000)
    }
    const context = matches.map((row, i) => `[${i + 1}] ${row.content}`).join('\n\n')
    const system = `You are a helpful study assistant. Use relevant student notes when available, and mention when you draw on them.\n${context || 'No relevant repository notes were found.'}${attachmentContext ? `\nAttached file (${attachmentName}):\n${attachmentContext}` : ''}\nAnswer general questions normally.`
    const { rows: history } = await pool.query(
      `SELECT role, content FROM chat_messages WHERE session_id=$1 ORDER BY created_at DESC LIMIT 10`, [sessionId],
    )
    history.reverse()
    const insertedMessage = await pool.query(
      `INSERT INTO chat_messages (session_id,role,content,attachment_storage_key,attachment_name,attachment_type)
       VALUES ($1,'user',$2,$3,$4,$5) RETURNING id`, [sessionId, message.trim(), attachmentStorageKey || null, attachmentName || null, attachmentType || null],
    )
    if (attachment) await pool.query('UPDATE chat_attachments SET message_id=$2 WHERE id=$1', [attachment.id, insertedMessage.rows[0].id])
    if (session.title === 'New chat') {
      const title = message.trim().length > 48 ? `${message.trim().slice(0,48)}…` : message.trim()
      await pool.query(`UPDATE chat_sessions SET title=$2,last_active_at=now() WHERE id=$1`, [sessionId, title])
    }
    let fullText = ''
    for await (const token of getProvider()(system, [...history, { role: 'user', content: message.trim() }], model || session.model, abort.signal)) {
      fullText += token
      res.write(`data: ${JSON.stringify({ token })}\n\n`)
    }
    if (!abort.signal.aborted) {
      await pool.query(
        `INSERT INTO chat_messages (session_id,role,content,retrieved_chunk_ids) VALUES ($1,'assistant',$2,$3::uuid[])`,
        [sessionId, fullText, matches.map((row) => row.id)],
      )
      await pool.query(`UPDATE chat_sessions SET last_active_at=now() WHERE id=$1`, [sessionId])
      res.write(`data: ${JSON.stringify({ done: true })}\n\n`)
      res.end()
    }
  } catch (error) {
    if (error.name === 'AbortError') return
    // Keep credentials and provider response bodies out of logs; include only
    // the provider status and model so failures can be diagnosed safely.
    if (error.status) console.error(`Chat provider failed (${error.status}) for model ${error.model || model || session.model}`)
    else console.error('Chat request failed:', error.message)
    const message = error.clientMessage || 'Something went wrong generating a response.'
    try { res.write(`data: ${JSON.stringify({ error: message })}\n\n`); res.end() } catch {}
  }
})

chatRouter.get('/sessions', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, title, unit_id, last_active_at, pinned, model FROM chat_sessions
       WHERE user_id = $1 ORDER BY pinned DESC, last_active_at DESC`, [req.auth.sub],
    )
    res.json({ sessions: rows })
  } catch (error) { next(error) }
})

chatRouter.post('/sessions', async (req, res, next) => {
  try {
    const unitId = req.body?.unitId || null
    if (unitId) {
      const owned = await pool.query('SELECT 1 FROM units WHERE id = $1 AND owner_id = $2', [unitId, req.auth.sub])
      if (!owned.rowCount) throw new ApiError(404, 'unit_not_found', 'Unit not found.')
    }
    const model = typeof req.body?.model === 'string' ? req.body.model.slice(0, 180) : 'openrouter/free'
    const { rows } = await pool.query(
      `INSERT INTO chat_sessions (user_id, unit_id, model) VALUES ($1, $2, $3)
       RETURNING id, title, unit_id, last_active_at, pinned, model`, [req.auth.sub, unitId, model],
    )
    res.status(201).json({ session: rows[0] })
  } catch (error) { next(error) }
})

chatRouter.patch('/sessions/:sessionId', async (req, res, next) => {
  try {
    const allowed = ['title', 'pinned', 'model']
    const entries = Object.entries(req.body || {}).filter(([key]) => allowed.includes(key))
    if (!entries.length) throw new ApiError(400, 'invalid_update', 'Provide a title, pinned state, or model.')
    for (const [key, value] of entries) {
      if ((key === 'title' && (typeof value !== 'string' || !value.trim() || value.length > 120)) ||
          (key === 'pinned' && typeof value !== 'boolean') || (key === 'model' && typeof value !== 'string')) {
        throw new ApiError(400, 'invalid_update', `Invalid ${key}.`)
      }
    }
    const values = entries.map(([key, value]) => key === 'title' ? value.trim() : value)
    const set = entries.map(([key], index) => `${key} = $${index + 1}`).join(', ')
    values.push(req.params.sessionId, req.auth.sub)
    const { rows } = await pool.query(
      `UPDATE chat_sessions SET ${set} WHERE id = $${values.length - 1} AND user_id = $${values.length}
       RETURNING id, title, unit_id, last_active_at, pinned, model`, values,
    )
    if (!rows[0]) throw new ApiError(404, 'session_not_found', 'Chat session not found.')
    res.json({ session: rows[0] })
  } catch (error) { next(error) }
})

chatRouter.delete('/sessions/:sessionId', async (req, res, next) => {
  try {
    const result = await pool.query('DELETE FROM chat_sessions WHERE id = $1 AND user_id = $2', [req.params.sessionId, req.auth.sub])
    if (!result.rowCount) throw new ApiError(404, 'session_not_found', 'Chat session not found.')
    res.status(204).end()
  } catch (error) { next(error) }
})

chatRouter.get('/sessions/:sessionId/messages', async (req, res, next) => {
  try {
    const ownsSession = await pool.query('SELECT 1 FROM chat_sessions WHERE id=$1 AND user_id=$2',[req.params.sessionId,req.auth.sub])
    if (!ownsSession.rowCount) throw new ApiError(404,'session_not_found','Chat session not found.')
    const { rows } = await pool.query(
      `SELECT m.* FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
       WHERE m.session_id = $1 AND s.user_id = $2 ORDER BY m.created_at DESC LIMIT 500`, [req.params.sessionId, req.auth.sub],
    )
    res.json({ messages: rows.reverse() })
  } catch (error) { next(error) }
})

chatRouter.delete('/messages/:messageId', async (req, res, next) => {
  try {
    const result = await pool.query(
      `DELETE FROM chat_messages m USING chat_sessions s
       WHERE m.session_id = s.id AND m.id = $1 AND s.user_id = $2`, [req.params.messageId, req.auth.sub],
    )
    if (!result.rowCount) throw new ApiError(404, 'message_not_found', 'Message not found.')
    res.status(204).end()
  } catch (error) { next(error) }
})

chatRouter.patch('/messages/:messageId/pin', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `UPDATE chat_messages m SET pinned = $3 FROM chat_sessions s
       WHERE m.session_id = s.id AND m.id = $1 AND s.user_id = $2 RETURNING m.id, m.pinned`,
      [req.params.messageId, req.auth.sub, Boolean(req.body?.pinned)],
    )
    if (!rows[0]) throw new ApiError(404, 'message_not_found', 'Message not found.')
    res.json({ message: rows[0] })
  } catch (error) { next(error) }
})

chatRouter.post('/sessions/:sessionId/heartbeat', async (req, res, next) => {
  try {
    const seconds = Number(req.body?.seconds)
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > 60) throw new ApiError(400, 'invalid_duration', 'Heartbeat duration must be 1–60 seconds.')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      const { rows } = await client.query(
        `UPDATE chat_sessions SET study_seconds = study_seconds + $3, last_active_at = now()
         WHERE id = $1 AND user_id = $2 RETURNING unit_id`, [req.params.sessionId, req.auth.sub, seconds],
      )
      if (!rows[0]) throw new ApiError(404, 'session_not_found', 'Chat session not found.')
      await client.query(
        `INSERT INTO study_activity (user_id, unit_id, activity_date, seconds)
         VALUES ($1, $2, CURRENT_DATE, $3)
         ON CONFLICT (user_id, unit_key, activity_date) DO UPDATE SET seconds = study_activity.seconds + EXCLUDED.seconds`,
        [req.auth.sub, rows[0].unit_id, seconds],
      )
      await client.query('COMMIT')
      res.status(204).end()
    } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
  } catch (error) { next(error) }
})
