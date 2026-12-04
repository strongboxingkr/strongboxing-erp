import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { VALID_COUNT_PASS_SQL } from "@/lib/count-pass-alerts";
import { getUserFromRequest, isAdminOrOwner } from "@/lib/auth";

const syncedSources = new Set(["NAVER_RESERVATION", "KAKAO_RESERVATION", "HOMEPAGE_RESERVATION"]);
const reservationKey = (branch: string, id: string | number) => JSON.stringify([branch, String(id)]);

export async function GET(req: Request) {
  try {
    const user = await getUserFromRequest(req);

    if (!user) return NextResponse.json({ success: false, message: "로그인이 필요합니다." }, { status: 401 });


    const branchFilter = !isAdminOrOwner(user.role)
      ? " AND branch_name = ? "
      : "";

    const params = !isAdminOrOwner(user.role) ? [user.branch_name] : [];

    const [reservations]: any = await pool.query(
      `
      SELECT *
      FROM naver_reservations
      WHERE reservation_date = CURDATE()
      AND status IN ('예약접수', '예약확정')
      ${branchFilter}
      ORDER BY reservation_id DESC
      `,
      params
    );

    const linkedReservations = new Set<string>();
    for (const reservation of reservations) {
      const number = String(reservation.memo ?? "").match(/^예약번호:\s*([^\r\n]+)/m)?.[1]?.trim();
      const identifiers = number && number !== "-"
        ? [number, reservation.source_email_id]
        : [reservation.reservation_id, reservation.source_email_id];
      for (const id of identifiers) {
        if (id) linkedReservations.add(reservationKey(reservation.branch_name, id));
      }
    }
    const isCalendarOnly = (event: { origin_type: string; source_id: string; branch_name: string }) =>
      !syncedSources.has(event.origin_type) || !linkedReservations.has(reservationKey(event.branch_name, event.source_id));

    const calendarBranchFilter = !isAdminOrOwner(user.role)
      ? " AND branch_name = ? "
      : "";

    const [calendarEvents]: any = await pool.query(
      `
      SELECT
        event_id,
        branch_name,
        customer_name,
        phone,
        DATE(start_datetime) AS reservation_date,
        TIME_FORMAT(start_datetime, '%H:%i') AS reservation_time,
        event_type AS source_type,
        source_type AS origin_type,
        source_id,
        status,
        memo,
        created_at
      FROM calendar_events
      WHERE DATE(start_datetime) = CURDATE()
      AND status != '취소'
      ${calendarBranchFilter}
      ORDER BY event_id DESC
      `,
      !isAdminOrOwner(user.role) ? [user.branch_name] : []
    );

    const [newCalendarEvents]: any = await pool.query(
      `
      SELECT
        event_id,
        branch_name,
        customer_name,
        phone,
        DATE(start_datetime) AS reservation_date,
        TIME_FORMAT(start_datetime, '%H:%i') AS reservation_time,
        event_type AS source_type,
        source_type AS origin_type,
        source_id,
        status,
        created_at
      FROM calendar_events
      WHERE created_at >= NOW() - INTERVAL 1 MINUTE
      AND status != '취소'
      ${calendarBranchFilter}
      ORDER BY event_id DESC
      LIMIT 5
      `,
      !isAdminOrOwner(user.role) ? [user.branch_name] : []
    );

    const [members]: any = await pool.query(
      `
      SELECT *
      FROM members
      WHERE status = 'ACTIVE'
      AND (
        (COALESCE(pass_type, '') <> 'COUNT' AND end_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY))
        OR (${VALID_COUNT_PASS_SQL} AND (remaining_count <= 3 OR end_date <= DATE_ADD(CURDATE(), INTERVAL 7 DAY)))
      )
      ${branchFilter}
      ORDER BY end_date ASC
      `,
      params
    );

    const [crm]: any = await pool.query(
      `
      SELECT *
      FROM crm_leads
      WHERE next_contact_date <= CURDATE()
      AND status IN ('상담중', '방문예약', '재연락필요', '보류')
      ${branchFilter}
      ORDER BY next_contact_date ASC
      `,
      params
    );

    const [notices]: any = await pool.query(
      isAdminOrOwner(user.role)
        ? `
          SELECT *
          FROM notices
          WHERE use_yn = 'Y'
          ORDER BY notice_id DESC
          LIMIT 5
        `
        : `
          SELECT *
          FROM notices
          WHERE use_yn = 'Y'
          AND (branch_name = '전체' OR branch_name = ?)
          ORDER BY notice_id DESC
          LIMIT 5
        `,
      isAdminOrOwner(user.role) ? [] : [user.branch_name]
    );

    return NextResponse.json({
      success: true,
      reservations,
      calendarEvents: calendarEvents.filter(isCalendarOnly),
      newCalendarEvents: newCalendarEvents.filter(isCalendarOnly),
      members,
      crm,
      notices,
    });
  } catch (error) {
    return NextResponse.json({
      success: false,
      message: "알림센터 조회 실패",
      error,
    });
  }
}
