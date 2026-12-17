export function calendarSession(moodle) {
  return { moodle, cache: { months: [], assignments: {}, taskDetails: {} }, lastCheck: 0 };
}

export function payload(session) {
  return { ...session.cache, refresh: session.lastCheck ? { status: 'ok', checkedAt: session.lastCheck } : null };
}

function timestampMonths(months, saved, checkedAt) {
  const previous = new Map(saved.map(month => [month.month, month]));
  return months.map(month => {
    const existing = previous.get(month.month);
    return existing && JSON.stringify(existing.events) === JSON.stringify(month.events)
      ? existing : { ...month, updatedAt: checkedAt };
  });
}

// Preview and full reads share one Moodle request. Only complete results advance freshness.
export function sync(session, automatic, preview = false) {
  const result = () => preview ? Promise.race([session.preview, session.running]) : session.running;
  if (session.running) return result();
  const freshness = automatic ? 10 * 60 * 1000 : 15000;
  if (session.lastCheck && Date.now() - session.lastCheck < freshness) return Promise.resolve(payload(session));

  const saved = session.cache;
  const first = Promise.withResolvers();
  function onCalendar(months) {
    if (!months.some(month => month.events.some(event => event.assignmentId))) return;
    first.resolve({
      ...saved, months: timestampMonths(months, saved.months, Date.now()),
      refresh: { status: 'preview' }
    });
  }

  session.running = session.moodle.snapshot(saved.assignments, saved.taskDetails, onCalendar).then(next => {
    const checkedAt = Date.now();
    session.cache = { ...next, months: timestampMonths(next.months, saved.months, checkedAt) };
    session.lastCheck = checkedAt;
    return payload(session);
  }).finally(() => {
    session.running = undefined;
    session.preview = undefined;
  });
  session.preview = first.promise;
  return result();
}
