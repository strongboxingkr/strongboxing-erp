export function nextRenewalStart(endDate: string | null | undefined, today: string) {
  const end = endDate?.slice(0, 10);
  if (!end || end < today) return today;
  const next = new Date(end);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}
