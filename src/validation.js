const EMAIL_PATTERN = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?\.)+[A-Z]{2,63}$/i
const PHONE_CHARACTERS = /^[+\d\s().-]+$/

export function isValidEmail(value) {
  if (typeof value !== 'string') return false
  const email = value.trim()
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return false
  const [localPart, domain] = email.split('@')
  return localPart.length <= 64
    && !localPart.startsWith('.')
    && !localPart.endsWith('.')
    && !localPart.includes('..')
    && domain.split('.').every((label) => label.length <= 63)
}

export function isValidPhoneNumber(value) {
  if (typeof value !== 'string' || !PHONE_CHARACTERS.test(value.trim())) return false
  const phone = value.trim()
  if ((phone.match(/\+/g)?.length || 0) > 1 || (phone.includes('+') && !phone.startsWith('+'))) return false
  const digits = value.replace(/\D/g, '')
  return digits.length >= 10 && digits.length <= 14
}

export function normalizePhoneNumber(value) {
  return value.trim().replace(/[\s().-]/g, '')
}
