import { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { s3Presign, storageBucket } from '../storage.js'

export const usersRouter = Router()
usersRouter.use(authenticate)

usersRouter.post('/me/avatar-upload', async (req, res, next) => {
  try {
    const contentType = req.body?.contentType
    const byteSize = Number(req.body?.byteSize)
    if (!['image/png','image/jpeg','image/webp'].includes(contentType) || !Number.isSafeInteger(byteSize) || byteSize < 1 || byteSize > 5*1024*1024) {
      throw new ApiError(400, 'invalid_avatar', 'Choose a PNG, JPG, or WEBP image under 5 MB.')
    }
    const key = `public/avatars/${req.auth.sub}/profile`
    const uploadUrl = await getSignedUrl(s3Presign, new PutObjectCommand({ Bucket: storageBucket, Key: key, ContentType: contentType }), { expiresIn: 600 })
    const base = process.env.S3_PUBLIC_URL
    if (!base) throw new ApiError(503, 'avatar_storage_unavailable', 'Avatar public URL is not configured.')
    const publicUrl = `${base.replace(/\/$/, '')}/${storageBucket}/${key}`
    res.json({ uploadUrl, publicUrl })
  } catch (error) { next(error) }
})

const fields = {
  name: ['name', (value) => typeof value === 'string' && value.trim().length >= 2 && value.trim().length <= 120],
  studentEmail: ['student_email', (value) => value === null || (typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))],
  campus: ['campus', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 160],
  admissionNumber: ['admission_number', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 160],
  yearOfStudy: ['year_of_study', (value) => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 8],
  course: ['course', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 160],
  phoneNumber: ['phone_number', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 40],
  idNumber: ['id_number', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 80],
  profilePictureUrl: ['profile_picture_url', (value) => value === null || (typeof value === 'string' && value.length <= 2048)],
}

usersRouter.get('/me', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, name, email, student_email, profile_picture_url, role, moderator_scope,
              year_of_study, course, campus, admission_number, phone_number, id_number, created_at
       FROM users WHERE id = $1`, [req.auth.sub],
    )
    if (!rows[0]) throw new ApiError(404, 'user_not_found', 'Account not found.')
    res.json({ user: rows[0] })
  } catch (error) { next(error) }
})

usersRouter.patch('/me', async (req, res, next) => {
  try {
    const entries = Object.entries(req.body || {})
    if (!entries.length) throw new ApiError(400, 'empty_update', 'Provide at least one profile field to update.')
    const values = []
    const assignments = []
    for (const [key, value] of entries) {
      const rule = fields[key]
      if (!rule || !rule[1](value)) throw new ApiError(400, 'invalid_profile_field', `Invalid profile field: ${key}.`)
      values.push(key === 'studentEmail' && value ? value.trim().toLowerCase() : typeof value === 'string' ? value.trim() : value)
      assignments.push(`${rule[0]} = $${values.length}`)
    }
    values.push(req.auth.sub)
    const { rows } = await pool.query(
      `UPDATE users SET ${assignments.join(', ')}, updated_at = now() WHERE id = $${values.length}
       RETURNING id, name, email, student_email, profile_picture_url, role, moderator_scope,
                 year_of_study, course, campus, admission_number, phone_number, id_number, created_at`, values,
    )
    if (!rows[0]) throw new ApiError(404, 'user_not_found', 'Account not found.')
    res.json({ user: rows[0] })
  } catch (error) { next(error) }
})
