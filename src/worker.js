import { randomUUID } from 'node:crypto'
import { GetObjectCommand } from '@aws-sdk/client-s3'
import { pool } from './db.js'
import { s3, storageBucket } from './storage.js'
import { extractText, chunkText } from './extract.js'
import { embedTexts } from './embeddings.js'

let stopped = false
let active = false

async function claimJob() {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const { rows } = await client.query(
      `SELECT j.id AS job_id, f.* FROM ingestion_jobs j JOIN files f ON f.id = j.file_id
       WHERE j.status = 'queued' OR (j.status = 'processing' AND j.updated_at < now() - interval '10 minutes')
       ORDER BY j.created_at LIMIT 1 FOR UPDATE OF j SKIP LOCKED`,
    )
    if (!rows[0]) { await client.query('COMMIT'); return null }
    await client.query(`UPDATE ingestion_jobs SET status='processing', attempts=attempts+1, updated_at=now() WHERE id=$1`, [rows[0].job_id])
    await client.query(`UPDATE files SET ingestion_status='processing', failure_reason=NULL WHERE id=$1`, [rows[0].id])
    await client.query('COMMIT')
    return rows[0]
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

async function runJob(job) {
  const object = await s3.send(new GetObjectCommand({ Bucket: storageBucket, Key: job.storage_key }))
  const buffer = Buffer.from(await object.Body.transformToByteArray())
  const text = await extractText(buffer, job.file_type, job.original_filename)
  const chunks = chunkText(text)
  if (!chunks.length) throw new Error('No extractable text found')
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('DELETE FROM chunks WHERE file_id=$1', [job.id])
    for (let offset = 0; offset < chunks.length; offset += 32) {
      const batch = chunks.slice(offset, offset + 32)
      const embeddings = await embedTexts(batch, 'retrieval.passage')
      for (let i = 0; i < batch.length; i++) {
        const vector = `[${embeddings[i].join(',')}]`
        await client.query(
          `INSERT INTO chunks (id,file_id,unit_id,owner_id,content,embedding,source_location)
           VALUES ($1,$2,$3,$4,$5,$6::vector,$7)`,
          [randomUUID(), job.id, job.unit_id, job.uploader_id, batch[i], vector, `chunk ${offset + i + 1}`],
        )
      }
    }
    await client.query(`UPDATE files SET ingestion_status='ready', failure_reason=NULL WHERE id=$1`, [job.id])
    await client.query(`UPDATE ingestion_jobs SET status='ready', updated_at=now() WHERE id=$1`, [job.job_id])
    await client.query('COMMIT')
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

async function processQueue() {
  if (active || stopped) return
  active = true
  try {
    while (!stopped) {
      const job = await claimJob()
      if (!job) break
      try { await runJob(job) }
      catch (error) {
        console.error('Ingestion job failed:', job.id, error)
        const retry = Number(job.attempts) < 3
        await pool.query(
          `UPDATE files SET ingestion_status=$2, failure_reason=$3 WHERE id=$1`,
          [job.id, retry ? 'pending' : 'failed', String(error.message).slice(0, 200)],
        )
        await pool.query(
          `UPDATE ingestion_jobs SET status=$2, last_error=$3, updated_at=now() WHERE id=$1`,
          [job.job_id, retry ? 'queued' : 'failed', String(error.message).slice(0, 500)],
        )
      }
    }
  } catch (error) { console.error('Ingestion queue error:', error) }
  finally { active = false }
}

const timer = setInterval(processQueue, 2000)
timer.unref()
processQueue()

export function stopWorker() {
  stopped = true
  clearInterval(timer)
}
