import 'dotenv/config'
import { resolve } from 'node:path'
import { env, pipeline } from '@huggingface/transformers'

const MODEL_ID = process.env.LOCAL_EMBEDDING_MODEL || 'Xenova/bge-base-en-v1.5'
const MODEL_DTYPE = process.env.LOCAL_EMBEDDING_DTYPE || 'q8'
const DIMENSIONS = 768
const QUERY_INSTRUCTION = 'Represent this sentence for searching relevant passages: '
env.cacheDir = resolve(process.cwd(), process.env.LOCAL_EMBEDDING_CACHE || '.cache/models')

let extractorPromise

async function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', MODEL_ID, { dtype: MODEL_DTYPE })
      .catch((error) => {
        extractorPromise = undefined
        throw error
      })
  }
  return extractorPromise
}

export async function warmEmbeddingModel() {
  await getExtractor()
}

export async function embedTexts(texts, taskType = 'retrieval.passage') {
  if (!Array.isArray(texts) || texts.some((text) => typeof text !== 'string')) {
    throw new TypeError('Embedding input must be an array of strings')
  }
  if (!texts.length) return []

  const inputs = taskType === 'retrieval.query'
    ? texts.map((text) => `${QUERY_INSTRUCTION}${text}`)
    : texts
  const output = await (await getExtractor())(inputs, { pooling: 'mean', normalize: true })
  const embeddings = output.tolist()

  if (!Array.isArray(embeddings) || embeddings.length !== texts.length || embeddings.some((vector) =>
    !Array.isArray(vector) || vector.length !== DIMENSIONS || vector.some((value) => !Number.isFinite(value)))) {
    throw new Error(`Local embedding model must return ${DIMENSIONS} finite values per input`)
  }

  return embeddings
}
