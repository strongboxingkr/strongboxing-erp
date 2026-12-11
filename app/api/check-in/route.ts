import { getBranchSmsSender } from "@/lib/branch-integrations";
import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { SolapiMessageService } from "solapi";
import { activateScheduledMembership, computeReleaseEnd, kstToday, SCHEDULED_PASS_HOLD_REASON, shiftOverlappingRenewals, withMemberChange } from "@/lib/membership-ops";
import { canManageBranch, getErpUser, requireRole } from "@/lib/erp-session";

export async function POST(req: Request) {
  try {
    const body = await req.json();

    const { phone_last4, checkin_code, memo, check_type = "CHECK_IN", } = body;
    const manualTime = body.manual_checkin_at;
    const manual = manualTime !== undefined;

    // 기기 토큰으로 지점 확정 (우선). 없으면 body.branch_name 사용 (체크인 화면 등)
    let branch_name: string | undefined = body.branch_name as string | undefined;
    const kioskToken = (req.headers.get("x-kiosk-token") || "").trim();
    let manualStaff: Awaited<ReturnType<typeof getErpUser>> = null;
    if (manual) {
      manualStaff = await getErpUser(req);
      if (kioskToken || !manualStaff || !requireRole(manualStaff)) {
        return NextResponse.json({ success: false, message: "수동 출석 시간을 지정할 권한이 없습니다." }, { status: 403 });
      }
      if (check_type !== "CHECK_IN" || !isManualCheckinTime(manualTime)) {
        return NextResponse.json({ success: false, message: "현재 시각 이전의 올바른 출석 날짜와 시간을 입력해주세요." }, { status: 400 });
      }
      if (!requireRole(manualStaff, ["OWNER", "ADMIN"])) {
        if (!manualStaff.branch_name || (branch_name && !canManageBranch(manualStaff, branch_name))) {
          return NextResponse.json({ success: false, message: "해당 지점의 출석을 처리할 권한이 없습니다." }, { status: 403 });
        }
        branch_name = manualStaff.branch_name;
      }
    }
    // REQUIRE_KIOSK_TOKEN=true 시 토큰 없음·미등록·해제 요청은 모두 거절 (전환 완료 후 사용)
    const requireToken = process.env.REQUIRE_KIOSK_TOKEN === "true";
    if (kioskToken) {
      const [devRows]: any = await pool.query(
        `SELECT branch_name FROM kiosk_devices WHERE device_token = ? AND revoked_at IS NULL LIMIT 1`,
        [kioskToken]
      );
      if (devRows[0]) {
        branch_name = devRows[0].branch_name; // 서버 확정 지점 (클라이언트 값 덮어씀)
      } else {
        // 토큰이 있지만 미등록이거나 해제된 경우 → 항상 거절
        return NextResponse.json({ success: false, result: "INVALID_KIOSK_TOKEN", message: "등록되지 않았거나 해제된 기기입니다." });
      }
    } else if (requireToken && !manualStaff) {
      // 토큰 없음 + 엄격 모드 → 거절
      return NextResponse.json({ success: false, result: "KIOSK_TOKEN_REQUIRED", message: "기기 인증이 필요합니다." });
    }

    // use_pass(이용권 명시 선택)는 OWNER·ADMIN·DIRECTOR·COACH 직원만 허용
    // KIOSK 역할 또는 세션 없는 요청은 use_pass를 보내도 무시 → 서버 자동 선택
    const rawUsePass = body.use_pass as string | undefined;
    let allowedUsePass: string | undefined;
    let sessionStaff: Awaited<ReturnType<typeof getErpUser>> = null;
    if (rawUsePass) {
      sessionStaff = await getErpUser(req);
      const staffRoles = ["OWNER", "ADMIN", "DIRECTOR", "COACH"];
      if (sessionStaff && staffRoles.includes(sessionStaff.role)) {
        allowedUsePass = rawUsePass;
      }
    }

    const code = checkin_code || phone_last4;

    // 숫자로만 구성된 1~8자리 허용 (기존 4자리·7자리·최대 8자리 모두 지원)
    if (!code || !/^\d{1,8}$/.test(code)) {
      return NextResponse.json({
        success: false,
        message: "출석번호(숫자 최대 8자리)를 입력해주세요.",
      });
    }

    // branch_name: 클라이언트 제공 값 그대로 사용
    // 기기 인증 미구현으로 서버에서 지점을 확정할 수 없음 → branch_name 없으면 전 지점 조회
    // 같은 코드가 같은 지점 내 중복인 경우 여러 행이 존재할 수 있음 → LIMIT 1은 임의 선택 위험
    let memberSql = `SELECT * FROM members WHERE checkin_code = ?`;
    const memberParams: any[] = [code];

    if (branch_name) {
      memberSql += ` AND branch_name = ?`;
      memberParams.push(branch_name);
    }

    // 중복 체크: 같은 조건으로 2건 이상이면 임의 선택하지 않고 안내
    memberSql += ` LIMIT 2`;

    const [rows]: any = await pool.query(memberSql, memberParams);

    if (rows.length > 1) {
      return NextResponse.json({
        success: false,
        result: "DUPLICATE_CODE",
        message: "같은 출석번호를 가진 회원이 여러 명입니다. 관리자에게 문의해주세요.",
      });
    }

    if (rows.length === 0) {
      if (!manual) await pool.query(
        `INSERT INTO attendance (member_id, branch_name, member_name, pass_type, used_count, result, memo) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [null, branch_name || null, null, null, 0, "NOT_FOUND", memo || "회원 없음"]
      );

      return NextResponse.json({
        success: false,
        result: "NOT_FOUND",
        message: "회원 없음",
      });
    }

    let member = rows[0];
    if (manualStaff) {
      return await recordManualCheckin(member.member_id, manualTime, manualStaff, branch_name);
    }

    if (check_type === "CHECK_OUT") {
      // 오늘 입장 기록 없으면 입장으로 처리
      const todayText = kstToday(); // UTC→KST 변환 (new Date().toISOString()은 UTC 기준으로 KST 23:00~24:00에 날짜 오차 발생)
      const [todayIn]: any = await pool.query(
        `SELECT attendance_id FROM attendance WHERE member_id = ? AND result = 'SUCCESS' AND DATE(checkin_time) = ? LIMIT 1`,
        [member.member_id, todayText]
      );

      if (todayIn.length === 0) {
        // 입장으로 대신 처리 (아래 CHECK_IN 로직으로 fall-through)
      } else {
        // 오늘 이미 퇴장 기록 있으면 중복 방지
        const [todayOut]: any = await pool.query(
          `SELECT attendance_id FROM attendance WHERE member_id = ? AND result = 'CHECK_OUT' AND DATE(checkin_time) = ? LIMIT 1`,
          [member.member_id, todayText]
        );
        if (todayOut.length > 0) {
          return NextResponse.json({ success: true, result: "CHECK_OUT", message: "이미 퇴실 처리됐습니다.", member });
        }

        if (Number(member.checkout_sms_enabled || 0) === 1 && member.phone) {
          await sendCheckoutSms(member);
        }

        await pool.query(
          `INSERT INTO attendance (member_id, branch_name, member_name, pass_type, used_count, result, memo) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [member.member_id, member.branch_name, member.name, member.pass_type, 0, "CHECK_OUT", "퇴실"]
        );

        return NextResponse.json({
          success: true,
          result: "CHECK_OUT",
          message: "퇴실 완료",
          member,
        });
      }
    }

    const today = new Date();
    const todayText = kstToday(); // KST 기준 (UTC 사용 시 KST 23:00~24:00에 중복 판정 실패)

    const [todayCheckins]: any = await pool.query(
      `
      SELECT attendance_id
      FROM attendance
      WHERE member_id = ?
        AND result = 'SUCCESS'
        AND DATE(checkin_time) = ?
      LIMIT 1
      `,
      [member.member_id, todayText]
    );

    if (todayCheckins.length > 0) {
      return NextResponse.json({
        success: false,
        result: "DUPLICATE",
        message: "오늘 이미 출석한 회원입니다.",
      });
    }

    if (member.status === "REST") {
      // 활성 휴회 기록 조회
      const [holdRows]: any = await pool.query(
        `SELECT * FROM member_holds WHERE member_id = ? AND released_at IS NULL ORDER BY hold_id DESC LIMIT 1`,
        [member.member_id]
      );

      const todayD = new Date();
      todayD.setHours(0, 0, 0, 0);

      const scheduledHold = holdRows[0]?.reason === SCHEDULED_PASS_HOLD_REASON;
      if (scheduledHold) {
        member = await activateScheduledMembership(member, todayText, holdRows[0].hold_id);
      }

      if (holdRows.length > 0 && !scheduledHold) {
        const hold = holdRows[0];
        const holdStartD = new Date(hold.hold_start);
        holdStartD.setHours(0, 0, 0, 0);
        const holdEndD = new Date(hold.hold_end);
        holdEndD.setHours(0, 0, 0, 0);

        // [수정] 휴회 전 만료일(old_end_date) 기준으로 잔여일수 계산 → 이중 연장 방지 (lib/membership-ops.ts)
        void holdStartD;
        void holdEndD;
        const { newEnd: newEndDate, remaining: remainingDays } = computeReleaseEnd(hold, member.end_date, kstToday());

        // 휴회 해제 + 만료일 재계산을 한 트랜잭션으로 (변경 내역 자동 기록)
        await withMemberChange(
          { type: "HOLD_RELEASE", reason: "휴회 후 첫 출석으로 이용 재개", source: "check-in", refType: "hold", refId: hold.hold_id, actor: "시스템(자동)" },
          async (conn) => {
            await conn.query("SELECT member_id FROM members WHERE member_id = ? FOR UPDATE", [member.member_id]);
            const [released] = await conn.query(
              `UPDATE member_holds SET released_at = NOW(), released_by = '시스템(자동)' WHERE hold_id = ? AND released_at IS NULL`,
              [hold.hold_id]
            );
            if (!released.affectedRows) return;
            const [updated] = await conn.query(`UPDATE members SET status = 'ACTIVE', end_date = ? WHERE member_id = ? AND status = 'REST'`, [newEndDate, member.member_id]);
            if (updated.affectedRows) await shiftOverlappingRenewals(conn, member.member_id, newEndDate);
          }
        );

        // member 객체 갱신 (이후 로직에서 사용)
        member.status = "ACTIVE";
        member.end_date = newEndDate;

        // 이력 기록
        await pool.query(
          `INSERT INTO member_histories (member_id, member_name, action_type, action_memo, old_value, new_value, created_by)
           VALUES (?, ?, 'HOLD_RELEASE', ?, ?, ?, '시스템(자동)')`,
          [
            member.member_id, member.name,
            `체크인으로 휴회 자동해제 (잔여 ${remainingDays}일 → ${newEndDate}까지)`,
            JSON.stringify({ hold_id: hold.hold_id, old_end_date: member.end_date }),
            JSON.stringify({ new_end_date: newEndDate, remaining_days: remainingDays }),
          ]
        );

        // fall-through to normal check-in
      } else if (member.status === "REST") {
        await saveAttendance(member, "REST", memo || "휴회중 회원");
        return NextResponse.json({
          success: false,
          result: "REST",
          message: "휴회중 회원",
        });
      }
    }

    member = await activateScheduledMembership(member, todayText);

    // KST 문자열 비교로 만료 판정 (new Date(end_date) UTC 파싱 오차 방지)
    const endDateStr: string | null = member.end_date ? String(member.end_date).slice(0, 10) : null;
    const startDateStr = member.start_date ? String(member.start_date).slice(0, 10) : null;
    const regularPassNotStarted = !!startDateStr && startDateStr > todayText;

    if (member.status === "EXPIRED" || (endDateStr && endDateStr < todayText)) {
      await withMemberChange({ type: "AUTO_EXPIRE", reason: "만료일 경과", source: "check-in", actor: "시스템(자동)" }, (conn) =>
        conn.query(`UPDATE members SET status = 'EXPIRED' WHERE member_id = ?`, [member.member_id])
      );

      if (member.pass_type === "COUNT") {
        return NextResponse.json({ success: false, result: "EXPIRED", message: "사용 기간이 끝난 횟수권입니다." });
      }

      await saveAttendance(member, "SUCCESS", memo ? `만료 회원 입장\n${memo}` : "만료 회원 입장");

      return NextResponse.json({
        success: true,
        result: "EXPIRED_ENTRY",
        message: "만료된 회원입니다",
        warn: "만료된 회원입니다. 재등록을 안내해주세요.",
        member: {
          member_id: member.member_id,
          name: member.name,
          branch_name: member.branch_name,
          phone: member.phone,
          product_name: member.product_name,
          pass_type: member.pass_type,
          end_date: member.end_date,
          remaining_count: "0일",
        },
      });
    }

    // ── 일일권 확인 ──────────────────────────────────────────────
    // usePass: ERP 세션 인증된 직원만 사용 가능 (위에서 allowedUsePass로 검증됨)
    // 키오스크 등 비인증 요청은 allowedUsePass=undefined → 서버 자동 선택
    const usePass = allowedUsePass;

    const [dayPassRows]: any = await pool.query(
      `SELECT pass_id, branch_name, use_date FROM day_passes WHERE member_id = ? AND use_date = ? AND status = 'PENDING' LIMIT 1`,
      [member.member_id, todayText]
    );
    const hasDayPass = dayPassRows.length > 0;
    const dayPass = hasDayPass ? dayPassRows[0] : null;

    // 정기 회원권 유효 여부 (만료·잔여 횟수 0 포함)
    const regularPassValid = !(
      regularPassNotStarted ||
      member.status === "EXPIRED" ||
      (endDateStr && endDateStr < todayText) ||
      (member.pass_type === "COUNT" && Number(member.remaining_count || 0) <= 0)
    );

    // DIRECTOR·COACH: 세션의 담당 지점과 회원 지점 대조
    // OWNER·ADMIN은 전 지점 허용. 클라이언트 branch_name을 신뢰하지 않음
    if (usePass && sessionStaff && ["DIRECTOR", "COACH"].includes(sessionStaff.role)) {
      if (sessionStaff.branch_name && member.branch_name && sessionStaff.branch_name !== member.branch_name) {
        return NextResponse.json({ success: false, result: "BRANCH_MISMATCH", message: "담당 지점 회원이 아닙니다." });
      }
    }

    // 직원 명시 선택: REGULAR → 정기권 유효 여부 확인
    if (usePass === "REGULAR") {
      if (regularPassNotStarted) {
        return NextResponse.json({ success: false, result: "NOT_STARTED", message: "회원권 사용 시작일 전입니다." });
      }
      if (!regularPassValid) {
        return NextResponse.json({ success: false, result: "EXPIRED", message: "유효한 정기 회원권이 없습니다.", member: { name: member.name } });
      }
      // → 아래 정기권 경로로 fall-through
    }

    // 일일권 사용 경로:
    //   - 직원이 "DAILY" 명시 선택, 또는
    //   - use_pass 없을 때 오늘 일일권이 있으면 자동 선택 (일일권 우선),
    //   - 정기권이 무효하고 일일권만 있는 경우
    if (usePass === "DAILY" || (!usePass && hasDayPass) || (!regularPassValid && hasDayPass)) {
      if (!hasDayPass) {
        return NextResponse.json({ success: false, result: "NO_DAY_PASS", message: "오늘 사용 가능한 일일권이 없습니다." });
      }

      // day_pass 지점 검증 (회원 일일권은 member.branch_name 기준)
      if (dayPass.branch_name && member.branch_name && dayPass.branch_name !== member.branch_name) {
        return NextResponse.json({ success: false, result: "BRANCH_MISMATCH", message: "일일권 지점이 일치하지 않습니다." });
      }

      const conn = await (pool as any).getConnection();
      let attendanceId: number;
      try {
        await conn.beginTransaction();

        // 동시 요청 방지: FOR UPDATE로 이미 잠근 행을 다시 확인
        const [dpCheck]: any = await conn.query(
          `SELECT pass_id FROM day_passes WHERE pass_id = ? AND status = 'PENDING' FOR UPDATE`,
          [dayPass.pass_id]
        );
        if (dpCheck.length === 0) {
          await conn.rollback();
          return NextResponse.json({ success: false, result: "DAY_PASS_USED", message: "일일권이 이미 사용됐습니다." });
        }

        const [attRes]: any = await conn.query(
          `INSERT INTO attendance (member_id, branch_name, member_name, pass_type, used_count, result, memo) VALUES (?,?,?,?,0,'SUCCESS',?)`,
          [member.member_id, member.branch_name, member.name, "DAILY", memo || "일일권 출석"]
        );
        attendanceId = attRes.insertId;

        await conn.query(
          `UPDATE day_passes SET status='USED', used_at=NOW(), attendance_id=? WHERE pass_id=?`,
          [attendanceId, dayPass.pass_id]
        );

        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }

      return NextResponse.json({
        success: true,
        result: "SUCCESS",
        message: "일일권 출석 완료",
        pass_type: "DAILY",
        member: { member_id: member.member_id, name: member.name, branch_name: member.branch_name },
      });
    }

    // ── 정기 회원권 경로 ───────────────────────────────────────────
    if (regularPassNotStarted) {
      return NextResponse.json({ success: false, result: "NOT_STARTED", message: "회원권 사용 시작일 전입니다." });
    }

    let remainingCount = Number(member.remaining_count || 0);

    if (member.pass_type === "COUNT") {
      if (remainingCount <= 0) {
        await saveAttendance(member, "SUCCESS", memo || "횟수 소진 회원 입장");

        return NextResponse.json({
          success: true,
          result: "NO_COUNT_ENTRY",
          message: "횟수를 모두 사용한 회원입니다",
          warn: "남은 횟수가 없습니다. 재등록을 안내해주세요.",
          member: {
            member_id: member.member_id,
            name: member.name,
            branch_name: member.branch_name,
            phone: member.phone,
            product_name: member.product_name,
            pass_type: member.pass_type,
            remaining_count: 0,
            end_date: member.end_date,
          },
        });
      }

      // 횟수 차감 + 출석 INSERT를 한 트랜잭션으로 (원자성: 둘 다 성공하거나 둘 다 롤백)
      const deducted = await withMemberChange({ type: "ATTENDANCE", source: "check-in" }, async (conn) => {
        const [lockedRows] = await conn.query(
          "SELECT pass_type, start_date, end_date, status, remaining_count FROM members WHERE member_id = ? FOR UPDATE",
          [member.member_id]
        );
        const locked = lockedRows[0];
        if (!locked || locked.status !== "ACTIVE" || locked.pass_type !== "COUNT" ||
          String(locked.start_date) !== String(member.start_date) || String(locked.end_date) !== String(member.end_date) ||
          Number(locked.remaining_count) <= 0) return null;
        const [checkins] = await conn.query(
          "SELECT attendance_id FROM attendance WHERE member_id = ? AND result = 'SUCCESS' AND DATE(checkin_time) = ? LIMIT 1",
          [member.member_id, todayText]
        );
        if (checkins.length) return null;
        const next = Number(locked.remaining_count) - 1;
        await conn.query(`UPDATE members SET remaining_count = ? WHERE member_id = ?`, [next, member.member_id]);
        await conn.query(
          `INSERT INTO attendance (member_id, branch_name, member_name, pass_type, used_count, remaining_count_after, result, memo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [member.member_id, member.branch_name, member.name, member.pass_type, 1, next, "SUCCESS", memo || "출석 완료"]
        );
        return next;
      });

      if (deducted === null) {
        return NextResponse.json({ success: false, message: "이미 출석했거나 이용권 정보가 변경되었습니다. 다시 확인해주세요." }, { status: 409 });
      }
      remainingCount = deducted;
    } else {
      await saveAttendance(member, "SUCCESS", memo || "출석 완료");
    }

    if (
      Number(member.checkin_sms_enabled || 0) === 1 &&
      member.phone
    ) {
      await sendAttendanceSms(member);
    }

    await pool.query(
      `
      INSERT INTO member_histories (
        member_id,
        member_name,
        action_type,
        action_memo,
        old_value,
        new_value,
        created_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      [
        member.member_id,
        member.name,
        "ATTENDANCE",
        "출석 체크",
        JSON.stringify(member),
        JSON.stringify({
          result: "SUCCESS",
          used_count: member.pass_type === "COUNT" ? 1 : 0,
          remaining_count: remainingCount,
        }),
        "시스템",
      ]
    );

    return NextResponse.json({
      success: true,
      result: "SUCCESS",
      message: "출석 완료",
      member: {
        member_id: member.member_id,
        name: member.name,
        branch_name: member.branch_name,
        phone: member.phone,
        checkin_code: member.checkin_code,
        product_name: member.product_name,
        pass_type: member.pass_type,
        remaining_count:
          member.pass_type === "COUNT"
            ? remainingCount
            : member.end_date
            ? Math.max(0, Math.round((new Date(String(member.end_date).slice(0, 10)).getTime() - new Date(kstToday()).getTime()) / 86400000)) + "일"
            : "기간권",
        end_date: member.end_date,
        start_date: member.start_date,
        has_uniform: member.has_uniform || 0,
        has_locker: member.has_locker || 0,
        locker_no: member.locker_no || "",
      },
    });
  } catch (error) {
    console.error(error);

    return NextResponse.json(
      {
        success: false,
        message: "출석 처리 중 오류가 발생했습니다.",
        error,
      },
      { status: 500 }
    );
  }
}

function isManualCheckinTime(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  const local = new Date(`${value}:00Z`);
  return Number.isFinite(local.getTime()) && local.toISOString().slice(0, 16) === value &&
    local.getTime() <= Date.now() + 9 * 3_600_000;
}

async function recordManualCheckin(
  memberId: number,
  time: string,
  staff: NonNullable<Awaited<ReturnType<typeof getErpUser>>>,
  branch?: string,
) {
  const date = time.slice(0, 10);
  const storedTime = time.replace("T", " ") + ":00";
  const actor = staff.login_id || "직원";
  return withMemberChange({ type: "ATTENDANCE", source: "check-in", reason: "시각 지정 수동 출석", actor }, async (conn) => {
    const [members] = await conn.query("SELECT * FROM members WHERE member_id = ? FOR UPDATE", [memberId]);
    const member = members[0];
    if (!member || (branch && member.branch_name !== branch) || !canManageBranch(staff, member.branch_name)) {
      return NextResponse.json({ success: false, message: "해당 회원의 출석을 처리할 권한이 없습니다." }, { status: 403 });
    }
    const [existing] = await conn.query(
      "SELECT attendance_id FROM attendance WHERE member_id = ? AND result = 'SUCCESS' AND DATE(checkin_time) = ? LIMIT 1",
      [memberId, date],
    );
    if (existing.length) {
      return NextResponse.json({ success: false, message: "선택한 날짜에 이미 출석한 회원입니다." }, { status: 409 });
    }
    const [holds] = await conn.query(
      `SELECT 1 FROM member_holds WHERE member_id = ? AND hold_start <= ? AND hold_end >= ?
         AND (released_at IS NULL OR DATE(released_at) > ?) LIMIT 1`,
      [memberId, date, date, date],
    );
    const starts = String(member.start_date ?? "").slice(0, 10);
    const ends = String(member.end_date ?? "").slice(0, 10);
    if (!["PERIOD", "COUNT"].includes(member.pass_type) ||
        !["ACTIVE", "EXPIRED", "REST"].includes(member.status) ||
        !starts || !ends || date < starts || date > ends || holds.length ||
        (member.status === "REST" && date === kstToday())) {
      return NextResponse.json({ success: false, message: "선택한 날짜에 적용할 수 있는 현재 기간권 또는 횟수권이 없습니다." }, { status: 409 });
    }
    const used = member.pass_type === "COUNT" ? 1 : 0;
    const remaining = used ? Number(member.remaining_count ?? 0) - 1 : null;
    if (remaining !== null && remaining < 0) {
      return NextResponse.json({ success: false, message: "차감할 수 있는 잔여 횟수가 없습니다." }, { status: 409 });
    }
    if (used) await conn.query("UPDATE members SET remaining_count = ? WHERE member_id = ?", [remaining, memberId]);
    await conn.query(
      `INSERT INTO attendance (member_id, branch_name, member_name, pass_type, used_count, remaining_count_after, result, memo, checkin_time)
       VALUES (?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?)`,
      [memberId, member.branch_name, member.name, member.pass_type, used, remaining, "시각 지정 수동 출석", storedTime],
    );
    await conn.query(
      `INSERT INTO member_histories (member_id, member_name, action_type, action_memo, new_value, created_by)
       VALUES (?, ?, 'ATTENDANCE', ?, ?, ?)`,
      [memberId, member.name, "시각 지정 수동 출석", JSON.stringify({ checkin_time: storedTime, used_count: used, remaining_count: remaining }), actor],
    );
    return NextResponse.json({ success: true, result: "SUCCESS", member: { name: member.name } });
  });
}

async function saveAttendance(member: any, result: string, memo?: string) {
  await pool.query(
    `
    INSERT INTO attendance (
      member_id,
      branch_name,
      member_name,
      pass_type,
      used_count,
      result,
      memo
    )
    VALUES (?, ?, ?, ?, ?, ?, ?)
    `,
    [
      member.member_id,
      member.branch_name,
      member.name,
      member.pass_type,
      result === "SUCCESS" && member.pass_type === "COUNT" ? 1 : 0,
      result,
      memo || null,
    ]
  );
}

async function sendAttendanceSms(member: any) {
  try {
    // 오늘 이미 입장 문자 보냈으면 스킵
    const [already]: any = await pool.query(
      `SELECT COUNT(*) AS cnt FROM sms_logs
       WHERE receiver_phone = ? AND target_type = 'ATTENDANCE' AND DATE(created_at) = CURDATE()`,
      [String(member.phone || "").replace(/[^0-9]/g, "")]
    );
    if (already[0].cnt > 0) return;

    const from = getBranchSmsSender(member.branch_name);

    if (!from) return;

    const apiKey = process.env.SOLAPI_API_KEY;
    const apiSecret = process.env.SOLAPI_API_SECRET;

    if (!apiKey || !apiSecret) return;

    const messageService = new SolapiMessageService(
      apiKey,
      apiSecret
    );

    const now = new Date();

    const timeText = now.toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });

    const to = cleanPhone(member.phone);

    if (to.length < 10) return;

    const text = `[스트롱복싱 ${member.branch_name}]
${member.name} 회원님이 ${timeText} 출석했습니다.`;

    await messageService.send({
      to,
      from: cleanPhone(from),
      text,
    });

    await pool.query(
      `
      INSERT INTO sms_logs
      (
        branch_name,
        target_type,
        receiver_name,
        receiver_phone,
        message,
        send_status,
        provider
      )
      VALUES (?, ?, ?, ?, ?, ?, ?)
      `,
      [
        member.branch_name,
        "ATTENDANCE",
        member.name,
        member.phone,
        text,
        "SENT",
        "SOLAPI",
      ]
    );
  } catch (error) {
    console.error("출석 문자 발송 실패", error);
  }
}

async function sendCheckoutSms(member: any) {
  try {
    // 오늘 이미 퇴실 문자 보냈으면 스킵
    const [already]: any = await pool.query(
      `SELECT COUNT(*) AS cnt FROM sms_logs
       WHERE receiver_phone = ? AND target_type = 'CHECKOUT' AND DATE(created_at) = CURDATE()`,
      [String(member.phone || "").replace(/[^0-9]/g, "")]
    );
    if (already[0].cnt > 0) return;

    const from = getBranchSmsSender(member.branch_name);

    if (!from) return;

    const apiKey = process.env.SOLAPI_API_KEY;
    const apiSecret = process.env.SOLAPI_API_SECRET;

    if (!apiKey || !apiSecret) return;

    const messageService = new SolapiMessageService(
      apiKey,
      apiSecret
    );

    const now = new Date();

    const timeText = now.toLocaleString("ko-KR", {
      timeZone: "Asia/Seoul",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });

    const to = cleanPhone(member.phone);

    if (to.length < 10) return;

    const text = `[스트롱복싱 ${member.branch_name}]
${member.name} 회원님이 ${timeText} 퇴실했습니다.`;

    await messageService.send({
      to,
      from: cleanPhone(from),
      text,
    });

    await pool.query(
      `INSERT INTO sms_logs (branch_name, target_type, receiver_name, receiver_phone, message, send_status, provider)
       VALUES (?, 'CHECKOUT', ?, ?, ?, 'SENT', 'SOLAPI')`,
      [member.branch_name, member.name, member.phone, text]
    );
  } catch (error) {
    console.error("퇴실 문자 발송 실패", error);
  }
}

function cleanPhone(phone: string) {
  return String(phone || "").replace(/[^0-9]/g, "");
}
