import pool from "@/lib/db";

/**
 * 회원권 변경 공통 처리.
 *  - withMemberChange: 한 트랜잭션 안에서 회원권을 바꾸고, members 트리거가 membership_changes 에
 *    변경 종류·안내 사유를 함께 기록하도록 연결별 컨텍스트(@sbm_*)를 설정. 실패하면 둘 다 취소.
 *  - applyHold / releaseHold: 데스크 휴회 등록, 앱 휴회 신청 승인, 체크인 자동 해제가 같은 계산을 사용
 */

export type ChangeCtx = {
  type: string; // REGISTER / RENEW / HOLD / HOLD_RELEASE / EXTEND / BULK_EXTEND / CORRECTION / CANCEL / AUTO_EXPIRE / IMPORT / ATTENDANCE / ATTENDANCE_UNDO
  reason?: string | null; // 회원에게 보여도 되는 안내 사유
  source?: string;
  refType?: string | null;
  refId?: number | null;
  actor?: string | null;
};

export async function setChangeContext(conn: any, ctx: ChangeCtx) {
  await conn.query(
    `SET @sbm_change_type = ?, @sbm_change_reason = ?, @sbm_change_source = ?, @sbm_change_ref_type = ?, @sbm_change_ref_id = ?, @sbm_change_actor = ?`,
    [ctx.type, ctx.reason ?? null, ctx.source ?? null, ctx.refType ?? null, ctx.refId ?? null, ctx.actor ?? null]
  );
}

export async function clearChangeContext(conn: any) {
  await conn.query(
    `SET @sbm_change_type = NULL, @sbm_change_reason = NULL, @sbm_change_source = NULL, @sbm_change_ref_type = NULL, @sbm_change_ref_id = NULL, @sbm_change_actor = NULL`
  );
}

export async function withMemberChange<T>(ctx: ChangeCtx, fn: (conn: any) => Promise<T>): Promise<T> {
  const conn: any = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await setChangeContext(conn, ctx);
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (e) {
    await conn.rollback().catch(() => {});
    throw e;
  } finally {
    // 풀 연결 재사용 시 다른 요청에 컨텍스트가 남지 않도록 반드시 초기화
    await clearChangeContext(conn).catch(() => {});
    conn.release();
  }
}

/** 회원 행을 바꾸는 단일 쿼리를 변경 종류와 함께 실행 */
export async function taggedQuery(ctx: ChangeCtx, sql: string, params: unknown[] = []) {
  return withMemberChange(ctx, (conn) => conn.query(sql, params)) as Promise<[any, any]>;
}

export async function carryForwardLocker(conn: any, memberId: number, renewalEnd: string) {
  const [assigned] = await conn.query(
    `SELECT l.locker_id, l.end_date FROM lockers l
     JOIN members m ON m.member_id = l.member_id AND m.branch_name = l.branch_name
     WHERE m.member_id = ? AND m.locker_no IS NOT NULL
     FOR UPDATE`,
    [memberId]
  );
  if (assigned.length !== 1) return;
  const existingEnd = assigned[0].end_date ? String(assigned[0].end_date).slice(0, 10) : null;
  if (!existingEnd || existingEnd >= renewalEnd) return existingEnd;
  await conn.query(
    "UPDATE lockers SET end_date = ? WHERE locker_id = ? AND end_date < ?",
    [renewalEnd, assigned[0].locker_id, renewalEnd]
  );
  return renewalEnd;
}

export const SCHEDULED_PASS_HOLD_REASON = "easyspo-scheduled-checkin";

export async function activateScheduledMembership(member: any, today: string, checkInHoldId?: number) {
  if ((member.status === "REST" && checkInHoldId == null) || member.status === "DELETED" ||
      (member.end_date && String(member.end_date).slice(0, 10) >= today)) return member;

  return withMemberChange({ type: "RENEW", reason: "예약 회원권 시작", source: "scheduled-membership" }, async (conn) => {
    const [members] = await conn.query("SELECT * FROM members WHERE member_id = ? FOR UPDATE", [member.member_id]);
    const current = members[0];
    if (!current || current.status === "DELETED" ||
        (current.end_date && String(current.end_date).slice(0, 10) >= today)) return current ?? member;

    if (current.status === "REST") {
      if (checkInHoldId == null) return current;
      const [holds] = await conn.query(
        "SELECT hold_id FROM member_holds WHERE hold_id = ? AND member_id = ? AND reason = ? AND released_at IS NULL FOR UPDATE",
        [checkInHoldId, current.member_id, SCHEDULED_PASS_HOLD_REASON]
      );
      if (!holds.length) return current;
    }

    const [payments] = await conn.query(
      `SELECT payment_id, product_name, pass_type, total_count, scheduled_weekly_limit, start_date, end_date
       FROM payments WHERE member_id = ? AND membership_pending = 1
         AND start_date <= ? AND end_date >= ?
       ORDER BY start_date, payment_id LIMIT 1 FOR UPDATE`,
      [current.member_id, today, today]
    );
    const next = payments[0];
    if (!next) return current;

    const remaining = next.pass_type === "COUNT" ? Number(next.total_count) : 0;
    await conn.query("SET @sbm_change_ref_type = 'payment', @sbm_change_ref_id = ?", [next.payment_id]);
    await conn.query(
      `UPDATE members SET product_name = ?, pass_type = ?, weekly_limit = ?, remaining_count = ?,
                          start_date = ?, end_date = ?, status = 'ACTIVE' WHERE member_id = ?`,
      [next.product_name, next.pass_type, next.scheduled_weekly_limit, remaining, next.start_date, next.end_date, current.member_id]
    );
    await conn.query("UPDATE payments SET membership_pending = 0 WHERE payment_id = ?", [next.payment_id]);
    if (current.status === "REST") {
      await conn.query(
        "UPDATE member_holds SET released_at = NOW(), released_by = ? WHERE hold_id = ?",
        ["ERP", checkInHoldId]
      );
    }
    const lockerEnd = await carryForwardLocker(conn, current.member_id, String(next.end_date).slice(0, 10));
    return { ...current, product_name: next.product_name, pass_type: next.pass_type, weekly_limit: next.scheduled_weekly_limit,
      remaining_count: remaining, start_date: next.start_date, end_date: next.end_date,
      ...(lockerEnd !== undefined ? { locker_end_date: lockerEnd } : {}), status: "ACTIVE" };
  });
}

// ---------------- 날짜 (KST 'YYYY-MM-DD' 문자열) ----------------
export function kstToday() {
  return new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
}
const ms = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
export const addDays = (d: string, n: number) => new Date(ms(d) + n * 86400000).toISOString().slice(0, 10);
export const diffDays = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 86400000);
export const d10 = (v: any) => (v ? String(v).slice(0, 10) : null);

export async function shiftOverlappingRenewals(conn: any, memberId: number, currentEnd: string) {
  const [queued] = await conn.query(
    `SELECT payment_id, start_date, end_date FROM payments
     WHERE member_id = ? AND membership_pending = 1 AND start_date IS NOT NULL AND end_date IS NOT NULL
     ORDER BY start_date, payment_id FOR UPDATE`,
    [memberId]
  );
  let previousEnd = currentEnd;
  for (const pass of queued) {
    const start = d10(pass.start_date)!;
    const end = d10(pass.end_date)!;
    const earliestStart = addDays(previousEnd, 1);
    const daysToShift = Math.max(0, diffDays(start, earliestStart));
    previousEnd = addDays(end, daysToShift);
    if (daysToShift) {
      await conn.query("UPDATE payments SET start_date = ?, end_date = ? WHERE payment_id = ?",
        [earliestStart, previousEnd, pass.payment_id]);
    }
  }
}

// ---------------- 휴회 ----------------
export class HoldError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}

/**
 * 휴회 적용 (데스크 /api/members/hold). 휴회는 지점 규정에 따라 관장이 직접 처리하며 회원 앱 신청은 받지 않음.
 * 반드시 withMemberChange 안에서 호출.
 * 기존 ERP 규칙 유지: 휴회일수 = 시작~종료 포함 일수, 만료일을 그만큼 연장, 상태 REST.
 * 회원 행을 잠그고(FOR UPDATE) 다시 확인해 동시 처리·중복 반영을 막음.
 */
export async function applyHold(
  conn: any,
  opts: { memberId: number; holdStart: string; holdEnd: string; reason?: string | null; actor: string }
) {
  const [rows]: any = await conn.query(`SELECT member_id, name, branch_name, status, start_date, end_date FROM members WHERE member_id = ? FOR UPDATE`, [opts.memberId]);
  const m = rows[0];
  if (!m) throw new HoldError("NOT_FOUND", "회원을 찾을 수 없습니다.");
  const today = kstToday();
  const end = d10(m.end_date);
  if (m.status === "DELETED") throw new HoldError("DELETED", "삭제된 회원입니다.");
  if (m.status === "REST") throw new HoldError("ALREADY_REST", "이미 휴회 중인 회원입니다.");
  if (m.status === "EXPIRED" || !end || end < today) throw new HoldError("EXPIRED", "만료된 회원권입니다.");
  if (opts.holdEnd < opts.holdStart) throw new HoldError("BAD_RANGE", "휴회 종료일이 시작일보다 빠릅니다.");
  if (opts.holdStart > end) throw new HoldError("AFTER_END", "휴회 시작일이 회원권 만료일 이후입니다.");

  const [overlap]: any = await conn.query(
    `SELECT hold_id FROM member_holds WHERE member_id = ? AND released_at IS NULL AND hold_start <= ? AND hold_end >= ? LIMIT 1`,
    [opts.memberId, opts.holdEnd, opts.holdStart]
  );
  if (overlap.length) throw new HoldError("OVERLAP", "겹치는 휴회가 이미 있습니다.");

  const holdDays = diffDays(opts.holdStart, opts.holdEnd) + 1;
  const newEnd = addDays(end, holdDays);
  const [ins]: any = await conn.query(
    `INSERT INTO member_holds (member_id, hold_start, hold_end, hold_days, reason, old_end_date, new_end_date, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [opts.memberId, opts.holdStart, opts.holdEnd, holdDays, opts.reason || "", end, newEnd, opts.actor]
  );
  await conn.query(`SET @sbm_change_ref_type = 'hold', @sbm_change_ref_id = ?`, [ins.insertId]);
  await conn.query(
    `UPDATE members SET end_date = ?, status = 'REST',
       memo = CONCAT(IFNULL(memo, ''), '\n[휴회] ', ?, ' ~ ', ?, ' / ', ?, '일 / ', ?)
     WHERE member_id = ?`,
    [newEnd, opts.holdStart, opts.holdEnd, holdDays, opts.reason || "", opts.memberId]
  );

  return { holdId: ins.insertId as number, holdDays, oldEnd: end, newEnd, memberName: m.name };
}

/**
 * 휴회 해제 후 만료일 계산 (체크인 자동 해제).
 * [수정] 이전 코드는 휴회 등록 때 이미 연장된 end_date 로 잔여일수를 다시 계산해 휴회 기간이 이중으로 더해졌음.
 * 기준 만료일 = 휴회 전 만료일(old_end_date, 없으면 현재 end_date — 연장하지 않는 /api/member-holds 경로)
 * 잔여일수 = 기준 만료일 − 휴회 시작일
 * 복귀 기준일 = 휴회 시작 전이면 시작일(=휴회 취소, 만료일 원래대로), 휴회 중이면 오늘, 종료일 이후면 종료일 다음날
 *   (기존 규칙 "종료일 이후 늦게 온 날은 소멸" 유지, 휴회일수를 시작~종료 포함으로 세는 members/hold 와 일치)
 */
export function computeReleaseEnd(hold: { hold_start: any; hold_end: any; old_end_date?: any }, currentEnd: any, today: string) {
  const start = d10(hold.hold_start)!;
  const holdEnd = d10(hold.hold_end)!;
  const baseEnd = d10(hold.old_end_date) || d10(currentEnd) || holdEnd;
  const remaining = diffDays(start, baseEnd);
  const releaseBase = today < start ? start : today <= holdEnd ? today : addDays(holdEnd, 1);
  return { newEnd: addDays(releaseBase, remaining), remaining, releaseBase };
}
