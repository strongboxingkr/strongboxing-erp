"use client";

import { useEffect, useState } from "react";
import { Bar, BarChart, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import AppShell from "@/components/AppShell";
import { apiFetch } from "@/lib/api";

type Counts = { dates: number[]; hours: number[]; weekdays: number[][]; total: number };
const branchColors = ["#2563eb", "#0f766e", "#7c3aed", "#b45309", "#be185d"];
const weekdayLabels = ["일", "월", "화", "수", "목", "금", "토"];
const formatCount = (count: number) => count.toLocaleString("ko-KR");
type Analytics = {
  allBranches: boolean;
  dates: string[];
  overall: Counts;
  branches: Array<Counts & { name: string }>;
};

function dateInKorea(daysAgo = 0) {
  return new Date(Date.now() + 9 * 3_600_000 - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

export default function AttendanceAnalyticsPage() {
  const [range, setRange] = useState(() => ({ start: dateInKorea(6), end: dateInKorea() }));
  const [view, setView] = useState<"hours" | "dates" | "compare" | "absence">("hours");
  const [weekday, setWeekday] = useState(-1);
  const [branch, setBranch] = useState("");
  const [data, setData] = useState<Analytics | null>(null);
  const [error, setError] = useState("");
  const { start, end } = range;

  useEffect(() => {
    const controller = new AbortController();
    setData(null);
    setError("");
    if (!start || !end || start > end) {
      setError("시작일과 종료일을 확인해주세요.");
      return;
    }
    const params = new URLSearchParams({ start, end });
    async function load() {
      try {
        const response = await apiFetch(`/api/attendance/analytics?${params}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message);
        if (!controller.signal.aborted) setData(result);
      } catch (error) {
        if (!controller.signal.aborted) {
          setError(error instanceof Error ? error.message : "출석통계를 불러오지 못했습니다.");
        }
      }
    }
    void load();
    return () => controller.abort();
  }, [start, end]);

  const selectedBranch = data?.branches.find((item) => item.name === branch);
  const counts = selectedBranch ?? data?.overall;
  const values = view === "hours" || view === "dates" ? counts?.[view] ?? [] : [];
  const chartRows = values.map((count, index) => ({
    label: view === "hours" ? `${String(index).padStart(2, "0")}:00` : data?.dates[index] || "",
    count,
  }));
  const busiest = chartRows.reduce<(typeof chartRows)[number] | undefined>(
    (peak, row) => !peak || row.count > peak.count ? row : peak, undefined,
  );
  const branchTotal = data?.branches.reduce((sum, item) => sum + item.total, 0) ?? 0;
  let shareStart = 0;
  const branchShares = data?.branches.map((item, index) => {
    const share = branchTotal ? item.total / branchTotal * 100 : 0;
    const start = shareStart;
    shareStart += share;
    return { ...item, share, start, end: shareStart, color: branchColors[index % branchColors.length] };
  }) ?? [];
  const availableWeekdays = new Set(data?.dates.map((day) => new Date(day).getUTCDay()));
  const selectedWeekday = availableWeekdays.has(weekday) ? weekday : -1;
  const comparedBranches = branchShares.map((item) => ({
    name: item.name,
    color: item.color,
    hours: selectedWeekday === -1 ? item.hours : item.weekdays[selectedWeekday],
  }));
  const comparedHours = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, "0")}:00`,
    counts: comparedBranches.map((item) => item.hours[hour] || 0),
  }));
  const occupiedHours = comparedHours.filter((row) => row.counts.some((count) => count > 0));
  const comparisonChart = occupiedHours.length
    ? comparedHours.slice(occupiedHours[0].hour, occupiedHours[occupiedHours.length - 1].hour + 1)
    : [];

  return (
    <AppShell title="출석통계">
      <style>{`
        .attendance-filters { padding:20px; display:flex; flex-wrap:wrap; align-items:end; gap:12px; }
        .attendance-presets, .attendance-views { display:flex; flex-wrap:wrap; gap:8px; }
        .attendance-chart-card { padding:20px; min-width:0; }
        .attendance-chart-plot { width:100%; min-width:0; height:230px; }
        .attendance-date-range { display:flex; gap:12px; min-width:0; }
        .attendance-date-range label { display:grid; gap:4px; min-width:0; }
        .attendance-date-display { display:none; }
        .attendance-branch-chart { display:flex; align-items:center; flex-wrap:wrap; gap:16px 24px; }
        .attendance-donut { display:grid; place-items:center; width:156px; height:156px; border-radius:50%; margin-inline:auto; }
        .attendance-donut-center { display:grid; place-content:center; text-align:center; width:108px; height:108px; border-radius:50%; background:var(--panel); }
        .attendance-branch-legend { flex:1 1 220px; list-style:none; padding:0; margin:0; }
        .attendance-branch-option { display:flex; align-items:center; gap:8px; width:100%; min-height:40px; padding:6px 8px; border:0; border-radius:6px; background:transparent; color:var(--text); text-align:left; font:inherit; cursor:pointer; }
        .attendance-branch-option:hover, .attendance-branch-option[aria-pressed="true"] { background:var(--panel2); }
        .attendance-branch-dot { width:10px; height:10px; border-radius:50%; flex-shrink:0; }
        .attendance-branch-value { margin-left:auto; font-variant-numeric:tabular-nums; white-space:nowrap; }
        @media (max-width:640px) {
          .attendance-filters { padding:12px; gap:8px; }
          .attendance-presets, .attendance-views { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; }
          .attendance-presets { flex:1 1 100%; grid-template-columns:repeat(3,minmax(0,1fr)); }
          .attendance-presets > .btn, .attendance-views > .btn { min-width:0; min-height:40px; padding:5px 4px; font-size:13px; }
          .attendance-chart-card { padding:12px; }
          .attendance-chart-plot { height:190px; }
          .attendance-chart-card h2 { font-size:16px; margin-bottom:4px; }
          .attendance-chart-card p { margin:6px 0; font-size:13px; }
          .attendance-date-range {
            display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); flex:1 1 100%;
          }
          .attendance-date-field { position:relative; display:block; min-width:0; }
          .attendance-date-display {
            display:grid; place-items:center; min-height:44px; border:1px solid var(--line);
            border-radius:8px; background:#fff; color:var(--text); font-size:16px;
            font-variant-numeric:tabular-nums;
          }
          .attendance-date-field:focus-within .attendance-date-display {
            outline:2px solid var(--accent); outline-offset:2px;
          }
          .attendance-date-field input[type="date"].input {
            position:absolute; inset:0; box-sizing:border-box; width:100%; height:100%;
            min-width:0; max-width:100%; margin:0; opacity:0; font-size:16px;
          }
        }
      `}</style>
      <div style={{ maxWidth: 1120, margin: "0 auto", display: "grid", gap: 16 }}>
        {view !== "absence" && <div className="card attendance-filters">
          <div className="attendance-date-range">
            <label>
              시작일
              <span className="attendance-date-field">
                <span className="attendance-date-display" aria-hidden="true">{start || "날짜 선택"}</span>
                <input className="input" type="date" value={start} max={end || dateInKorea()} onChange={(event) => setRange({ start: event.target.value, end })} />
              </span>
            </label>
            <label>
              종료일
              <span className="attendance-date-field">
                <span className="attendance-date-display" aria-hidden="true">{end || "날짜 선택"}</span>
                <input className="input" type="date" value={end} min={start} max={dateInKorea()} onChange={(event) => setRange({ start, end: event.target.value })} />
              </span>
            </label>
          </div>
          <div className="attendance-presets">{[1, 7, 30].map((days) => (
            <button key={days} type="button" className="btn secondary" onClick={() => setRange({ start: dateInKorea(days - 1), end: dateInKorea() })}>
              {days === 1 ? "오늘" : `최근 ${days}일`}
            </button>
          ))}</div>
          {data?.allBranches && view !== "compare" && (
            <label>지점<select className="input" value={selectedBranch?.name ?? ""} onChange={(event) => setBranch(event.target.value)}>
              <option value="">전체 지점</option>
              {data.branches.map((item) => <option key={item.name}>{item.name}</option>)}
            </select></label>
          )}
        </div>}
        <div className="attendance-views" aria-label="출석통계 보기" role="group">
          <button type="button" className={view === "hours" ? "btn" : "btn secondary"} aria-pressed={view === "hours"} onClick={() => setView("hours")}>시간대별</button>
          <button type="button" className={view === "dates" ? "btn" : "btn secondary"} aria-pressed={view === "dates"} onClick={() => setView("dates")}>날짜별</button>
          {data?.allBranches && <button type="button" className={view === "compare" ? "btn" : "btn secondary"} aria-pressed={view === "compare"} onClick={() => setView("compare")}>지점별 혼잡 시간</button>}
          <button type="button" className={view === "absence" ? "btn" : "btn secondary"} aria-pressed={view === "absence"} onClick={() => setView("absence")}>장기 미출석</button>
        </div>
        {view !== "absence" && error && <p role="alert">{error}</p>}
        {view !== "absence" && !data && !error && <p role="status">출석통계를 불러오는 중입니다.</p>}
        {view === "absence" && <AbsenceList />}
        {view === "compare" && data?.allBranches && (
          <section className="card attendance-chart-card">
            <h2>지점별 혼잡 시간</h2>
            <p>조회 기간의 시간대별 첫 입장을 지점별로 비교합니다.</p>
            <label>요일 <select className="input" value={selectedWeekday} onChange={(event) => setWeekday(Number(event.target.value))}>
              <option value={-1}>전체 요일</option>
              {weekdayLabels.map((label, index) => availableWeekdays.has(index) && <option key={label} value={index}>{label}요일</option>)}
            </select></label>
            {comparisonChart.length ? (
              <div className="attendance-chart-plot" style={{ marginTop: 12 }} aria-hidden="true">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart accessibilityLayer={false} data={comparisonChart} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
                    <XAxis dataKey="label" minTickGap={16} tick={{ fontSize: 11 }} />
                    <YAxis width={32} allowDecimals={false} tick={{ fontSize: 11 }} />
                    <Tooltip formatter={(value) => `${formatCount(Number(value))}명`} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    {comparedBranches.map((item, index) => (
                      <Bar key={item.name} name={item.name} dataKey={`counts[${index}]`} fill={item.color} isAnimationActive={false} />
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : <p>이 기간과 요일에 출석 기록이 없습니다.</p>}
            <ul style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(145px, 100%), 1fr))", gap: 8, listStyle: "none", padding: 0 }}>
              {comparedBranches.map((item) => {
                const hours = item.hours;
                const peak = Math.max(0, ...hours);
                const hour = hours.indexOf(peak);
                return <li key={item.name} style={{ padding: 12, background: "var(--panel2)", borderRadius: 8 }}>
                  <strong>{item.name}</strong>
                  <div>{peak ? `${String(hour).padStart(2, "0")}:00 · ${formatCount(peak)}명` : "입장 기록 없음"}</div>
                </li>;
              })}
            </ul>
            <details>
              <summary>시간대별 인원 보기</summary>
              <div style={{ overflowX: "auto", marginTop: 12 }}>
                <table style={{ minWidth: "100%" }}>
                  <thead><tr><th scope="col">시간대</th>{data.branches.map((item) => <th key={item.name} scope="col">{item.name}</th>)}</tr></thead>
                  <tbody>{comparedHours.map((row) => (
                    <tr key={row.hour}><th scope="row">{row.label}</th>
                      {comparedBranches.map((item, index) => <td key={item.name} style={{ textAlign: "center" }}>{formatCount(row.counts[index])}명</td>)}
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            </details>
          </section>
        )}
        {(view === "hours" || view === "dates") && data && counts && (
          <>
            <section className="card attendance-chart-card">
              <h2 style={{ marginTop: 0 }}>{view === "hours" ? "시간대별 입장" : "날짜별 출석"} · 누적 {counts.total.toLocaleString("ko-KR")}명</h2>
              <p style={{ color: "var(--muted)" }}>회원별 하루 첫 입장을 집계합니다.</p>
              {counts.total === 0 ? <p>선택한 기간에 출석 기록이 없습니다.</p> : (
                <>
                  {busiest && <p><strong>가장 붐빈 {view === "hours" ? "시간대" : "날짜"}</strong> · {busiest.label} · {formatCount(busiest.count)}명</p>}
                  <div className="attendance-chart-plot" aria-hidden="true">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart accessibilityLayer={false} data={chartRows} margin={{ top: 5, right: 5, bottom: 0, left: 0 }}>
                        <XAxis dataKey="label" minTickGap={18} tick={{ fontSize: 11 }} tickFormatter={(label: string) => view === "dates" ? label.slice(5) : label} />
                        <YAxis width={32} allowDecimals={false} tick={{ fontSize: 11 }} />
                        <Tooltip formatter={(value) => [`${formatCount(Number(value))}명`, "출석"]} />
                        <Bar dataKey="count" fill="#2563eb" radius={[4, 4, 0, 0]} isAnimationActive={false} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <details>
                    <summary>정확한 인원 보기</summary>
                    <table style={{ width: "100%", borderCollapse: "collapse" }}>
                      <thead><tr><th scope="col" style={{ width: 120, textAlign: "left" }}>{view === "hours" ? "시간대" : "날짜"}</th><th scope="col" style={{ textAlign: "right" }}>출석 인원</th></tr></thead>
                      <tbody>
                        {values.map((count, index) => (
                          <tr key={index} style={{ borderTop: "1px solid var(--border)" }}>
                            <th scope="row" style={{ padding: "9px 8px 9px 0", textAlign: "left", fontWeight: 500 }}>
                              {view === "hours" ? `${String(index).padStart(2, "0")}:00` : data.dates[index]}
                            </th>
                            <td style={{ textAlign: "right" }}>{formatCount(count)}명</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                </>
              )}
            </section>
            {data.allBranches && data.branches.length > 0 && (
              <section className="card attendance-chart-card">
                <h2 style={{ marginTop: 0 }}>지점별 출석</h2>
                <div className="attendance-branch-chart">
                  <div className="attendance-donut" style={{ background: branchTotal
                    ? `conic-gradient(${branchShares.map((item) => `${item.color} ${item.start}% ${item.end}%`).join(", ")})`
                    : "var(--line)" }}>
                    <div className="attendance-donut-center"><strong>{formatCount(branchTotal)}명</strong><span>전체 지점</span></div>
                  </div>
                  <ul className="attendance-branch-legend">
                    {branchShares.map((item) => (
                      <li key={item.name}>
                        <button type="button" className="attendance-branch-option" aria-pressed={selectedBranch?.name === item.name} onClick={() => setBranch(selectedBranch?.name === item.name ? "" : item.name)}>
                          <span className="attendance-branch-dot" style={{ background: item.color }} aria-hidden="true" />
                          <span>{item.name}</span>
                          <span className="attendance-branch-value">{formatCount(item.total)}명 · {item.share.toFixed(0)}%</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </AppShell>
  );
}

type AbsentMember = {
  member_id: number;
  name: string;
  phone: string | null;
  branch_name: string;
  product_name: string | null;
  end_date: string;
  last_visit: string | null;
};

function AbsenceList() {
  const [days, setDays] = useState(7);
  const [branch, setBranch] = useState("");
  const [members, setMembers] = useState<AbsentMember[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    setMembers(null);
    setError("");
    async function load() {
      try {
        const response = await apiFetch(`/api/attendance/analytics?view=absence&days=${days}`, { signal: controller.signal });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message);
        if (!controller.signal.aborted) setMembers(result.members);
      } catch (error) {
        if (!controller.signal.aborted) setError(error instanceof Error ? error.message : "미출석 목록을 불러오지 못했습니다.");
      }
    }
    void load();
    return () => controller.abort();
  }, [days]);

  const branches = [...new Set(members?.map((member) => member.branch_name))];
  const selectedBranch = branches.includes(branch) ? branch : "";
  const filtered = members?.filter((member) => !selectedBranch || member.branch_name === selectedBranch);

  return (
    <section className="card" style={{ padding: 20 }}>
      <h2>장기 미출석 회원</h2>
      <p>현재 이용 가능한 회원권이 있고, 선택한 일수 이상 입장 기록이 없는 회원입니다.</p>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <label>미출석 기간 <select className="input" value={days} onChange={(event) => setDays(Number(event.target.value))}>
          <option value={7}>7일 이상</option><option value={14}>14일 이상</option>
        </select></label>
        {branches.length > 1 && <label>지점 <select className="input" value={selectedBranch} onChange={(event) => setBranch(event.target.value)}>
          <option value="">전체</option>{branches.map((name) => <option key={name}>{name}</option>)}
        </select></label>}
      </div>
      {error && <p role="alert">{error}</p>}
      {!members && !error && <p role="status">미출석 목록을 불러오는 중입니다.</p>}
      {filtered && <p>{filtered.length}명</p>}
      {!!filtered?.length && (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", minWidth: 560 }}>
            <thead><tr>{["회원", "지점", "회원권", "만료일", "최근 출석", "연락처"].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead>
            <tbody>{filtered.map((member) => (
              <tr key={member.member_id}>
                <td><a href={`/member-detail?member_id=${member.member_id}`}>{member.name}</a></td>
                <td>{member.branch_name}</td><td>{member.product_name || "—"}</td><td>{member.end_date}</td>
                <td>{member.last_visit || "기록 없음"}</td>
                <td>{member.phone ? <a href={`tel:${member.phone.replace(/[^\d+]/g, "")}`}>{member.phone}</a> : "—"}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
