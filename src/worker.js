import { randomUUID } from 'node:crypto'
import { pool } from './db.js'
import { extractText, chunkText } from './extract.js'
import { embedTexts, warmEmbeddingModel } from './embeddings.js'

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
  console.log('Ingestion started:', { fileId: job.id, fileType: job.file_type, byteSize: job.byte_size })
  const buffer = job.content
  if (!buffer?.length) throw new Error('Uploaded file content is missing')
  const text = await extractText(buffer, job.file_type, job.original_filename)
  const chunks = chunkText(text)
  if (!chunks.length) throw new Error('No extractable text found')
  console.log('Ingestion extracted text:', { fileId: job.id, characters: text.length, chunks: chunks.length })
  const client = await pool.connect()
  try {
    await client.query('DELETE FROM chunks WHERE file_id=$1', [job.id])
    const batchSize = 8
    for (let offset = 0; offset < chunks.length; offset += batchSize) {
      const batch = chunks.slice(offset, offset + batchSize)
      const embeddings = await embedTexts(batch, 'retrieval.passage')
      const values = []
      const tuples = batch.map((content, index) => {
        const first = values.length + 1
        values.push(
          randomUUID(), job.id, job.unit_id, job.uploader_id, content,
          `[${embeddings[index].join(',')}]`, `chunk ${offset + index + 1}`,
        )
        return `($${first},$${first + 1},$${first + 2},$${first + 3},$${first + 4},$${first + 5}::vector,$${first + 6})`
      })
      const jobIdParameter = values.length + 1
      const countParameter = values.length + 2
      await client.query(
        `WITH inserted AS (
           INSERT INTO chunks (id,file_id,unit_id,owner_id,content,embedding,source_location)
           VALUES ${tuples.join(',')}
           RETURNING id
         )
         UPDATE ingestion_jobs SET updated_at=now()
         WHERE id=$${jobIdParameter} AND (SELECT count(*) FROM inserted)=$${countParameter}`,
        [...values, job.job_id, batch.length],
      )
      if (offset === 0 || offset + batchSize >= chunks.length || offset % (batchSize * 20) === 0) {
        console.log('Ingestion embedding progress:', { fileId: job.id, embedded: Math.min(offset + batch.length, chunks.length), total: chunks.length })
      }
    }
    await client.query('BEGIN')
    await client.query(`UPDATE files SET ingestion_status='ready', failure_reason=NULL WHERE id=$1`, [job.id])
    await client.query(`UPDATE ingestion_jobs SET status='ready', updated_at=now() WHERE id=$1`, [job.job_id])
    await client.query('COMMIT')
    console.log('Ingestion completed:', { fileId: job.id, chunks: chunks.length })
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error } finally { client.release() }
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
void warmEmbeddingModel()
  .then(() => console.log('Local embedding model ready'))
  .catch((error) => console.error('Local embedding model prewarm failed:', error.message))
processQueue()

export function stopWorker() {
  stopped = true
  clearInterval(timer)
}
