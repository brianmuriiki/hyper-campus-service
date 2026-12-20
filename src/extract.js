import { OfficeParser } from 'officeparser'
import Tesseract from 'tesseract.js'
import { fileURLToPath } from 'node:url'

const languagePath = process.env.TESSDATA_PATH || fileURLToPath(new URL('../tessdata/', import.meta.url))

export async function extractText(buffer, fileType, filename) {
  if (fileType === 'pdf' || fileType === 'docx' || fileType === 'pptx') {
    const ast = await OfficeParser.parseOffice(buffer)
    const text = (await ast.to('text')).value
    // Scanned PDFs have no selectable text. OfficeParser only OCRs PDF page
    // images when both options are enabled, so retry this specific case with
    // the Tesseract data shipped in the API image.
    if (fileType === 'pdf' && text.trim().length < 40) {
      const ocrAst = await OfficeParser.parseOffice(buffer, {
        extractAttachments: true,
        ocr: true,
        ocrConfig: {
          langPath: languagePath,
          gzip: false,
          timeout: { workerLoad: 60_000, recognition: 45_000, autoTerminate: 10_000 },
        },
      })
      const ocrText = (await ocrAst.to('text')).value
      if (ocrText.trim().length > text.trim().length) return ocrText
    }
    return text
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
