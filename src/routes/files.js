import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'
import { s3, s3Presign, storageBucket } from '../storage.js'

export const filesRouter = Router({ mergeParams: true })
filesRouter.use(authenticate)

const ACCEPTED = new Map([
  ['application/pdf', 'pdf'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'pptx'],
  ['image/png', 'image'], ['image/jpeg', 'image'], ['image/webp', 'image'],
])
const MAX_BYTES = 50 * 1024 * 1024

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
    const objectKey = `${req.auth.sub}/${unitId}/${fileId}`
    const uploadUrl = await getSignedUrl(s3Presign, new PutObjectCommand({
      Bucket: storageBucket, Key: objectKey, ContentType: contentType,
    }), { expiresIn: 600 })
    const { rows } = await pool.query(
      `INSERT INTO files (id, unit_id, uploader_id, file_type, storage_key, original_filename, byte_size)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, unit_id, uploader_id, file_type, original_filename, ingestion_status, byte_size, created_at`,
      [fileId, unitId, req.auth.sub, fileType, objectKey, filename.trim(), byteSize],
    )
    res.status(201).json({ file: rows[0], uploadUrl, method: 'PUT', expiresIn: 600 })
  } catch (error) { next(error) }
})

filesRouter.post('/:fileId/complete', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.* FROM files f JOIN units u ON u.id = f.unit_id
       WHERE f.id = $1 AND f.uploader_id = $2 AND u.owner_id = $2`, [req.params.fileId, req.auth.sub],
    )
    const file = rows[0]
    if (!file) throw new ApiError(404, 'file_not_found', 'File not found.')
    const head = await s3.send(new HeadObjectCommand({ Bucket: storageBucket, Key: file.storage_key }))
    if (Number(head.ContentLength) !== Number(file.byte_size)) {
      throw new ApiError(400, 'upload_size_mismatch', 'Uploaded file size does not match the requested size.')
    }
    const expectedTypes = { pdf:'application/pdf', docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation' }
    if (expectedTypes[file.file_type] && head.ContentType !== expectedTypes[file.file_type]) {
      throw new ApiError(400, 'upload_type_mismatch', 'Uploaded file type does not match the selected file type.')
    }
    if (file.file_type === 'image' && !['image/png','image/jpeg','image/webp'].includes(head.ContentType)) {
      throw new ApiError(400, 'upload_type_mismatch', 'Uploaded image type is not supported.')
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
      `SELECT f.* FROM files f JOIN units u ON u.id = f.unit_id
       WHERE f.id = $1 AND u.owner_id = $2`, [req.params.fileId, req.auth.sub],
    )
    const file = rows[0]
    if (!file) throw new ApiError(404, 'file_not_found', 'File not found.')
    const downloadUrl = await getSignedUrl(s3Presign, new GetObjectCommand({
      Bucket: storageBucket, Key: file.storage_key, ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(file.original_filename)}`,
    }), { expiresIn: 300 })
    res.json({ downloadUrl, expiresIn: 300 })
  } catch (error) { next(error) }
})

filesRouter.delete('/:fileId', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.id, f.storage_key FROM files f JOIN units u ON u.id = f.unit_id
       WHERE f.id = $1 AND u.owner_id = $2`, [req.params.fileId, req.auth.sub],
    )
    const file = rows[0]
    if (!file) throw new ApiError(404, 'file_not_found', 'File not found.')
    await s3.send(new DeleteObjectCommand({ Bucket: storageBucket, Key: file.storage_key }))
    await pool.query('DELETE FROM files WHERE id = $1', [file.id])
    res.status(204).end()
  } catch (error) { next(error) }
})
