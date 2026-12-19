import 'dotenv/config'
import { pool } from '../src/db.js'

const email = String(process.argv[2] || '').trim().toLowerCase()
if (!email) {
  console.error('Usage: npm run db:set-admin -- user@example.com')
  process.exitCode = 1
} else {
  try {
    const { rows } = await pool.query(`UPDATE users SET role='admin',moderator_scope=NULL,updated_at=now() WHERE lower(email)=lower($1) RETURNING id,email,role`, [email])
    if (!rows[0]) throw new Error(`No account found for ${email}`)
    console.log(`Granted administrator role to ${rows[0].email}`)
  } finally { await pool.end() }
}
