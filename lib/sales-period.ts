type SalesPeriod = "today" | "yesterday" | "week" | "lastWeek" | "month";

export function getKoreanSalesRange(period: SalesPeriod, now = Date.now()) {
  const koreanDate = new Date(now + 9 * 60 * 60 * 1000);
  const today = koreanDate.toISOString().slice(0, 10);
  if (period === "today") return { start: today, end: today };
  if (period === "month") return { start: `${today.slice(0, 7)}-01`, end: today };
  if (period === "yesterday") {
    koreanDate.setUTCDate(koreanDate.getUTCDate() - 1);
    const yesterday = koreanDate.toISOString().slice(0, 10);
    return { start: yesterday, end: yesterday };
  }

  const daysSinceMonday = (koreanDate.getUTCDay() + 6) % 7;
  koreanDate.setUTCDate(koreanDate.getUTCDate() - daysSinceMonday);
  if (period === "week") return { start: koreanDate.toISOString().slice(0, 10), end: today };

  koreanDate.setUTCDate(koreanDate.getUTCDate() - 1);
  const end = koreanDate.toISOString().slice(0, 10);
  koreanDate.setUTCDate(koreanDate.getUTCDate() - 6);
  return { start: koreanDate.toISOString().slice(0, 10), end };
}
