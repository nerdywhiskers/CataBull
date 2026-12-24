// Shared by the pipeline and metrics. One tracker row is one opportunity,
// even when several rounds happened on the same date.
export function journeyOf(app, status = app.statusNormalized) {
  const events = app.eventTimeline || [];
  const first = events.findIndex(e => e.event === 'interview');
  const interviewed = first >= 0 || status === 'interview';
  const offered = status === 'offer' || events.some((e, i) => e.event === 'offer' && i > first);
  const closed = status === 'rejected' || offered;
  const outcome = offered ? 'offered' : status === 'rejected' ? 'rejected'
    : ['applied', 'responded', 'interview'].includes(status) ? 'open' : 'other';
  const last = events.filter(e => e.event === 'interview').at(-1);
  return { interviewed, outcome, past: closed || outcome === 'other', date: last?.date || '' };
}