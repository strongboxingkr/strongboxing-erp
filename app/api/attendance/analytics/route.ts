import { NextResponse } from "next/server";
import type { RowDataPacket } from "mysql2";
import { getUserFromRequest, isAdminOrOwner } from "@/lib/auth";
import pool from "@/lib/db";
import { kstToday } from "@/lib/membership-ops";

const dayMs = 86_400_000;

function dateMillis(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
}

function createCounts(days: number) {
  return { dates: Array<number>(days).fill(0), hours: Array<number>(24).fill(0), weekdays: Array.from({ length: 7 }, () => Array<number>(24).fill(0)), total: 0 };
}

export async function GET(req: Request) {
  try {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ message: "로그인이 필요합니다." }, { status: 401 });

    const allBranches = isAdminOrOwner(user.role);
    const [permissions] = await pool.query<RowDataPacket[]>(
      `SELECT 1 FROM role_permissions rp JOIN menus m ON rp.menu_id = m.menu_id
       WHERE rp.role = ? AND m.path = '/attendance' AND rp.can_view = 'Y' LIMIT 1`,
      [user.role]
    );
    if (!permissions.length || (!allBranches && !user.branch_name)) {
      return NextResponse.json({ message: "출석통계 조회 권한이 없습니다." }, { status: 403 });
    }

    const { searchParams } = new URL(req.url);
    const today = kstToday();
    if (searchParams.get("view") === "absence") {
      const days = Number(searchParams.get("days") ?? "7");
      if (days !== 7 && days !== 14) {
        return NextResponse.json({ message: "7일 또는 14일을 선택해주세요." }, { status: 400 });
      }
      const cutoff = new Date(Date.parse(today) - days * dayMs).toISOString().slice(0, 10);
      const [members] = await pool.query<RowDataPacket[]>(
        `SELECT m.member_id, m.name, m.phone, m.branch_name, m.product_name, m.end_date,
                (SELECT DATE(MAX(a.checkin_time)) FROM attendance a
                 WHERE a.member_id = m.member_id AND a.result = 'SUCCESS') AS last_visit
         FROM members m
         WHERE m.status = 'ACTIVE' AND m.pass_type IN ('COUNT', 'PERIOD')
           AND m.end_date >= ? AND (m.pass_type <> 'COUNT' OR m.remaining_count > 0)
           AND COALESCE(m.start_date, m.join_date) <= ?
           ${allBranches ? "" : "AND m.branch_name = ?"}
         HAVING last_visit IS NULL OR last_visit <= ?
         ORDER BY m.branch_name, last_visit, m.name`,
        allBranches ? [today, cutoff, cutoff] : [today, cutoff, user.branch_name, cutoff]
      );
      return NextResponse.json({ members });
    }
    const endDate = searchParams.get("end") ?? today;
    const startDate = searchParams.get("start") ?? endDate;
    const start = dateMillis(startDate);
    const end = dateMillis(endDate);
    const days = (end - start) / dayMs + 1;
    if (!Number.isInteger(days) || days < 1 || days > 366 || endDate > today) {
      return NextResponse.json({ message: "오늘까지 최대 366일의 기간을 선택해주세요." }, { status: 400 });
    }

    const attendanceQuery = pool.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(a.checkin_time, '%Y-%m-%d') AS visit_date,
              COALESCE(NULLIF(a.branch_name, ''), NULLIF(m.branch_name, ''), '미지정') AS branch,
              a.member_id, HOUR(MIN(a.checkin_time)) AS hour
       FROM attendance a
       LEFT JOIN members m ON m.member_id = a.member_id
       WHERE a.result = 'SUCCESS' AND a.member_id IS NOT NULL
         AND a.checkin_time >= ? AND a.checkin_time < DATE_ADD(?, INTERVAL 1 DAY)
         ${allBranches ? "" : "AND COALESCE(NULLIF(a.branch_name, ''), m.branch_name) = ?"}
       GROUP BY visit_date, branch, a.member_id
       ORDER BY visit_date, hour`,
      allBranches ? [startDate, endDate] : [startDate, endDate, user.branch_name]
    );
    const branchQuery = allBranches
      ? pool.query<RowDataPacket[]>(
        "SELECT option_name FROM settings_options WHERE option_type = 'BRANCH' AND use_yn = 'Y'"
      ).then(([options]) => options.map((option) => String(option.option_name)))
      : Promise.resolve([user.branch_name]);
    const [[rows], branchNames] = await Promise.all([attendanceQuery, branchQuery]);

    const overall = createCounts(days);
    const branches = new Map<string, ReturnType<typeof createCounts>>();
    for (const name of branchNames) branches.set(name, createCounts(days));
    const seen = new Set<string>();
    let visitDate = "";
    for (const row of rows) {
      if (visitDate !== row.visit_date) {
        visitDate = row.visit_date;
        seen.clear();
      }
      const day = (Date.parse(visitDate) - start) / dayMs;
      const weekday = new Date(visitDate).getUTCDay();
      const branch = branches.get(row.branch) ?? createCounts(days);
      branches.set(row.branch, branch);
      branch.dates[day]++;
      branch.hours[row.hour]++;
      branch.weekdays[weekday][row.hour]++;
      branch.total++;
      const memberId = String(row.member_id);
      if (!seen.has(memberId)) {
        seen.add(memberId);
        overall.dates[day]++;
        overall.hours[row.hour]++;
        overall.weekdays[weekday][row.hour]++;
        overall.total++;
      }
    }

    return NextResponse.json({
      allBranches,
      dates: Array.from({ length: days }, (_, i) => new Date(start + i * dayMs).toISOString().slice(0, 10)),
      overall,
      branches: [...branches].map(([name, counts]) => ({ name, ...counts }))
        .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, "ko")),
    });
  } catch (error) {
    console.error("출석통계 조회 실패", error);
    return NextResponse.json({ message: "출석통계를 불러오지 못했습니다." }, { status: 500 });
  }
}
