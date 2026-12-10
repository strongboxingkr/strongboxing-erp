import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { getUserFromRequest, isAdminOrOwner } from "@/lib/auth";

export async function GET(req: Request) {
  try {
    const user = await getUserFromRequest(req);

    if (!user) return NextResponse.json({ success: false, message: "로그인이 필요합니다." }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const branch_name = searchParams.get("branch_name") || user.branch_name || "";
    const member_id = searchParams.get("member_id");

    let rows: any[];
    if (member_id) {
      [rows] = await pool.query(
        `SELECT l.*, m.end_date AS member_end_date
         FROM lockers l
         LEFT JOIN members m ON m.member_id = l.member_id AND m.branch_name = l.branch_name
         WHERE l.member_id = ?
         ORDER BY l.locker_zone, l.locker_no`,
        [member_id]
      ) as any;
    } else {
      [rows] = await pool.query(
        `SELECT l.*, m.end_date AS member_end_date
         FROM lockers l
         LEFT JOIN members m ON m.member_id = l.member_id AND m.branch_name = l.branch_name
         WHERE l.branch_name = ?
         ORDER BY l.locker_zone, l.locker_no`,
        [branch_name]
      ) as any;
    }

    return NextResponse.json({ success: true, rows });
  } catch (error) {
    return NextResponse.json({ success: false, error });
  }
}
