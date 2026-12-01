import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2/promise";
import pool from "@/lib/db";
import { KOREAN_TODAY_SQL as today, VALID_COUNT_PASS_SQL } from "@/lib/count-pass-alerts";
import { getUserFromRequest, canAccessBranch, isAdminOrOwner } from "@/lib/auth";

export async function GET(req: Request) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { searchParams } = new URL(req.url);
    const requestedBranch = searchParams.get("branch_name");
    const days = Math.min(Math.max(parseInt(searchParams.get("days") ?? "3", 10) || 0, 0), 60);
    const countThreshold = Math.min(Math.max(parseInt(searchParams.get("count_threshold") ?? "3", 10) || 0, 0), 20);
    const history = searchParams.get("history") ?? "30";
    if (!["7", "30", "all"].includes(history)) return NextResponse.json({ error: "조회 기간이 올바르지 않습니다." }, { status: 400 });

    if (requestedBranch && !canAccessBranch(user.role, user.branch_name, requestedBranch)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const branch = isAdminOrOwner(user.role) ? requestedBranch : user.branch_name;
    if (!isAdminOrOwner(user.role) && !branch) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const branchFilter = branch ? "AND branch_name = ?" : "";
    const params = branch ? [branch] : [];

    const activeQuery = pool.query<RowDataPacket[]>(`
      SELECT
        member_id,
        branch_name,
        name,
        phone,
        pass_type,
        remaining_count,
        end_date,
        status,
        product_name,
        CASE
          WHEN pass_type = 'PERIOD' AND DATE(end_date) = ${today} THEN '오늘 만료'
          WHEN pass_type = 'PERIOD' THEN CONCAT('만료 예정 (', DATEDIFF(DATE(end_date), ${today}), '일)')
          WHEN pass_type = 'COUNT' AND remaining_count > 0 THEN CONCAT('횟수 부족 (', remaining_count, '회)')
          ELSE NULL
        END AS alert_type
      FROM members
      WHERE status = 'ACTIVE'
      AND (
        (pass_type = 'PERIOD' AND (start_date IS NULL OR start_date < DATE_ADD(${today}, INTERVAL 1 DAY))
          AND DATE(end_date) BETWEEN ${today} AND DATE_ADD(${today}, INTERVAL ${days} DAY))
        OR (${VALID_COUNT_PASS_SQL} AND remaining_count > 0 AND remaining_count <= ${countThreshold})
      )
      ${branchFilter}
      ORDER BY pass_type = 'PERIOD' DESC, end_date ASC, remaining_count ASC
    `, params);
    const historyQuery = pool.query<RowDataPacket[]>(`
      SELECT member_id, branch_name, name, phone, pass_type, remaining_count, end_date, status, product_name,
             CASE WHEN exhausted_on IS NOT NULL OR expired_on IS NULL THEN '횟수 소진' ELSE '기간 만료' END AS alert_type,
             COALESCE(exhausted_on, expired_on) AS history_date
      FROM (
        SELECT m.member_id, m.branch_name, m.name, m.phone, m.pass_type, m.remaining_count, m.end_date, m.status, m.product_name,
               CASE WHEN m.end_date < ${today} THEN DATE(m.end_date) END AS expired_on,
               CASE WHEN m.pass_type = 'COUNT' AND m.remaining_count = 0 THEN (
                 SELECT DATE(MAX(a.checkin_time)) FROM attendance a
                 WHERE a.member_id = m.member_id AND a.result = 'SUCCESS'
                   AND a.used_count > 0 AND a.remaining_count_after = 0
                   AND (m.start_date IS NULL OR a.checkin_time >= m.start_date)
                   AND (m.end_date IS NULL OR a.checkin_time < DATE_ADD(m.end_date, INTERVAL 1 DAY))
                   AND a.checkin_time < DATE_ADD(${today}, INTERVAL 1 DAY)
               ) END AS exhausted_on
        FROM members m
        WHERE m.status IN ('ACTIVE', 'EXPIRED') AND m.pass_type IN ('PERIOD', 'COUNT')
          AND (m.start_date IS NULL OR m.start_date < DATE_ADD(${today}, INTERVAL 1 DAY))
          AND (m.end_date < ${today} OR (m.pass_type = 'COUNT' AND m.remaining_count = 0))
          ${branchFilter}
      ) AS history
      ${history === "all" ? "" : "WHERE COALESCE(exhausted_on, expired_on) >= DATE_SUB(" + today + ", INTERVAL ? DAY)"}
      ORDER BY history_date DESC, member_id DESC
    `, history === "all" ? params : [...params, Number(history) - 1]);
    const [[activeRows], [historyRows]] = await Promise.all([activeQuery, historyQuery]);
    return NextResponse.json({ success: true, rows: [...activeRows, ...historyRows] });
  } catch (error) {
    console.error(error);
    return NextResponse.json({ success: false, message: "조회 실패", error });
  }
}
