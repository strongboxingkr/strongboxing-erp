export const KOREAN_TODAY_SQL = "DATE(UTC_TIMESTAMP() + INTERVAL 9 HOUR)";

export const VALID_COUNT_PASS_SQL = `pass_type = 'COUNT' AND status = 'ACTIVE'
  AND (start_date IS NULL OR start_date < DATE_ADD(${KOREAN_TODAY_SQL}, INTERVAL 1 DAY))
  AND end_date >= ${KOREAN_TODAY_SQL}`;
