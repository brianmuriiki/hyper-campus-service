import 'dotenv/config'
import cors from 'cors'
import express from 'express'
import { pool } from './db.js'
import { ApiError, errorHandler } from './errors.js'
import { authRouter } from './routes/auth.js'
import { usersRouter } from './routes/users.js'
import { unitsRouter } from './routes/units.js'
import { filesRouter } from './routes/files.js'
import { chatRouter } from './routes/chat.js'
import { discussionsRouter } from './routes/discussions.js'
import { notificationsRouter } from './routes/notifications.js'
import { analysisRouter } from './routes/analysis.js'
import { adminRouter } from './routes/admin.js'
import { stopWorker } from './worker.js'
import { callRouter } from './routes/calls.js'
import { publicFilesRouter } from './routes/publicFiles.js'
import { supportRouter } from './routes/support.js'

const app = express()
const origins = new Set(['https://hyper-campus.vercel.app'])
for (const configuredOrigin of (process.env.WEB_ORIGIN || '').split(',')) {
  try {
    const origin = new URL(configuredOrigin.trim()).origin
    if (origin !== 'null') origins.add(origin)
  } catch {}
}

app.disable('x-powered-by')
app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 0))
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  next()
})
app.use(cors({
  origin: (requestOrigin, callback) => callback(null, !requestOrigin || origins.has(requestOrigin)),
  credentials: false,
  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type'],
  optionsSuccessStatus: 204,
}))
app.use(express.json({ limit: '1mb' }))

app.get('/health', async (_req, res, next) => {
  try {
    await pool.query('SELECT 1')
    res.json({ status: 'ok', database: 'ok' })
  } catch (error) { next(error) }
})

const api = express.Router()
api.use('/public', publicFilesRouter)
api.use('/auth', authRouter)
api.use('/users', usersRouter)
api.use('/units', unitsRouter)
api.use('/units/:unitId/files', filesRouter)
api.use('/files', filesRouter)
api.use('/chat', chatRouter)
api.use('/discussions', discussionsRouter)
api.use('/notifications', notificationsRouter)
api.use('/analysis', analysisRouter)
api.use('/admin', adminRouter)
api.use('/support', supportRouter)
api.use('/calls', callRouter)
app.use('/api/v1', api)

app.use((_req, _res, next) => next(new ApiError(404, 'not_found', 'The requested endpoint does not exist.')))
app.use(errorHandler)

const port = Number(process.env.PORT || 8010)
const server = app.listen(port, () => console.log(`Hyper Campus API listening on :${port}`))

async function shutdown(signal) {
  console.log(`${signal} received, shutting down`)
  stopWorker()
  server.close(async () => {
    await pool.end()
    process.exit(0)
  })
  setTimeout(() => process.exit(1), 10_000).unref()
}

process.on('SIGTERM', () => shutdown('SIGTERM'))
process.on('SIGINT', () => shutdown('SIGINT'))
