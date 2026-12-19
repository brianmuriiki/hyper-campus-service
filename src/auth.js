import { createHash, createHmac, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { ApiError } from './errors.js'
import { pool } from './db.js'

const scrypt = promisify(scryptCallback)
const ACCESS_SECONDS = Number(process.env.ACCESS_TOKEN_TTL_SECONDS || 900)
const REFRESH_DAYS = Number(process.env.REFRESH_TOKEN_TTL_DAYS || 30)

function secret() {
  const value = process.env.ACCESS_TOKEN_SECRET
  if (!value || Buffer.byteLength(value) < 32) throw new Error('ACCESS_TOKEN_SECRET must contain at least 32 bytes')
  return value
}

export async function hashPassword(password) {
  const salt = randomBytes(16)
  const derived = await scrypt(password, salt, 64)
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`
}

export async function verifyPassword(password, encoded) {
  const [algorithm, saltHex, hashHex] = String(encoded).split('$')
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function sign(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const unsigned = `${header}.${body}`
  const signature = createHmac('sha256', secret()).update(unsigned).digest('base64url')
  return `${unsigned}.${signature}`
}

export function createAccessToken(user) {
  const now = Math.floor(Date.now() / 1000)
  return {
    token: sign({ sub: user.id, role: user.role, iat: now, exp: now + ACCESS_SECONDS }),
    expiresIn: ACCESS_SECONDS,
  }
}

export function verifyAccessToken(token) {
  const parts = String(token || '').split('.')
  if (parts.length !== 3) throw new ApiError(401, 'invalid_token', 'Sign in to continue.')
  let header
  try { header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')) } catch {
    throw new ApiError(401, 'invalid_token', 'Sign in to continue.')
  }
  if (header.alg !== 'HS256' || header.typ !== 'JWT') throw new ApiError(401, 'invalid_token', 'Sign in to continue.')
  const unsigned = `${parts[0]}.${parts[1]}`
  const expected = createHmac('sha256', secret()).update(unsigned).digest()
  let received
  try { received = Buffer.from(parts[2], 'base64url') } catch { received = Buffer.alloc(0) }
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new ApiError(401, 'invalid_token', 'Sign in to continue.')
  }
  let payload
  try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) } catch {
    throw new ApiError(401, 'invalid_token', 'Sign in to continue.')
  }
  if (!payload.sub || !Number.isInteger(payload.exp) || payload.exp <= Math.floor(Date.now() / 1000)) {
    throw new ApiError(401, 'expired_token', 'Your session expired. Sign in again.')
  }
  return payload
}

export function createRefreshToken() {
  const token = randomBytes(48).toString('base64url')
  return {
    token,
    hash: createHash('sha256').update(token).digest('hex'),
    expiresAt: new Date(Date.now() + REFRESH_DAYS * 86_400_000),
  }
}

export function hashRefreshToken(token) {
  return createHash('sha256').update(String(token)).digest('hex')
}

export function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase()
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8 || password.length > 200) {
    throw new ApiError(400, 'invalid_password', 'Password must be between 8 and 200 characters.')
  }
}

export async function authenticate(req, _res, next) {
  try {
    const match = req.get('authorization')?.match(/^Bearer\s+(.+)$/i)
    if (!match) throw new ApiError(401, 'authentication_required', 'Sign in to continue.')
    req.auth = verifyAccessToken(match[1])
    const { rows } = await pool.query('SELECT role,status FROM users WHERE id=$1', [req.auth.sub])
    if (!rows[0] || rows[0].status !== 'active') throw new ApiError(401, 'account_unavailable', 'Your account is not currently active.')
    req.auth.role = rows[0].role
    next()
  } catch (error) {
    next(error)
  }
}
