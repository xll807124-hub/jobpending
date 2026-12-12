/** Dates with an existing plan or an available job follow-up, including completed items. */
export function collectPlanMarkedDates({ actions = [], historyDates = [], retainedActions = [], localPlans = [], cloudPlans = [], selectedDayPlans = [] } = {}) {
  const dates = [
    ...historyDates,
    ...actions.map(item => item.due_on),
    ...retainedActions.map(item => item.due_on),
    ...localPlans.map(item => item.date),
    ...cloudPlans.map(item => item.date),
    ...selectedDayPlans.map(item => item.date),
  ]
  return [...new Set(dates.filter(day => /^\d{4}-\d{2}-\d{2}$/.test(day || '')))]
}
