import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { canAccessBranch, getUserFromRequest } from "@/lib/auth";

export async function POST(req: Request) {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ success: false, message: "로그인이 필요합니다." }, { status: 401 });
    const body = await req.json();

    const {
      branch_name,
      event_type,
      title,
      customer_name,
      phone,
      start_datetime,
      memo,
      status,
    } = body;

    if (!branch_name || !start_datetime) {
      return NextResponse.json({
        success: false,
        message: "지점과 예약일시는 필수입니다.",
      });
    }

    if (!canAccessBranch(user.role, user.branch_name, branch_name)) {
      return NextResponse.json({ success: false, message: "해당 지점 예약을 등록할 권한이 없습니다." }, { status: 403 });
    }

    await pool.query(
      `
      INSERT INTO calendar_events
      (
        branch_name,
        event_type,
        title,
        customer_name,
        phone,
        start_datetime,
        end_datetime,
        memo,
        status,
        source_type,
        source_id
      )
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)
      `,
      [
        branch_name,
        event_type || "전화문의",
        title || `${event_type || "전화문의"} 예약`,
        customer_name || "",
        phone || "",
        start_datetime,
        memo || "",
        status || "예약접수",
        event_type || "전화문의",
        `MANUAL-${Date.now()}`,
      ]
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error(error);

    return NextResponse.json({
      success: false,
      message: "예약 등록 실패",
      error,
    });
  }
}
