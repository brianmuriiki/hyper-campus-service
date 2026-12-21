import express, { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'
import { isValidEmail, isValidPhoneNumber, normalizePhoneNumber } from '../validation.js'

export const usersRouter = Router()
usersRouter.use(authenticate)

usersRouter.put('/me/avatar', express.raw({ type: () => true, limit: 5 * 1024 * 1024 }), async (req, res, next) => {
  try {
    const contentType = req.get('content-type')
    if (!['image/png','image/jpeg','image/webp'].includes(contentType) || !Buffer.isBuffer(req.body) || req.body.length < 1) {
      throw new ApiError(400, 'invalid_avatar', 'Choose a PNG, JPG, or WEBP image under 5 MB.')
    }
    const publicUrl = `${(process.env.API_PUBLIC_URL || 'http://localhost:8010').replace(/\/$/, '')}/api/v1/public/avatars/${req.auth.sub}`
    await pool.query('UPDATE users SET profile_picture_data=$2, profile_picture_content_type=$3, profile_picture_url=$4, updated_at=now() WHERE id=$1', [req.auth.sub, req.body, contentType, publicUrl])
    res.json({ publicUrl })
  } catch (error) { next(error) }
})

usersRouter.delete('/me/avatar', async (req, res, next) => {
  try {
    const { rowCount } = await pool.query(
      `UPDATE users
       SET profile_picture_data = NULL, profile_picture_content_type = NULL,
           profile_picture_url = NULL, updated_at = now()
       WHERE id = $1`,
      [req.auth.sub],
    )
    if (!rowCount) throw new ApiError(404, 'user_not_found', 'Account not found.')
    res.status(204).end()
  } catch (error) { next(error) }
})

const fields = {
  name: ['name', (value) => typeof value === 'string' && value.trim().length >= 2 && value.trim().length <= 120],
  studentEmail: ['student_email', (value) => value === null || isValidEmail(value)],
  campus: ['campus', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 160],
  admissionNumber: ['admission_number', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 160],
  yearOfStudy: ['year_of_study', (value) => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 8],
  course: ['course', (value) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 160],
  phoneNumber: ['phone_number', isValidPhoneNumber],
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
      values.push(key === 'studentEmail' && value ? value.trim().toLowerCase() : key === 'phoneNumber' ? normalizePhoneNumber(value) : typeof value === 'string' ? value.trim() : value)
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
