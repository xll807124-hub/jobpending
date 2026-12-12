/** Keep only digits, hyphen, and k/K (normalized to lowercase k). */
export function sanitizeSalaryInput(value) {
  return String(value ?? '').replace(/[^0-9kK-]/g, '').replace(/K/g, 'k')
}

export function isValidSalaryInput(value) {
  const text = String(value ?? '').trim()
  return !text || /^[0-9k-]+$/.test(text)
}
