import { NextResponse } from "next/server";
import pool from "@/lib/db";
import { kstToday, withMemberChange } from "@/lib/membership-ops";
import { canManageBranch, getErpUser, requireRole } from "@/lib/erp-session";

function addDays(dateString: string, days: number) {
  const date = new Date(dateString.slice(0, 10));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addMonths(dateString: string, months: number) {
  // 달력 기준 개월수 추가 후 -1일 (이지스포 동일: 11/24 등록 → 2/23 만료)
  const date = new Date(dateString);
  date.setMonth(date.getMonth() + months);
  date.setDate(date.getDate() - 1);
  return date.toISOString().slice(0, 10);
}

export async function POST(req: Request) {
  try {
    const user = await getErpUser(req);
    if (!user) return NextResponse.json({ success: false, message: "로그인이 필요합니다." }, { status: 401 });

    const body = await req.json();

    const {
      member_id,
      branch_name,
      payment_date,
      start_date: start_date_input,
      use_date: use_date_input, // 일일권 전용: 지정 이용일 (없으면 KST 오늘)
      payment_method,
      product_name,
      payment_purpose, // "PASS" | "GENERAL" — 호출처가 명시적으로 전달
      amount,
      discount_amount,
      refund_amount,
      final_amount,
      memo,
      idempotency_key, // 클라이언트 발급 UUID (선택)
      extend_locker,   // true: 라커 종료일을 회원권 종료일에 맞춰 갱신 (회원에게 라커가 있을 때만)
      locker_end_date, // 별도 라커 종료일 지정 시 사용; 없으면 계산된 end_date 사용
      weekly_limit,    // 주N회 제한 (null=무제한)
      renewal_uniform,
      new_locker,
      renewal_total_count,
    } = body;

    if (!member_id) {
      return NextResponse.json({ success: false, message: "member_id가 필요합니다" });
    }

    // ── payment_purpose 명시 필수 ────────────────────────────────
    // 목적 불명시 + 상품명 있음: 과거엔 무조건 members UPDATE 했음 → 명시 요구
    // 목적 불명시 + 상품명 없음: 일반 결제로 안전하게 처리
    if (!payment_purpose && product_name) {
      return NextResponse.json({
        success: false,
        message: 'payment_purpose 필드가 필요합니다 ("PASS" 또는 "GENERAL"). 호출처를 확인해주세요.',
      });
    }

    const purpose: "PASS" | "GENERAL" =
      payment_purpose === "PASS" ? "PASS" : "GENERAL";

    // ── idempotency_key 중복 확인 ────────────────────────────────
    if (idempotency_key) {
      const [existing]: any = await pool.query(
        `SELECT payment_id, member_id, product_name, amount, payment_purpose
         FROM payments
         WHERE idempotency_key = ?
         LIMIT 1`,
        [idempotency_key]
      );
      if (existing.length > 0) {
        const prev = existing[0];
        // 같은 키로 다른 결제 내용(회원·금액·상품) 시도 → 거절
        const contentMismatch =
          String(prev.member_id) !== String(member_id) ||
          Number(prev.amount) !== Number(amount) ||
          (prev.product_name || null) !== (product_name || null) ||
          (prev.payment_purpose || "GENERAL") !== (purpose);
        if (contentMismatch) {
          return NextResponse.json({
            success: false,
            message: "동일한 idempotency_key로 다른 결제 내용이 이미 처리됐습니다. 이미 처리된 결제가 있을 수 있습니다. 결제 내역을 먼저 확인해 주세요. 확인 전 다시 등록하지 마세요.",
          });
        }
        // 같은 키 + 같은 내용 → 멱등 성공 반환
        return NextResponse.json({
          success: true,
          message: "결제 완료 (중복 요청 — 기존 결과 반환)",
          payment_id: prev.payment_id,
          idempotent: true,
        });
      }
    }

    const [memberRows]: any = await pool.query(
      "SELECT * FROM members WHERE member_id = ?",
      [member_id]
    );

    if (memberRows.length === 0) {
      return NextResponse.json({ success: false, message: "회원 없음" });
    }
    if (new_locker && (
      body.schedule_renewal !== true || purpose !== "PASS" ||
      !requireRole(user, ["ADMIN", "OWNER", "DIRECTOR"]) ||
      branch_name !== memberRows[0].branch_name || !canManageBranch(user, branch_name)
    )) {
      return NextResponse.json({ success: false, message: "새 락커를 배정할 권한이 없습니다." }, { status: 403 });
    }

    // ── 일반 결제: payments 기록만, members 갱신 없음 ──────────────
    if (purpose === "GENERAL") {
      // PASS_PRODUCT에 등록된 상품을 GENERAL로 보내면 거절
      // (클라이언트 버그 또는 의도적 우회 방지)
      if (product_name) {
        const [passCheck]: any = await pool.query(
          `SELECT option_id FROM settings_options
           WHERE option_type = 'PASS_PRODUCT' AND option_name = ? AND use_yn = 'Y'
           LIMIT 1`,
          [product_name]
        );
        if (passCheck.length > 0) {
          return NextResponse.json({
            success: false,
            message: `"${product_name}"은 회원권 상품입니다. payment_purpose를 "PASS"로 보내주세요.`,
          });
        }
      }

      await pool.query(
        `INSERT INTO payments
         (member_id, branch_name, payment_date, payment_method, product_name,
          pass_type, total_count, start_date, end_date,
          amount, discount_amount, refund_amount, final_amount, memo, idempotency_key,
          payment_purpose)
         VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, 'GENERAL')`,
        [
          member_id,
          branch_name,
          payment_date,
          payment_method,
          product_name || null,
          amount,
          discount_amount || 0,
          refund_amount || 0,
          final_amount ?? amount,
          memo || "",
          idempotency_key || null,
        ]
      );
      return NextResponse.json({ success: true, message: "결제 기록 완료" });
    }

    // ── 회원권 결제: 상품 검증 → 조건 계산 → 트랜잭션 ───────────

    if (!product_name) {
      return NextResponse.json({
        success: false,
        message: "회원권 결제에는 상품명이 필요합니다",
      });
    }

    const [productRows]: any = await pool.query(
      `SELECT *
       FROM settings_options
       WHERE option_type = 'PASS_PRODUCT'
       AND option_name = ?
       AND use_yn = 'Y'
       LIMIT 1`,
      [product_name]
    );

    const product = productRows[0] || null;

    if (!product) {
      return NextResponse.json({
        success: false,
        message: `상품 마스터에 없는 상품입니다: "${product_name}". 설정 > 상품 마스터를 확인해주세요.`,
      });
    }

    const productPassType: string = product.option_value || "";
    if (productPassType !== "PERIOD" && productPassType !== "COUNT" && productPassType !== "DAILY") {
      return NextResponse.json({
        success: false,
        message: `상품 "${product_name}"의 유형(PERIOD/COUNT/DAILY)이 설정되지 않았습니다. 상품 마스터를 수정해주세요.`,
      });
    }

    // ── 일일권(DAILY) 별도 처리 ───────────────────────────────────
    // members 테이블을 건드리지 않고 payments + day_passes에만 기록
    if (productPassType === "DAILY") {
      if (renewal_total_count != null) {
        return NextResponse.json({ success: false, message: "일일권은 총 이용횟수를 변경할 수 없습니다." }, { status: 400 });
      }
      if (new_locker) {
        return NextResponse.json({ success: false, message: "일일권의 새 락커는 락커 관리에서 배정해주세요." }, { status: 400 });
      }
      const kstToday = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
      const useDate = use_date_input ? String(use_date_input).slice(0, 10) : kstToday;

      // idempotency_key 중복 → 기존 결과 반환
      if (idempotency_key) {
        const [existing]: any = await pool.query(
          `SELECT payment_id FROM payments WHERE idempotency_key = ? LIMIT 1`,
          [idempotency_key]
        );
        if (existing.length > 0) {
          return NextResponse.json({ success: true, message: "일일권 등록 완료 (중복 요청)", idempotent: true });
        }
      }

      const conn = await (pool as any).getConnection();
      try {
        await conn.beginTransaction();

        const pSql = idempotency_key
          ? `INSERT IGNORE INTO payments (member_id, branch_name, payment_date, payment_method, product_name, pass_type, total_count, start_date, end_date, amount, discount_amount, refund_amount, final_amount, memo, idempotency_key, payment_purpose) VALUES (?,?,?,?,?,'DAILY',1,?,NULL,?,?,?,?,?,?,'PASS')`
          : `INSERT INTO payments (member_id, branch_name, payment_date, payment_method, product_name, pass_type, total_count, start_date, end_date, amount, discount_amount, refund_amount, final_amount, memo, payment_purpose) VALUES (?,?,?,?,?,'DAILY',1,?,NULL,?,?,?,?,?,'PASS')`;
        const pParams = idempotency_key
          ? [member_id, branch_name, payment_date, payment_method, product_name, useDate, amount, discount_amount || 0, refund_amount || 0, final_amount ?? amount, memo || "", idempotency_key]
          : [member_id, branch_name, payment_date, payment_method, product_name, useDate, amount, discount_amount || 0, refund_amount || 0, final_amount ?? amount, memo || ""];

        const [payRes]: any = await conn.query(pSql, pParams);

        if (idempotency_key && payRes.affectedRows === 0) {
          await conn.commit();
          return NextResponse.json({ success: true, message: "일일권 등록 완료 (중복 요청)", idempotent: true });
        }

        await conn.query(
          `INSERT INTO day_passes (payment_id, member_id, branch_name, use_date, status) VALUES (?,?,?,?,'PENDING')`,
          [payRes.insertId, member_id, branch_name, useDate]
        );

        await conn.commit();
      } catch (e) {
        await conn.rollback();
        throw e;
      } finally {
        conn.release();
      }

      return NextResponse.json({ success: true, message: "일일권 등록 완료" });
    }

    // ── 기존 PERIOD / COUNT 처리 ──────────────────────────────────
    const duration_months = Number(product.duration_months || 0);
    const wkLimit = weekly_limit === undefined ? undefined : weekly_limit === null ? null : Number(weekly_limit);
    if (wkLimit != null && (!Number.isInteger(wkLimit) || wkLimit < 1 || wkLimit > 7)) {
      return NextResponse.json({ success: false, message: "주간 이용 횟수를 확인해주세요." }, { status: 400 });
    }
    // 기간 상품에 주간 횟수를 선택하면 등록 화면과 동일하게 월 4주 기준 횟수권으로 저장한다.
    if (renewal_total_count != null && (body.schedule_renewal !== true || !Number.isSafeInteger(renewal_total_count) || renewal_total_count < 1 || renewal_total_count > 2147483647)) {
      return NextResponse.json({ success: false, message: "총 이용횟수는 1 이상의 정수로 입력해주세요." }, { status: 400 });
    }
    const pass_type = productPassType === "PERIOD" && (wkLimit != null || renewal_total_count != null) ? "COUNT" : productPassType;
    const count_value = renewal_total_count ?? (productPassType === "PERIOD" && wkLimit != null
      ? wkLimit * duration_months * 4
      : Number(product.count_value || 0));

    if (pass_type === "PERIOD" && duration_months <= 0) {
      return NextResponse.json({
        success: false,
        message: `상품 "${product_name}"의 이용 기간(개월)이 설정되지 않았습니다. 상품 마스터를 수정해주세요.`,
      });
    }

    if (pass_type === "COUNT") {
      if (count_value <= 0) {
        return NextResponse.json({
          success: false,
          message: `상품 "${product_name}"의 제공 횟수가 설정되지 않았습니다. 상품 마스터를 수정해주세요.`,
        });
      }
      if (duration_months <= 0) {
        return NextResponse.json({
          success: false,
          message: `상품 "${product_name}"의 유효기간(개월)이 설정되지 않았습니다. 상품 마스터를 수정해주세요.`,
        });
      }
    }

    let start_date = start_date_input || payment_date;
    let end_date = addMonths(start_date, duration_months);
    let scheduled = false;
    let duplicatePayment = false;
    const remaining_count = pass_type === "COUNT" ? count_value : 0;
    if (new_locker && (!Number.isSafeInteger(Number(new_locker.locker_no)) || Number(new_locker.locker_no) <= 0)) {
      return NextResponse.json({ success: false, message: "락커 번호를 확인해주세요." }, { status: 400 });
    }

    const hadPayment = !!memberRows[0].product_name || !!memberRows[0].end_date;
    await withMemberChange(
      {
        type: hadPayment ? "RENEW" : "REGISTER",
        reason: hadPayment ? "회원권 결제(연장·재등록)" : "회원권 등록",
        source: "payments/add",
        actor: "직원",
      },
      async (conn) => {
        if (body.schedule_renewal === true) {
          const [currentRows] = await conn.query("SELECT end_date FROM members WHERE member_id = ? FOR UPDATE", [member_id]);
          const [pendingRows] = await conn.query(
            "SELECT MAX(end_date) AS end_date FROM payments WHERE member_id = ? AND membership_pending = 1",
            [member_id]
          );
          const today = kstToday();
          const lastEnd = [currentRows[0]?.end_date, pendingRows[0]?.end_date]
            .map((value) => String(value ?? "").slice(0, 10)).sort().at(-1) || "";
          if (lastEnd >= today && start_date <= lastEnd) {
            throw new Error(`RENEWAL_START_CONFLICT:${addDays(lastEnd, 1)}`);
          }
          end_date = addMonths(start_date, duration_months);
          scheduled = start_date > today;
        }
        // idempotency_key UNIQUE 제약이 있을 때 동시 중복 삽입 방지
        // INSERT IGNORE: 같은 키가 경쟁 삽입되면 두 번째는 조용히 무시됨
        const insertSql = idempotency_key
          ? `INSERT IGNORE INTO payments
             (member_id, branch_name, payment_date, payment_method, product_name,
              pass_type, total_count, start_date, end_date,
              amount, discount_amount, refund_amount, final_amount, memo, idempotency_key,
              payment_purpose)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PASS')`
          : `INSERT INTO payments
             (member_id, branch_name, payment_date, payment_method, product_name,
              pass_type, total_count, start_date, end_date,
              amount, discount_amount, refund_amount, final_amount, memo,
              payment_purpose)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PASS')`;

        const insertParams = idempotency_key
          ? [
              member_id, branch_name, payment_date, payment_method, product_name,
              pass_type, pass_type === "COUNT" ? count_value : null,
              start_date, end_date,
              amount, discount_amount || 0, refund_amount || 0, final_amount ?? amount,
              memo || "", idempotency_key,
            ]
          : [
              member_id, branch_name, payment_date, payment_method, product_name,
              pass_type, pass_type === "COUNT" ? count_value : null,
              start_date, end_date,
              amount, discount_amount || 0, refund_amount || 0, final_amount ?? amount,
              memo || "",
            ];

        const [payRes]: any = await conn.query(insertSql, insertParams);

        // INSERT IGNORE + 중복 키: affectedRows=0 → members UPDATE 없이 반환
        if (idempotency_key && payRes.affectedRows === 0) {
          duplicatePayment = true;
          return; // 이미 처리된 요청이므로 members는 수정하지 않음
        }

        if (scheduled) {
          await conn.query(
            "UPDATE payments SET membership_pending = 1, scheduled_weekly_limit = ?, scheduled_has_uniform = ? WHERE payment_id = ?",
            [wkLimit ?? null, typeof renewal_uniform === "boolean" ? Number(renewal_uniform) : null, payRes.insertId]
          );
        }

        await conn.query(
          `SET @sbm_change_ref_type = 'payment', @sbm_change_ref_id = ?`,
          [payRes.insertId]
        );

        const memberUpdateParams: any[] = [product_name, pass_type];
        let memberUpdateSql = `UPDATE members SET product_name = ?, pass_type = ?`;
        if (wkLimit !== undefined) {
          memberUpdateSql += `, weekly_limit = ?`;
          memberUpdateParams.push(wkLimit);
        }
        memberUpdateSql += `, remaining_count = ?, start_date = ?, end_date = ?, status = 'ACTIVE' WHERE member_id = ?`;
        memberUpdateParams.push(remaining_count, start_date, end_date, member_id);
        if (!scheduled) await conn.query(memberUpdateSql, memberUpdateParams);
        if (!scheduled && body.schedule_renewal === true && typeof renewal_uniform === "boolean") {
          await conn.query("UPDATE members SET has_uniform = ? WHERE member_id = ?", [Number(renewal_uniform), member_id]);
        }

        if (new_locker) {
          const zone = String(new_locker.locker_zone || "A");
          const no = Number(new_locker.locker_no);
          const lockerEnd = new_locker.end_date || end_date;
          if (!/^\d{4}-\d{2}-\d{2}$/.test(lockerEnd) || lockerEnd < start_date) throw new Error("LOCKER_BAD_DATE");
          const [current] = await conn.query("SELECT branch_name, locker_no, name, gender FROM members WHERE member_id = ? FOR UPDATE", [member_id]);
          if (!current[0] || current[0].branch_name !== branch_name || current[0].locker_no) throw new Error("LOCKER_ASSIGNMENT_UNCLEAR");
          const [occupied] = await conn.query(
            `SELECT locker_id FROM lockers WHERE branch_name = ? AND member_id IS NOT NULL
             AND (member_id = ? OR (locker_no = ? AND (locker_zone = ? OR locker_zone IS NULL))) FOR UPDATE`,
            [branch_name, member_id, no, zone]
          );
          if (occupied.length) throw new Error("LOCKER_OCCUPIED");
          await conn.query(
            `INSERT INTO lockers (branch_name, locker_zone, locker_no, member_id, member_name, gender, start_date, end_date)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE member_id=VALUES(member_id), member_name=VALUES(member_name),
               gender=VALUES(gender), start_date=VALUES(start_date), end_date=VALUES(end_date)`,
            [branch_name, zone, no, member_id, current[0].name, current[0].gender, start_date, lockerEnd]
          );
          await conn.query("UPDATE members SET locker_no = ?, has_locker = 1 WHERE member_id = ?", [no, member_id]);
          await conn.query(
            `INSERT INTO member_histories (member_id, member_name, action_type, action_memo, new_value, created_by)
             VALUES (?, ?, 'LOCKER_ASSIGN', '재등록 시 락커 배정', ?, ?)`,
            [member_id, current[0].name, JSON.stringify({ locker_zone: zone, locker_no: no, start_date, end_date: lockerEnd }), user.login_id || "직원"]
          );
        }

        // 라커 기간 연장: extend_locker=true 이고 회원에게 라커가 있을 때만
        // 임의 배정·이용료 임의 생성 없음; 종료일만 갱신
        if (extend_locker && memberRows[0].locker_no) {
          const targetLockerEndDate = locker_end_date || end_date;
          const locker = String(memberRows[0].locker_no).trim().match(/^(?:(\p{L}+)-)?(\d+)$/u);
          const lockerZone = locker?.[1] && /^[A-Za-z]+$/.test(locker[1]) ? locker[1] : null;
          const [assignedLockers]: any = await conn.query(
            `SELECT locker_id, end_date FROM lockers
             WHERE branch_name = ? AND member_id = ? AND locker_no = ?
               AND (? IS NULL OR locker_zone = ?)
             FOR UPDATE`,
            [memberRows[0].branch_name || branch_name, member_id, locker ? Number(locker[2]) : null, lockerZone, lockerZone]
          );
          if (assignedLockers.length !== 1) {
            throw new Error("LOCKER_ASSIGNMENT_UNCLEAR");
          }
          await conn.query(
            `UPDATE lockers SET end_date = ? WHERE locker_id = ?`,
            [targetLockerEndDate, assignedLockers[0].locker_id]
          );
          await conn.query(
            `INSERT INTO member_histories (member_id, member_name, action_type, action_memo, old_value, new_value, created_by)
             VALUES (?, ?, 'LOCKER_EXTEND', ?, ?, ?, ?)`,
            [
              member_id, memberRows[0].name, "라커 기간 연장(재등록)",
              JSON.stringify({ locker_no: memberRows[0].locker_no, old_end_date: assignedLockers[0].end_date }),
              JSON.stringify({ locker_no: memberRows[0].locker_no, new_end_date: targetLockerEndDate }),
              "직원",
            ]
          );
        }
      }
    );

    return NextResponse.json({
      success: true,
      message: scheduled ? `재등록 예약 완료 · ${start_date}부터 사용` : "결제 등록 완료",
      scheduled, start_date, end_date, idempotent: duplicatePayment,
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("RENEWAL_START_CONFLICT:")) {
      const availableStart = error.message.slice("RENEWAL_START_CONFLICT:".length);
      return NextResponse.json({ success: false, message: `다른 회원권과 기간이 겹칩니다. ${availableStart} 이후로 시작일을 직접 선택해주세요.` }, { status: 409 });
    }
    if (error instanceof Error && ["LOCKER_BAD_DATE", "LOCKER_OCCUPIED"].includes(error.message)) {
      return NextResponse.json({ success: false, message: error.message === "LOCKER_BAD_DATE"
        ? "락커 종료일을 확인해주세요." : "락커가 이미 배정되어 있습니다. 빈 락커를 다시 선택해주세요." }, { status: 409 });
    }
    if (error instanceof Error && error.message === "LOCKER_ASSIGNMENT_UNCLEAR") {
      return NextResponse.json({ success: false, message: "연장할 라커를 확인할 수 없습니다. 회원 상세의 라커 탭에서 배정을 확인해주세요." }, { status: 409 });
    }
    console.error(error);
    return NextResponse.json({ success: false, message: "결제 등록 실패", error });
  }
}
