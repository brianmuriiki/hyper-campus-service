import { Router } from 'express'
import { pool } from '../db.js'
import { authenticate } from '../auth.js'
import { ApiError } from '../errors.js'
import { DeleteObjectCommand } from '@aws-sdk/client-s3'
import { s3, storageBucket } from '../storage.js'

export const unitsRouter = Router()
unitsRouter.use(authenticate)

unitsRouter.get('/:unitId', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT id,name,course,created_at FROM units WHERE id=$1 AND owner_id=$2', [req.params.unitId, req.auth.sub])
    if (!rows[0]) throw new ApiError(404, 'unit_not_found', 'Unit not found.')
    res.json({ unit: rows[0] })
  } catch (error) { next(error) }
})

unitsRouter.get('/', async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT u.id, u.name, u.course, u.created_at, COUNT(f.id)::int AS file_count
       FROM units u LEFT JOIN files f ON f.unit_id = u.id
       WHERE u.owner_id = $1 GROUP BY u.id ORDER BY u.created_at DESC`, [req.auth.sub],
    )
    res.json({ units: rows })
  } catch (error) { next(error) }
})

unitsRouter.post('/', async (req, res, next) => {
  try {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : ''
    const course = typeof req.body?.course === 'string' ? req.body.course.trim() : ''
    if (!name || name.length > 120 || !course || course.length > 160) {
      throw new ApiError(400, 'invalid_unit', 'Unit name and course are required.')
    }
    const { rows } = await pool.query(
      `INSERT INTO units (owner_id, name, course) VALUES ($1, $2, $3) RETURNING id, name, course, created_at`,
      [req.auth.sub, name, course],
    )
    res.status(201).json({ unit: rows[0] })
  } catch (error) { next(error) }
})

unitsRouter.delete('/:unitId', async (req, res, next) => {
  try {
    const { rows } = await pool.query('SELECT f.storage_key FROM files f JOIN units u ON u.id=f.unit_id WHERE u.id=$1 AND u.owner_id=$2', [req.params.unitId, req.auth.sub])
    const unit = await pool.query('SELECT 1 FROM units WHERE id=$1 AND owner_id=$2', [req.params.unitId, req.auth.sub])
    if (!unit.rowCount) throw new ApiError(404, 'unit_not_found', 'Unit not found.')
    await Promise.all(rows.map(({ storage_key }) => s3.send(new DeleteObjectCommand({ Bucket: storageBucket, Key: storage_key }))))
    await pool.query('DELETE FROM units WHERE id=$1 AND owner_id=$2', [req.params.unitId, req.auth.sub])
    res.status(204).end()
  } catch (error) { next(error) }
})
