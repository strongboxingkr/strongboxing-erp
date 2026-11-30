import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import pool from "@/lib/db";
import * as XLSX from "xlsx";
import type { PoolConnection, ResultSetHeader, RowDataPacket } from "mysql2/promise";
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
  let connection: PoolConnection | undefined;
  try {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!isAdminOrOwner(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    const branchName = String(formData.get("branch_name") || "");
    const apply = formData.get("mode") === "apply";
    const selected = new Set(formData.getAll("selection").map(String));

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
    if (apply && !selected.size) {
      return NextResponse.json({ success: false, message: "적용할 행을 선택해주세요." }, { status: 400 });
    }
    if (apply) {
      connection = await pool.getConnection();
      await connection.beginTransaction();
    }
    const db = connection ?? pool;

    let successCount = 0;
    let unchangedCount = 0;
    let skipCount = 0;
    const skipReasons: string[] = [];
    const preview: Array<{ row: number; name: string; kind: "new" | "update"; key: string; changes: Array<{ field: string; before: unknown; after: unknown }> }> = [];
    const fileCodes = new Map<string, number>();
    const readCode = (row: any) => String(getValue(row, ["회원번호", "출석번호", "출석코드", "checkin_code"])).trim();
    for (const row of rows) {
      const code = readCode(row);
      if (code) fileCodes.set(code, (fileCodes.get(code) ?? 0) + 1);
    }

    for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
      const row = rows[rowIndex];
      const rowNum = rowIndex + 2; // 1-based Excel row (header = row 1)
      const name = String(getValue(row, ["회원명", "이름", "성명", "name"])).trim();
      const phone = cleanPhone(getValue(row, ["전화번호", "휴대폰", "연락처", "phone"]));

      // 출석번호: trim 후 숫자 1~8자리인지 검사. 문자·기호 포함 시 변환 없이 오류 처리
      const checkinCodeRaw = readCode(row);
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

      if ((fileCodes.get(checkinCode) ?? 0) > 1) {
        skipCount++;
        skipReasons.push(`${rowNum}행 제외: ${name} — 엑셀에 같은 출석번호가 여러 번 나옵니다.`);
        continue;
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

      const [candidates] = await db.query<RowDataPacket[]>(
        `
        SELECT member_id, name, phone, checkin_code, product_name, pass_type, weekly_limit,
               remaining_count, start_date, end_date, status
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
      const [codeOwners] = await db.query<RowDataPacket[]>(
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
      const remainingRaw = getValue(row, ["잔여횟수", "남은횟수", "remaining_count"]);
      const remainingCount = Number(remainingRaw || 0);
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
      const hasRemainingCount = remainingRaw !== "";
      const hasRemainDays = remainDaysRaw !== "";
      if (hasRemainingCount) {
        passType = "COUNT";
      } else if (hasRemainDays) {
        passType = "PERIOD";
      } else {
        passType = weeklyLimit !== null ? "COUNT" : "PERIOD";
      }

      const startDate = toDate(getValue(row, ["시작일", "등록일", "start_date"]));
      const endDate = toDate(getValue(row, ["종료일", "만료일", "end_date"]));
      if (hasRemainingCount && (!Number.isSafeInteger(remainingCount) || remainingCount < 0)) {
        skipCount++;
        skipReasons.push(`${rowNum}행 제외: ${name} — 잔여 횟수가 올바르지 않습니다.`);
        continue;
      }

      const fields = [
        ["product_name", "상품", productName || null],
        ["pass_type", "회원권 종류", hasRemainingCount || hasRemainDays || weeklyLimit !== null ? passType : null],
        ["weekly_limit", "주간 제한", weeklyLimit],
        ["remaining_count", "잔여 횟수", hasRemainingCount ? remainingCount : null],
        ["start_date", "시작일", startDate],
        ["end_date", "종료일", endDate],
        ["status", "상태", statusRaw ? status : null],
      ] as const;
      const changed = fields.filter(([column, , value]) =>
        value !== null && (!existingMember || String(existingMember[column] ?? "") !== String(value))
      );
      if (existingMember && !changed.length) {
        unchangedCount++;
        continue;
      }
      const changes: (typeof preview)[number]["changes"] = changed.map(
        ([column, label, after]) => ({ field: label, before: existingMember?.[column] ?? null, after })
      );
      if (!existingMember) {
        changes.unshift(
          { field: "전화번호", before: null, after: phone },
          { field: "출석번호", before: null, after: checkinCode }
        );
      }
      const key = createHash("sha256").update(JSON.stringify([branchName, rowNum, row, existingId, changes])).digest("hex");
      if (!apply) {
        preview.push({ row: rowNum, name, kind: existingMember ? "update" : "new", key, changes });
        continue;
      }
      if (!selected.has(key)) continue;

      if (existingMember) {
        const [result] = await db.query<ResultSetHeader>(
          `UPDATE members SET ${changed.map(([column]) => column + " = ?").join(", ")}
           WHERE member_id = ? AND branch_name = ? AND name <=> ? AND phone <=> ? AND checkin_code <=> ?
             AND ${fields.map(([column]) => column + " <=> ?").join(" AND ")}`,
          [
            ...changed.map(([, , value]) => value),
            existingId, branchName, existingMember.name, existingMember.phone, existingMember.checkin_code,
            ...fields.map(([column]) => existingMember[column] ?? null),
          ]
        );
        if (result.affectedRows) successCount++;
        continue;
      }

      const [currentOwners] = await db.query<RowDataPacket[]>(
        "SELECT member_id FROM members WHERE branch_name = ? AND checkin_code = ? FOR UPDATE",
        [branchName, checkinCode]
      );
      if (currentOwners.length) continue;

      const [noRows] = await db.query<RowDataPacket[]>(
        `
        SELECT COALESCE(MAX(CAST(member_no AS UNSIGNED)), 0) + 1 AS next_member_no
        FROM members
        WHERE branch_name = ?
          AND member_no REGEXP '^[0-9]+$'
        `,
        [branchName]
      );

      const nextMemberNo = String(noRows[0].next_member_no);

      await db.query(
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

    await connection?.commit();
    return NextResponse.json({
      success: true,
      message: `회원 업로드 완료: ${successCount}명 처리, ${skipCount}명 제외`,
      successCount,
      skipCount,
      unchangedCount,
      preview,
      unappliedCount: apply ? selected.size - successCount : 0,
      ...(skipReasons.length > 0 ? { skipReasons } : {}),
    });
  } catch (error) {
    await connection?.rollback().catch((rollbackError) => console.error(rollbackError));
    console.error(error);
    return NextResponse.json({
      success: false,
      message: "회원 엑셀 업로드 실패",
    }, { status: 500 });
  } finally {
    connection?.release();
  }
}
