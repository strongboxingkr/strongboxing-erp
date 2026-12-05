import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { getUserFromRequest } from "@/lib/auth";
import { canManageBranch, requireRole } from "@/lib/erp-session";
import { withMemberChange } from "@/lib/membership-ops";

export async function POST(req: Request) {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ success: false, message: "로그인이 필요합니다." }, { status: 401 });
    const { locker_id } = await req.json();

    if (!requireRole(user, ["ADMIN", "OWNER", "DIRECTOR"])) {
      return NextResponse.json({ success: false, message: "락커 반납 권한이 없습니다." }, { status: 403 });
    }
    const [rows]: any = await pool.query("SELECT branch_name, member_id FROM lockers WHERE locker_id = ?", [locker_id]);
    const original = rows[0];
    if (!original) return NextResponse.json({ success: false, message: "락커가 없습니다." }, { status: 404 });
    if (!canManageBranch(user, original.branch_name)) {
      return NextResponse.json({ success: false, message: "해당 지점의 락커 반납 권한이 없습니다." }, { status: 403 });
    }
    return await withMemberChange({ type: "CORRECTION", source: "lockers/release", reason: "락커 반납" }, async conn => {
      if (original.member_id) {
        await conn.query("SELECT member_id FROM members WHERE member_id = ? FOR UPDATE", [original.member_id]);
      }
      const [locked] = await conn.query("SELECT branch_name, member_id, locker_no, locker_zone FROM lockers WHERE locker_id = ? FOR UPDATE", [locker_id]);
      const locker = locked[0];
      if (!locker || locker.branch_name !== original.branch_name || locker.member_id !== original.member_id) {
        return NextResponse.json({ success: false, message: "락커 배정이 변경됐습니다. 다시 확인해주세요." }, { status: 409 });
      }
      await conn.query("UPDATE lockers SET member_id=NULL, member_name=NULL, start_date=NULL, end_date=NULL, memo=NULL WHERE locker_id=?", [locker_id]);
      if (locker.member_id) {
        await conn.query(
          `UPDATE members SET locker_no = NULL, has_locker = 0
           WHERE member_id = ? AND branch_name = ? AND locker_no IN (?, ?)
             AND NOT EXISTS (SELECT 1 FROM lockers WHERE member_id = ? AND branch_name = ?)`,
          [locker.member_id, locker.branch_name, locker.locker_no, `${locker.locker_zone}-${locker.locker_no}`, locker.member_id, locker.branch_name]
        );
      }
      return NextResponse.json({ success: true });
    });
  } catch (error) {
    return NextResponse.json({ success: false, error });
  }
}
