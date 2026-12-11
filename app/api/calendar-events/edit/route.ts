import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { canAccessBranch, getUserFromRequest, isAdminOrOwner } from "@/lib/auth";
import { hasCompleteReservationContact, sendVerifiedReservationDirectorTalk } from "@/lib/reservation-director-talk";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";

export async function POST(req: Request) {
  let connection: PoolConnection | undefined;
  try {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ success: false, message: "로그인이 필요합니다." }, { status: 401 });
    const body = await req.json();

    const {
      event_id,
      customer_name,
      phone,
      start_datetime,
      event_type,
      status,
      memo,
    } = body;

    if (!event_id) {
      return NextResponse.json({
        success: false,
        message: "예약 ID가 없습니다.",
      });
    }

    const { title } = body;
    const cleanDatetime = String(start_datetime || "").replace("T", " ").slice(0, 19);
    const truncMemo = String(memo || "").slice(0, 500);
    connection = await pool.getConnection();
    const [events] = await connection.query<RowDataPacket[]>(
      "SELECT branch_name, source_type, source_id FROM calendar_events WHERE event_id = ?",
      [event_id]
    );
    const event = events[0];
    if (!event) return NextResponse.json({ success: false, message: "예약을 찾을 수 없습니다." }, { status: 404 });
    if (!event.branch_name || !canAccessBranch(user.role, user.branch_name, event.branch_name)) {
      return NextResponse.json({ success: false, message: "이 지점의 예약을 수정할 권한이 없습니다." }, { status: 403 });
    }

    await connection.beginTransaction();
    let reservationProduct: string | undefined;
    if (["NAVER_RESERVATION", "HOMEPAGE_RESERVATION"].includes(event.source_type) && event.source_id) {
      const sourceId = String(event.source_id);
      const [reservations] = await connection.query<RowDataPacket[]>(
        `SELECT reservation_id, reservation_product FROM naver_reservations
         WHERE branch_name = ? AND (
           source_email_id = ?
           OR LOCATE(CONCAT(CHAR(10), '예약번호:', ?, CHAR(10)), CONCAT(CHAR(10), REPLACE(memo, CHAR(13), ''), CHAR(10))) > 0
           OR (CAST(reservation_id AS CHAR) = ? AND memo LIKE '%예약번호:-%' AND source_email_id IS NOT NULL)
         )
         LIMIT 2 FOR UPDATE`,
        [event.branch_name, sourceId, sourceId, sourceId]
      );
      if (reservations.length !== 1) {
        await connection.rollback();
        return NextResponse.json({ success: false, message: "연결된 원본 예약을 하나로 확인할 수 없습니다. 예약 목록에서 수정해주세요." }, { status: 409 });
      }
      reservationProduct = reservations[0].reservation_product?.trim();
      await connection.query(
        "UPDATE naver_reservations SET customer_name = ?, phone = ?, status = ? WHERE reservation_id = ?",
        [customer_name || "", String(phone || "").replace(/\D/g, ""), status || "예약접수", reservations[0].reservation_id]
      );
    } else if (event.source_id) {
      await connection.query(
        "UPDATE naver_reservations SET status = ?, memo = ?, phone = ? WHERE source_email_id = ? AND branch_name = ?",
        [status || "예약접수", truncMemo, phone || "", event.source_id, event.branch_name]
      );
    }

    const [lockedEvents] = await connection.query<RowDataPacket[]>(
      "SELECT branch_name, customer_name, phone, title FROM calendar_events WHERE event_id = ? FOR UPDATE",
      [event_id]
    );
    const previous = lockedEvents[0];
    if (!previous || previous.branch_name !== event.branch_name) {
      await connection.rollback();
      return NextResponse.json({ success: false, message: "예약이 변경되었습니다. 다시 열어주세요." }, { status: 409 });
    }
    const shouldSendTalk = isAdminOrOwner(user.role)
      && ["NAVER_RESERVATION", "KAKAO_RESERVATION", "HOMEPAGE_RESERVATION"].includes(event.source_type)
      && ["예약접수", "예약확정"].includes(status)
      && !hasCompleteReservationContact(previous.customer_name, previous.phone)
      && hasCompleteReservationContact(customer_name, phone);

    await connection.query(
      `UPDATE calendar_events
       SET customer_name = ?, phone = ?, start_datetime = ?, event_type = ?, title = ?, status = ?, memo = ?
       WHERE event_id = ?`,
      [customer_name || "", phone || "", cleanDatetime, event_type || "예약", title || "", status || "예약접수", truncMemo, event_id]
    );

    await connection.commit();

    const directorTalk = shouldSendTalk
      ? await sendVerifiedReservationDirectorTalk(connection, {
          branch: event.branch_name,
          date: cleanDatetime.slice(0, 10),
          time: cleanDatetime.slice(11, 16),
          customerName: customer_name.trim(),
          customerPhone: String(phone).replace(/\D/g, "").replace(/^(010)(\d{4})(\d{4})$/, "$1-$2-$3"),
          product: reservationProduct || String(previous.title ?? "").match(/\s+\[(.*)\]\s*$/)?.[1]?.trim() || "상품 정보 없음",
          status,
        })
      : null;

    return NextResponse.json({
      success: true,
      message: "예약 상태가 수정되었습니다.",
      director_talk: directorTalk,
    });
  } catch (error) {
    await connection?.rollback().catch((rollbackError) => console.error(rollbackError));
    console.error(error);

    return NextResponse.json({
      success: false,
      message: "예약 수정 실패",
    });
  } finally {
    connection?.release();
  }
}
