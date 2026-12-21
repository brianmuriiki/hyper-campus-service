import { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'

export const supportRouter = Router()
supportRouter.use(authenticate)

supportRouter.post('/complaints', async (req, res, next) => {
  try {
    const message = typeof req.body?.message === 'string' ? req.body.message.trim() : ''
    if (!message || message.length > 5000) {
      throw new ApiError(400, 'invalid_complaint', 'Write a complaint between 1 and 5,000 characters.')
    }
    const { rows } = await pool.query(
      `INSERT INTO support_complaints (user_id, message)
       VALUES ($1, $2)
       RETURNING id, status, created_at`,
      [req.auth.sub, message],
    )
    res.status(201).json({ complaint: rows[0] })
  } catch (error) { next(error) }
})
