import { NextResponse } from "next/server";
import { getUserFromRequest } from "@/lib/auth";
import { canManageBranch } from "@/lib/erp-session";
import { computeReleaseEnd, kstToday, SCHEDULED_PASS_HOLD_REASON, shiftOverlappingRenewals, withMemberChange } from "@/lib/membership-ops";

export async function POST(req: Request) {
  try {
    const user = await getUserFromRequest(req);

    if (!user) return NextResponse.json({ success: false, message: "로그인이 필요합니다." }, { status: 401 });

    const body = await req.json();

    const { member_id, hold_id } = body;

    if (!member_id) {
      return NextResponse.json({
        success: false,
        message: "member_id가 필요합니다.",
      });
    }

    const createdBy = user.login_id || "관리자";

    return await withMemberChange(
      { type: "HOLD_RELEASE", reason: "수동 휴회 해제", source: "member-holds/release", actor: createdBy },
      async (conn) => {
        const [memberRows] = await conn.query(
          "SELECT * FROM members WHERE member_id = ? FOR UPDATE",
          [member_id]
        );
        const member = memberRows[0];
        if (!member) return NextResponse.json({ success: false, message: "회원을 찾을 수 없습니다." }, { status: 404 });
        if (!canManageBranch(user, member.branch_name)) {
          return NextResponse.json({ success: false, message: "휴회 해제 권한이 없습니다." }, { status: 403 });
        }
        if (member.status !== "REST") {
          return NextResponse.json({ success: false, message: "현재 휴회 중인 회원만 해제할 수 있습니다." }, { status: 409 });
        }

        const [holdRows] = await conn.query(
          "SELECT * FROM member_holds WHERE member_id = ? AND released_at IS NULL ORDER BY hold_id DESC LIMIT 1 FOR UPDATE",
          [member_id]
        );
        const holdRecord = holdRows[0];
        if (hold_id != null && String(holdRecord?.hold_id) !== String(hold_id)) {
          return NextResponse.json({ success: false, message: "현재 휴회 기록과 일치하지 않습니다." }, { status: 409 });
        }

        const recalculateEnd = holdRecord && holdRecord.reason !== SCHEDULED_PASS_HOLD_REASON;
        const newEnd = recalculateEnd
          ? computeReleaseEnd(holdRecord, member.end_date, kstToday()).newEnd
          : member.end_date ? String(member.end_date).slice(0, 10) : null;

        if (holdRecord) {
          await conn.query(
            `UPDATE member_holds SET released_at = NOW(), released_by = ? WHERE hold_id = ? AND released_at IS NULL`,
            [createdBy, holdRecord.hold_id]
          );
        }

        await conn.query(
          `UPDATE members SET status = 'ACTIVE'${recalculateEnd && newEnd ? ", end_date = ?" : ""} WHERE member_id = ?`,
          recalculateEnd && newEnd ? [newEnd, member_id] : [member_id]
        );
        if (recalculateEnd && newEnd) await shiftOverlappingRenewals(conn, member_id, newEnd);

        await conn.query(
          `INSERT INTO member_histories (member_id, member_name, action_type, action_memo, old_value, new_value, created_by)
           VALUES (?, ?, 'HOLD_RELEASE', ?, ?, ?, ?)`,
          [
            member_id,
            member.name,
            "수동 휴회 해제",
            JSON.stringify({ hold_id: holdRecord?.hold_id || null, old_end_date: member.end_date }),
            JSON.stringify({ status: "ACTIVE", new_end_date: newEnd }),
            createdBy,
          ]
        );
        return NextResponse.json({
          success: true,
          message: "휴회가 해제되었습니다.",
          new_end_date: newEnd,
        });
      }
    );
  } catch (error) {
    return NextResponse.json({
      success: false,
      message: "휴회 해제 실패",
      error,
    });
  }
}
