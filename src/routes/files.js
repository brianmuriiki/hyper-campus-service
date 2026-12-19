import { randomUUID, createHmac } from 'node:crypto'
import express, { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'

export const filesRouter = Router({ mergeParams: true })
filesRouter.use(authenticate)

const ACCEPTED = new Map([
  ['application/pdf', 'pdf'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['image/png', 'image'], ['image/jpeg', 'image'], ['image/webp', 'image'],
])
const MAX_BYTES = 50 * 1024 * 1024
const MIME_BY_TYPE = { pdf:'application/pdf', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation' }
const signedContentUrl = (id) => {
  const expires = Math.floor(Date.now() / 1000) + 300
  const signature = createHmac('sha256', process.env.ACCESS_TOKEN_SECRET).update(`${id}:${expires}`).digest('hex')
  const base = (process.env.API_PUBLIC_URL || 'http://localhost:8010').replace(/\/$/, '')
  return `${base}/api/v1/public/files/${id}?expires=${expires}&signature=${signature}`
}

filesRouter.get('/', async (req, res, next) => {
  try {
    if (!req.params.unitId) throw new ApiError(404, 'not_found', 'The requested endpoint does not exist.')
    const { rows: owned } = await pool.query(
      'SELECT id FROM units WHERE id = $1 AND owner_id = $2', [req.params.unitId, req.auth.sub],
    )
    if (!owned[0]) throw new ApiError(404, 'unit_not_found', 'Unit not found.')
    const { rows } = await pool.query(
      `SELECT id, unit_id, uploader_id, file_type, original_filename, ingestion_status,
              failure_reason, byte_size, created_at
       FROM files WHERE unit_id = $1 ORDER BY created_at DESC`, [req.params.unitId],
    )
    res.json({ files: rows })
  } catch (error) { next(error) }
})

filesRouter.post('/upload', async (req, res, next) => {
  try {
    const unitId = req.params.unitId
    const { filename, contentType, byteSize } = req.body || {}
    const fileType = ACCEPTED.get(contentType)
    if (!fileType || typeof filename !== 'string' || !filename.trim() || filename.length > 255) {
      throw new ApiError(400, 'invalid_file', 'Choose a supported PDF, DOCX, PPTX, PNG, JPG, or WEBP file.')
    }
    if (!Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > MAX_BYTES) {
      throw new ApiError(400, 'invalid_file_size', 'Files must be smaller than 50 MB.')
    }
    const { rows: owned } = await pool.query(
      'SELECT id FROM units WHERE id = $1 AND owner_id = $2', [unitId, req.auth.sub],
    )
    if (!owned[0]) throw new ApiError(404, 'unit_not_found', 'Unit not found.')

    const fileId = randomUUID()
    const { rows } = await pool.query(
      `INSERT INTO files (id, unit_id, uploader_id, file_type, original_filename, byte_size)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, unit_id, uploader_id, file_type, original_filename, ingestion_status, byte_size, created_at`,
      [fileId, unitId, req.auth.sub, fileType, filename.trim(), byteSize],
    )
    res.status(201).json({ file: rows[0], uploadUrl: `/files/${fileId}/content`, method: 'PUT' })
  } catch (error) { next(error) }
})

filesRouter.put('/:fileId/content', express.raw({ type: () => true, limit: MAX_BYTES }), async (req,res,next) => {
  try {
    const { rows } = await pool.query(`SELECT f.* FROM files f JOIN units u ON u.id=f.unit_id WHERE f.id=$1 AND f.uploader_id=$2 AND u.owner_id=$2`, [req.params.fileId, req.auth.sub])
    const file = rows[0]
    if (!file) throw new ApiError(404, 'file_not_found', 'File not found.')
    const buffer = req.body
    if (!Buffer.isBuffer(buffer) || buffer.length !== Number(file.byte_size)) throw new ApiError(400, 'upload_size_mismatch', 'Uploaded file size does not match the requested size.')
    const expected = MIME_BY_TYPE[file.file_type]
    if ((expected && req.get('content-type') !== expected) || (file.file_type === 'image' && !['image/png','image/jpeg','image/webp'].includes(req.get('content-type')))) throw new ApiError(400, 'upload_type_mismatch', 'Uploaded file type does not match the selected file type.')
    await pool.query(`UPDATE files SET content=$2, content_type=$3, storage_key=NULL, ingestion_status='pending' WHERE id=$1`, [file.id, buffer, req.get('content-type')])
    res.status(204).end()
  } catch(error) { next(error) }
})

filesRouter.post('/:fileId/complete', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.id, f.file_type, f.byte_size, (f.content IS NOT NULL) AS has_content, octet_length(f.content) AS content_size FROM files f JOIN units u ON u.id = f.unit_id
       WHERE f.id = $1 AND f.uploader_id = $2 AND u.owner_id = $2`, [req.params.fileId, req.auth.sub],
    )
    const file = rows[0]
    if (!file) throw new ApiError(404, 'file_not_found', 'File not found.')
    if (!file.has_content || Number(file.content_size) !== Number(file.byte_size)) {
      throw new ApiError(400, 'upload_size_mismatch', 'Uploaded file size does not match the requested size.')
    }
    await pool.query(
      `UPDATE files SET ingestion_status = 'pending' WHERE id = $1`, [file.id],
    )
    await pool.query(
      `INSERT INTO ingestion_jobs (file_id) VALUES ($1)
       ON CONFLICT (file_id) DO UPDATE SET status = 'queued', last_error = NULL, updated_at = now()`, [file.id],
    )
    res.json({ file: { id: file.id, ingestion_status: 'pending' } })
  } catch (error) { next(error) }
})

filesRouter.get('/:fileId/download', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.id FROM files f JOIN units u ON u.id = f.unit_id
       WHERE f.id = $1 AND u.owner_id = $2`, [req.params.fileId, req.auth.sub],
    )
    const file = rows[0]
    if (!file) throw new ApiError(404, 'file_not_found', 'File not found.')
    res.json({ downloadUrl: signedContentUrl(file.id), expiresIn: 300 })
  } catch (error) { next(error) }
})

filesRouter.delete('/:fileId', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.id FROM files f JOIN units u ON u.id = f.unit_id
       WHERE f.id = $1 AND u.owner_id = $2`, [req.params.fileId, req.auth.sub],
    )
    const file = rows[0]
    if (!file) throw new ApiError(404, 'file_not_found', 'File not found.')
    await pool.query('DELETE FROM files WHERE id = $1', [file.id])
    res.status(204).end()
  } catch (error) { next(error) }
})
