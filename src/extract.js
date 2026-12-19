import { OfficeParser } from 'officeparser'
import Tesseract from 'tesseract.js'
import { fileURLToPath } from 'node:url'

const languagePath = process.env.TESSDATA_PATH || fileURLToPath(new URL('../tessdata/', import.meta.url))

export async function extractText(buffer, fileType, filename) {
  if (fileType === 'pdf' || fileType === 'docx' || fileType === 'pptx') {
    const ast = await OfficeParser.parseOffice(buffer)
    return (await ast.to('text')).value
  }

  if (fileType === 'image') {
    const { data } = await Tesseract.recognize(buffer, 'eng', { langPath: languagePath, gzip: false })
    return data.text
  }

  throw new Error(`Unsupported file type: ${fileType}`)
}

// Simple fixed-size chunking with overlap
export function chunkText(text, chunkSize = 800, overlap = 100) {
  const chunks = []
  let start = 0
  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length)
    const chunk = text.slice(start, end).trim()
    if (chunk.length > 20) chunks.push(chunk)
    start += chunkSize - overlap
  }
  return chunks
}
