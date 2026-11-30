import { NextResponse } from "next/server";
import pool from "@/lib/db";
import * as XLSX from "xlsx";
import { getUserFromRequest, isAdminOrOwner, canAccessBranch } from "@/lib/auth";

const cleanPhone = (v: any) =>
  String(v || "").replace(/[^0-9]/g, "");

const toDate = (v: any) => {
  if (!v) return null;

  if (typeof v === "number") {
    const d = XLSX.SSF.parse_date_code(v);
    if (!d) return null;
    return `${d.y}-${String(d.m).padStart(2, "0")}-${String(d.d).padStart(2, "0")}`;
  }

  const text = String(v).trim().replace(/\./g, "-").replace(/\//g, "-");
  if (!text) return null;

  const d = new Date(text);
  if (isNaN(d.getTime())) return null;

  return d.toISOString().slice(0, 10);
};

const getValue = (row: any, names: string[]) => {
  for (const name of names) {
    if (row[name] !== undefined && row[name] !== null && row[name] !== "") {
      return row[name];
    }
  }
  return "";
};

const normalizeGender = (v: any) => {
  const text = String(v || "").trim().toUpperCase();
  if (text === "M" || text === "남") return "남";
  if (text === "F" || text === "여") return "여";
  return "";
};

export async function POST(req: Request) {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!isAdminOrOwner(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const branchName = String(formData.get("branch_name") || "");

    if (!file) {
      return NextResponse.json({ success: false, message: "엑셀 파일이 없습니다." });
    }

    if (!branchName) {
      return NextResponse.json({ success: false, message: "지점을 선택해주세요." });
    }

    if (!canAccessBranch(user.role, user.branch_name, branchName)) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    const rows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: "" });

    let successCount = 0;
    let skipCount = 0;
    const skipReasons: string[] = [];

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex];
      const rowNum = rowIndex + 2; // 1-based Excel row (header = row 1)
      const name = String(getValue(row, ["회원명", "이름", "성명", "name"])).trim();
      const phone = cleanPhone(getValue(row, ["전화번호", "휴대폰", "연락처", "phone"]));

      // 출석번호: trim 후 숫자 1~8자리인지 검사. 문자·기호 포함 시 변환 없이 오류 처리
      const checkinCodeRaw = String(
        getValue(row, ["회원번호", "출석번호", "출석코드", "checkin_code"])
      ).trim();
      let checkinCode = "";
      let checkinCodeError = "";
      if (!checkinCodeRaw) {
        checkinCodeError = "출석번호 없음";
      } else if (!/^\d{1,8}$/.test(checkinCodeRaw)) {
        if (/\D/.test(checkinCodeRaw)) {
          checkinCodeError = `출석번호에 숫자 외 문자 포함(입력값: "${checkinCodeRaw}")`;
        } else {
          checkinCodeError = `출석번호 ${checkinCodeRaw.length}자리(최대 8자리 초과)`;
        }
      } else {
        checkinCode = checkinCodeRaw; // 앞자리 0 그대로 보존
      }

      if (!name || !phone || checkinCodeError) {
        skipCount++;
        const missing: string[] = [];
        if (!name) missing.push("회원명");
        if (!phone) missing.push("전화번호");
        if (checkinCodeError) missing.push(checkinCodeError);
        skipReasons.push(`${rowNum}행 제외: ${name || "(이름없음)"} — ${missing.join(", ")}`);
        continue;
      }

      const [candidates] = await pool.query<import("mysql2").RowDataPacket[]>(
        `
        SELECT member_id, name, phone, checkin_code
        FROM members
        WHERE branch_name = ?
          AND TRIM(name) = ?
        `,
        [branchName, name]
      );
      const identityMatches = candidates.filter(
        (member) => String(member.name).trim() === name && cleanPhone(member.phone) === phone
      );
      const matches = identityMatches.filter((member) => String(member.checkin_code).trim() === checkinCode);
      if (matches.length > 1) {
        skipCount++;
        skipReasons.push(`${rowNum}행 제외: ${name} — 지점·이름·전화번호·출석번호가 같은 회원이 여러 명입니다.`);
        continue;
      }
      const existingMember = matches[0];

      if (!existingMember && identityMatches.length > 0) {
        skipCount++;
        skipReasons.push(`${rowNum}행 제외: ${name} — 기존 회원의 출석번호와 일치하지 않습니다.`);
        continue;
      }

      const existingId = existingMember?.member_id ?? null;
      const [codeOwners] = await pool.query<import("mysql2").RowDataPacket[]>(
        "SELECT member_id FROM members WHERE branch_name = ? AND checkin_code = ? AND (? IS NULL OR member_id <> ?) LIMIT 1",
        [branchName, checkinCode, existingId, existingId]
      );
      if (codeOwners.length > 0) {
        skipCount++;
        skipReasons.push(`${rowNum}행 제외: ${name} — 같은 지점의 다른 회원이 쓰는 출석번호입니다.`);
        continue;
      }

      // 상태 파싱 (정지/휴회 → REST, 만료 → EXPIRED, 나머지 → ACTIVE)
      const statusRaw = String(getValue(row, ["상태", "회원상태", "status"]) || "").trim();
      const status =
        statusRaw === "정지" || statusRaw === "휴회" || statusRaw === "REST" ? "REST" :
        statusRaw === "만료" || statusRaw === "EXPIRED" ? "EXPIRED" : "ACTIVE";

      const productName = String(getValue(row, ["프로그램", "상품", "회원권", "product_name"])).trim();
      const remainingCount = Number(getValue(row, ["잔여횟수", "남은횟수", "remaining_count"]) || 0);
      const remainDaysRaw = String(getValue(row, ["잔여일", "남은일"]) || "").trim();
      // 횟수제한: "주2회" 형태 or 숫자 (우리 엑셀 다운로드 형식)
      const weeklyLimitRaw = String(getValue(row, ["횟수제한", "주N회", "주회", "weekly_limit"]) || "").trim();
      let weeklyLimit: number | null = null;
      if (weeklyLimitRaw) {
        const wm = weeklyLimitRaw.match(/(\d+)/);
        weeklyLimit = wm ? Math.min(parseInt(wm[1]), 7) : null;
      }
      // pass_type 추론: 잔여횟수 필드가 채워져 있으면 COUNT, 잔여일 필드가 채워져 있으면 PERIOD
      let passType: string;
      const hasRemainingCount = getValue(row, ["잔여횟수", "남은횟수", "remaining_count"]) !== "";
      const hasRemainDays = remainDaysRaw !== "";
      if (hasRemainingCount) {
        passType = "COUNT";
      } else if (hasRemainDays) {
        passType = "PERIOD";
      } else {
        passType = weeklyLimit !== null ? "COUNT" : "PERIOD";
      }

      // 중복 체크: 중복이면 업데이트, 없으면 신규 등록
      if (existingMember) {
        // 이미 존재하는 회원 → 상품/날짜/횟수/상태 업데이트 (재등록 처리)
        await pool.query(
          `UPDATE members SET
            product_name = COALESCE(NULLIF(?, ''), product_name),
            pass_type = ?,
            weekly_limit = ?,
            remaining_count = ?,
            start_date = COALESCE(?, start_date),
            end_date = COALESCE(?, end_date),
            status = ?
          WHERE member_id = ?`,
          [
            productName || null,
            passType,
            weeklyLimit,
            remainingCount,
            toDate(getValue(row, ["시작일", "등록일", "start_date"])),
            toDate(getValue(row, ["종료일", "만료일", "end_date"])),
            status,
            existingId,
          ]
        );
        successCount++;
        continue;
      }

      const [noRows]: any = await pool.query(
        `
        SELECT COALESCE(MAX(CAST(member_no AS UNSIGNED)), 0) + 1 AS next_member_no
        FROM members
        WHERE branch_name = ?
          AND member_no REGEXP '^[0-9]+$'
        `,
        [branchName]
      );

      const nextMemberNo = String(noRows[0].next_member_no);

      await pool.query(
        `
        INSERT INTO members (
          branch_name,
          member_no,
          name,
          phone,
          emergency_contact,
          checkin_code,
          product_name,
          pass_type,
          weekly_limit,
          remaining_count,
          start_date,
          end_date,
          status,
          memo,
          locker_no,
          gender,
          birth_date,
          join_date,
          staff_name,
          checkin_sms_enabled,
          checkout_sms_enabled
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        [
          branchName,
          nextMemberNo,
          name,
          phone,
          cleanPhone(getValue(row, ["비상연락처", "보호자", "보호자연락처", "emergency_contact"])) || null,
          checkinCode,
          productName || null,
          passType,
          weeklyLimit,
          remainingCount,
          toDate(getValue(row, ["시작일", "등록일", "start_date"])),
          toDate(getValue(row, ["종료일", "만료일", "end_date"])),
          status,
          String(getValue(row, ["메모", "memo"]) || ""),
          String(getValue(row, ["락카번호", "락커번호", "locker_no"]) || "") || null,
          normalizeGender(getValue(row, ["성별", "gender"])),
          toDate(getValue(row, ["생년월일", "생일", "birth_date"])),
          toDate(getValue(row, ["가입일", "join_date"])) || toDate(getValue(row, ["시작일", "등록일", "start_date"])),
          String(getValue(row, ["담당자", "staff_name"]) || "") || null,
          getValue(row, ["문자수신", "checkin_sms_enabled"]) === "1" || getValue(row, ["문자수신", "checkin_sms_enabled"]) === 1 ? 1 : 0,
          0,
        ]
      );

      successCount++;
    }

    return NextResponse.json({
      success: true,
      message: `회원 업로드 완료: ${successCount}명 처리, ${skipCount}명 제외`,
      successCount,
      skipCount,
      ...(skipReasons.length > 0 ? { skipReasons } : {}),
    });
  } catch (error) {
    console.error(error);
    return NextResponse.json({
      success: false,
      message: "회원 엑셀 업로드 실패",
      error,
    });
  }
}
