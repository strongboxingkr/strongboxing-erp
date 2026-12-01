const koreanTodaySql = "DATE(UTC_TIMESTAMP() + INTERVAL 9 HOUR)";

export const VALID_COUNT_PASS_SQL = `pass_type = 'COUNT' AND status = 'ACTIVE'
  AND (start_date IS NULL OR start_date < DATE_ADD(${koreanTodaySql}, INTERVAL 1 DAY))
  AND end_date >= ${koreanTodaySql}`;
