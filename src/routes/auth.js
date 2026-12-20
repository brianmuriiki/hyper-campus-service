import { Router } from 'express'
import { createHash, randomBytes } from 'node:crypto'
import { pool } from '../db.js'
import { ApiError } from '../errors.js'
import { rateLimit } from '../rateLimit.js'
import { isValidEmail, isValidPhoneNumber, normalizePhoneNumber } from '../validation.js'
import {
  createAccessToken, createRefreshToken, hashPassword, hashRefreshToken,
  normalizeEmail, validatePassword, verifyPassword,
} from '../auth.js'

export const authRouter = Router()
authRouter.use(rateLimit({ limit: 40, windowMs: 60_000 }))

function publicUser(row) {
  const { password_hash: _passwordHash, profile_picture_data: _pictureData, profile_picture_content_type: _pictureType, ...user } = row
  return user
}

export async function issueSession(client, user, oldRefreshHash = null) {
  const refresh = createRefreshToken()
  if (oldRefreshHash) {
    const result = await client.query(
      `UPDATE refresh_tokens SET revoked_at = now(), replaced_by_hash = $2
       WHERE token_hash = $1 AND revoked_at IS NULL`,
      [oldRefreshHash, refresh.hash],
    )
    if (result.rowCount !== 1) throw new ApiError(401, 'invalid_refresh_token', 'Your session expired. Sign in again.')
  }
  await client.query(
    `INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
    [user.id, refresh.hash, refresh.expiresAt],
  )
  return { ...createAccessToken(user), refreshToken: refresh.token }
}

authRouter.get('/google', async(req,res,next)=>{try{
  const {GOOGLE_CLIENT_ID,GOOGLE_REDIRECT_URI}=process.env
  if(!GOOGLE_CLIENT_ID||!process.env.GOOGLE_CLIENT_SECRET||!GOOGLE_REDIRECT_URI) throw new ApiError(503,'google_signin_unavailable','Google sign-in is not configured.')
  const mobileRedirect=String(req.query.redirect_uri||'')
  const configuredMobileRedirect=process.env.MOBILE_OAUTH_REDIRECT_URI||'hypercampus://auth'
  if(mobileRedirect&&mobileRedirect!==configuredMobileRedirect) throw new ApiError(400,'invalid_oauth_redirect','The mobile sign-in redirect is not configured.')
  const googleRedirectUri=process.env.GOOGLE_WEB_REDIRECT_URI||GOOGLE_REDIRECT_URI
  await pool.query('DELETE FROM oauth_states WHERE expires_at<now()')
  await pool.query('DELETE FROM oauth_codes WHERE expires_at<now()')
  const state=randomBytes(32).toString('base64url')
  await pool.query('INSERT INTO oauth_states(state,expires_at) VALUES($1,now()+interval \'10 minutes\')',[state])
  const secure=process.env.NODE_ENV==='production'?'; Secure':''
  res.setHeader('Set-Cookie',`hc_oauth_state=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`)
  if(mobileRedirect) res.append('Set-Cookie',`hc_oauth_redirect=${encodeURIComponent(mobileRedirect)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${secure}`)
  else res.append('Set-Cookie',`hc_oauth_redirect=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`)
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth')
  url.searchParams.set('client_id',GOOGLE_CLIENT_ID);url.searchParams.set('redirect_uri',googleRedirectUri)
  url.searchParams.set('response_type','code');url.searchParams.set('scope','openid email profile');url.searchParams.set('state',state);url.searchParams.set('prompt','select_account')
  res.redirect(302, url.toString())
}catch(e){next(e)}})

authRouter.get('/google/callback',async(req,res)=>{
  const webOrigin=process.env.WEB_APP_ORIGIN||'http://localhost:5174'
  const mobileRedirect=process.env.MOBILE_OAUTH_REDIRECT_URI||'hypercampus://auth'
  const cookies=req.headers.cookie||''
  const encodedMobileCookie=cookies.match(/(?:^|; )hc_oauth_redirect=([^;]+)/)?.[1]
  let mobileCallback=''
  try { const candidate=decodeURIComponent(encodedMobileCookie||''); if(mobileRedirect&&candidate===mobileRedirect) mobileCallback=candidate } catch {}
  const destination=mobileCallback||`${webOrigin}/login`
  const googleRedirectUri=process.env.GOOGLE_WEB_REDIRECT_URI||process.env.GOOGLE_REDIRECT_URI
  try{
    const state=String(req.query.state||'');const cookie=req.headers.cookie?.match(/(?:^|; )hc_oauth_state=([^;]+)/)?.[1]
    const deleted=await pool.query('DELETE FROM oauth_states WHERE state=$1 AND expires_at>now() RETURNING state',[state])
    if(!state||state!==cookie||!deleted.rowCount) throw new Error('Google sign-in verification expired. Try again.')
    const tokenResponse=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({code:String(req.query.code||''),client_id:process.env.GOOGLE_CLIENT_ID,client_secret:process.env.GOOGLE_CLIENT_SECRET,redirect_uri:googleRedirectUri,grant_type:'authorization_code'})})
    const tokenData=await tokenResponse.json();if(!tokenResponse.ok||!tokenData.access_token)throw new Error('Google sign-in could not be completed.')
    const profileResponse=await fetch('https://www.googleapis.com/oauth2/v2/userinfo',{headers:{Authorization:`Bearer ${tokenData.access_token}`}})
    const profile=await profileResponse.json();if(!profileResponse.ok||!profile.email||!profile.verified_email)throw new Error('Google did not return a verified email address.')
    const client=await pool.connect()
    let oauthCode
    try{
      await client.query('BEGIN')
      const found=await client.query('SELECT * FROM users WHERE lower(email)=lower($1) OR google_subject=$2 LIMIT 1',[profile.email,profile.id])
      let user=found.rows[0]
      if(user){if(user.status!=='active')throw new Error('This account is not currently active.');const updated=await client.query(`UPDATE users SET google_subject=$2,name=coalesce(nullif(name,''),$3),updated_at=now() WHERE id=$1 RETURNING *`,[user.id,profile.id,profile.name||profile.email.split('@')[0]]);user=updated.rows[0]}
      else {const inserted=await client.query(`INSERT INTO users(name,email,password_hash,google_subject,profile_picture_url) VALUES($1,$2,$3,$4,$5) RETURNING *`,[profile.name||profile.email.split('@')[0],profile.email,await hashPassword(randomBytes(48).toString('hex')),profile.id,profile.picture||null]);user=inserted.rows[0]}
      oauthCode=randomBytes(32).toString('base64url')
      await client.query('INSERT INTO oauth_codes(code_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'2 minutes\')',[createHash('sha256').update(oauthCode).digest('hex'),user.id])
      await client.query('COMMIT')
    }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
    const secure=process.env.NODE_ENV==='production'?'; Secure':''
    res.setHeader('Set-Cookie',[`hc_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`,`hc_oauth_redirect=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`])
    res.redirect(`${destination}?oauth_code=${encodeURIComponent(oauthCode)}`)
  }catch(e){const secure=process.env.NODE_ENV==='production'?'; Secure':'';res.setHeader('Set-Cookie',[`hc_oauth_state=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`,`hc_oauth_redirect=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`]);res.redirect(`${destination}?oauth_error=${encodeURIComponent(e.message||'Google sign-in failed.')}`)}
})

authRouter.post('/google/exchange',async(req,res,next)=>{const client=await pool.connect();try{
  const code=String(req.body?.code||'');if(code.length<30)throw new ApiError(401,'invalid_oauth_code','Google sign-in code is invalid or expired.')
  await client.query('BEGIN')
  const hash=createHash('sha256').update(code).digest('hex')
  const {rows}=await client.query('DELETE FROM oauth_codes WHERE code_hash=$1 AND expires_at>now() RETURNING user_id',[hash])
  if(!rows[0])throw new ApiError(401,'invalid_oauth_code','Google sign-in code is invalid or expired.')
  const user=(await client.query('SELECT * FROM users WHERE id=$1',[rows[0].user_id])).rows[0]
  const session=await issueSession(client,user)
  await client.query('COMMIT');res.json({user:publicUser(user),...session})
}catch(e){await client.query('ROLLBACK').catch(()=>{});next(e)}finally{client.release()}})

authRouter.post('/register', async (req, res, next) => {
  const client = await pool.connect()
  try {
    const { name, email, studentEmail, campus, admissionNumber, yearOfStudy, course, phoneNumber, idNumber, password } = req.body || {}
    const normalizedName = String(name || '').trim()
    const normalizedEmail = normalizeEmail(email)
    if (normalizedName.length < 2 || normalizedName.length > 120) throw new ApiError(400, 'invalid_name', 'Enter your full name.')
    if (!isValidEmail(normalizedEmail)) throw new ApiError(400, 'invalid_email', 'Enter an email address with a valid domain, such as name@gmail.com.')
    validatePassword(password)
    const year = Number(yearOfStudy)
    if (!Number.isInteger(year) || year < 1 || year > 8) throw new ApiError(400, 'invalid_year', 'Year of study must be between 1 and 8.')
    for (const [field, value] of Object.entries({ campus, admissionNumber, course, phoneNumber, idNumber })) {
      if (typeof value !== 'string' || !value.trim() || value.trim().length > 160) {
        throw new ApiError(400, `invalid_${field}`, `${field} is required.`)
      }
    }
    if (!isValidPhoneNumber(phoneNumber)) throw new ApiError(400, 'invalid_phone_number', 'Enter a phone number with 10 to 14 digits.')
    if (studentEmail && !isValidEmail(normalizeEmail(studentEmail))) {
      throw new ApiError(400, 'invalid_student_email', 'Enter a student email address with a valid domain.')
    }

    const passwordHash = await hashPassword(password)
    await client.query('BEGIN')
    const { rows } = await client.query(
      `INSERT INTO users (name, email, student_email, campus, admission_number, year_of_study, course, phone_number, id_number, password_hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [normalizedName, normalizedEmail, studentEmail ? normalizeEmail(studentEmail) : null,
        campus.trim(), admissionNumber.trim(), year, course.trim(), normalizePhoneNumber(phoneNumber), idNumber.trim(), passwordHash],
    )
    const user = rows[0]
    const session = await issueSession(client, user)
    await client.query('COMMIT')
    res.status(201).json({ user: publicUser(user), ...session })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    next(error)
  } finally { client.release() }
})

authRouter.post('/login', async (req, res, next) => {
  const client = await pool.connect()
  try {
    const identifier = normalizeEmail(req.body?.identifier)
    const password = req.body?.password
    if (!identifier || typeof password !== 'string') throw new ApiError(400, 'missing_credentials', 'Enter your email and password.')
    const { rows } = await client.query(
      `SELECT * FROM users WHERE email = $1 OR student_email = $1 LIMIT 1`, [identifier],
    )
    const user = rows[0]
    if (!user || !(await verifyPassword(password, user.password_hash))) {
      throw new ApiError(401, 'invalid_credentials', 'Incorrect email or password.')
    }
    if (user.status !== 'active') throw new ApiError(403, 'account_unavailable', 'This account is not currently active.')
    await client.query('BEGIN')
    const session = await issueSession(client, user)
    await client.query('COMMIT')
    res.json({ user: publicUser(user), ...session })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    next(error)
  } finally { client.release() }
})

authRouter.post('/refresh', async (req, res, next) => {
  const client = await pool.connect()
  try {
    const rawToken = req.body?.refreshToken
    if (typeof rawToken !== 'string' || rawToken.length < 40) throw new ApiError(401, 'invalid_refresh_token', 'Your session expired. Sign in again.')
    const hash = hashRefreshToken(rawToken)
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT u.*, rt.token_hash FROM refresh_tokens rt JOIN users u ON u.id = rt.user_id
       WHERE rt.token_hash = $1 AND rt.revoked_at IS NULL AND rt.expires_at > now() FOR UPDATE OF rt`, [hash],
    )
    const user = rows[0]
    if (!user || user.status !== 'active') throw new ApiError(401, 'invalid_refresh_token', 'Your session expired. Sign in again.')
    const session = await issueSession(client, user, hash)
    await client.query('COMMIT')
    res.json({ user: publicUser(user), ...session })
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    next(error)
  } finally { client.release() }
})

authRouter.post('/logout', async (req, res, next) => {
  try {
    const token = req.body?.refreshToken
    if (typeof token === 'string') {
      await pool.query('UPDATE refresh_tokens SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL', [hashRefreshToken(token)])
    }
    res.status(204).end()
  } catch (error) { next(error) }
})
