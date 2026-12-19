import { createHmac, timingSafeEqual } from 'node:crypto'
import { Router } from 'express'
import { pool } from '../db.js'

export const publicFilesRouter = Router()

publicFilesRouter.get('/files/:id', async (req,res,next) => {
  try {
    const expires = Number(req.query.expires)
    const signature = String(req.query.signature || '')
    const expected = createHmac('sha256', process.env.ACCESS_TOKEN_SECRET).update(`${req.params.id}:${expires}`).digest('hex')
    const a = Buffer.from(signature), b = Buffer.from(expected)
    if (!Number.isInteger(expires) || expires < Math.floor(Date.now()/1000) || a.length !== b.length || !timingSafeEqual(a,b)) return res.status(403).json({ error: { message: 'This file link has expired.' } })
    const { rows } = await pool.query(`SELECT content, content_type, original_filename, file_type FROM files WHERE id=$1`, [req.params.id])
    if (!rows[0]?.content) return res.status(404).end()
    const mime = rows[0].content_type || 'application/octet-stream'
    res.setHeader('Content-Type', mime)
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(rows[0].original_filename)}`)
    res.setHeader('Cache-Control', 'private, max-age=60')
    res.removeHeader('X-Frame-Options')
    res.setHeader('Content-Security-Policy', 'frame-ancestors *')
    res.send(rows[0].content)
  } catch(error) { next(error) }
})

publicFilesRouter.get('/avatars/:userId', async (req,res,next) => {
  try {
    const { rows } = await pool.query('SELECT profile_picture_data, profile_picture_content_type FROM users WHERE id=$1', [req.params.userId])
    if (!rows[0]?.profile_picture_data) return res.status(404).end()
    res.setHeader('Content-Type', rows[0].profile_picture_content_type || 'image/jpeg')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate')
    res.setHeader('X-Frame-Options', 'DENY')
    res.send(rows[0].profile_picture_data)
  } catch(error) { next(error) }
})
