import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { getUserFromRequest, canAccessBranch } from "@/lib/auth";
import { canManageBranch } from "@/lib/erp-session";
import { activateScheduledMembership, kstToday } from "@/lib/membership-ops";

export async function GET(req: Request) {
  const user = await getUserFromRequest(req);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { searchParams } = new URL(req.url);
    const member_id = searchParams.get("member_id");
    if (!member_id) return NextResponse.json({ success: false, message: "member_id 없음" });

    const [rows]: any = await pool.query(
      `SELECT member_id, name, phone, phone_last4, branch_name, product_name, pass_type,
              start_date, end_date, remaining_count, weekly_limit, checkin_code,
              has_uniform, has_locker, locker_no, status, memo,
              member_no, gender, birth_date, join_date, emergency_contact, address, staff_name,
              attendance_sms_enabled, checkin_sms_enabled, checkout_sms_enabled,
              (SELECT l.end_date FROM lockers l
               WHERE l.branch_name = m.branch_name AND l.member_id = m.member_id
               ORDER BY l.locker_id DESC LIMIT 1) AS locker_end_date
       FROM members m WHERE member_id = ? LIMIT 1`,
      [member_id]
    );

    if (rows.length === 0) return NextResponse.json({ success: false, message: "회원 없음" });

    if (!canAccessBranch(user.role, user.branch_name, rows[0].branch_name)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const today = kstToday();
    const [due]: any = await pool.query(
      "SELECT 1 FROM payments WHERE member_id = ? AND membership_pending = 1 AND start_date <= ? AND end_date >= ? LIMIT 1",
      [member_id, today, today]
    );
    const member = due.length ? { ...rows[0], ...await activateScheduledMembership(rows[0], today) } : rows[0];
    return NextResponse.json({ success: true, member, canReleaseHold: canManageBranch(user, member.branch_name) });
  } catch (error: any) {
    return NextResponse.json({ success: false, message: error?.message || "DB 오류", error: String(error) });
  }
}
