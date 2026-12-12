/** The month grid starts on Monday and fits the API's inclusive 42-day limit. */
export function actionCalendarRange(month) {
  const first = new Date(`${month}-01T12:00:00`)
  first.setDate(first.getDate() - (first.getDay() + 6) % 7)
  const last = new Date(first)
  last.setDate(first.getDate() + 41)
  const format = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  return { from: format(first), to: format(last) }
}
