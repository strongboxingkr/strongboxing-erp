"use client";

import Link from "next/link";
import { useEffect, useState, useRef } from "react";
import AlertsFloating from "@/components/AlertsFloating";
import { getSharedDirectorPage, usesSharedBranchPages } from "@/lib/director-navigation";

const menuGroups = [
  {
    title: "홈",
    items: [
      ["대시보드", "/dashboard"],
      ["관장 대시보드", "/director-dashboard"],
      ["대표 모바일", "/mobile-owner"],
      ["관장 모바일", "/mobile-branch"],
    ],
  },
  {
    title: "회원",
    items: [
      ["회원관리", "/members"],
      ["회원권 관리", "/member-management"],
      ["재등록 관리", "/renewal"],
      ["기간 일괄 연장", "/bulk-extend"],
    ],
  },
  {
    title: "출석",
    items: [
      ["출석현황", "/attendance"],
      ["출석통계", "/attendance-analytics"],
    ],
  },
  {
    title: "락커",
    items: [
      ["락커 관리", "/lockers"],
    ],
  },
  {
    title: "예약·상담",
    items: [
      ["예약 등록", "/calendar"],
      ["예약 캘린더", "/naver-calendar"],
      ["예약 목록", "/naver-reservations"],
      ["상담 관리", "/crm"],
      ["재연락 상담", "/crm-alerts"],
    ],
  },
  {
    title: "결제·재무",
    items: [
      ["결제관리", "/payments"],
      ["회원 일일권 현황", "/day-passes"],
      ["매출", "/sales"],
      ["재무", "/finance"],
      ["재무 요약", "/finance-summary"],
      ["일일 마감", "/daily-closing"],
    ],
  },
  {
    title: "문자·공지",
    items: [
      ["문자관리", "/sms"],
      ["공지·일정 관리", "/notice-management"],
      ["공지사항", "/notice"],
      ["회원앱 소식", "/member-news"],
      ["마무리 운동", "/finishers"],
      ["알림센터", "/alerts-center"],
    ],
  },
  {
    title: "설정",
    items: [
      ["계정관리", "/users"],
      ["권한관리", "/permissions"],
      ["설정관리", "/settings"],
    ],
  },
];

const MOBILE_ONLY_PATHS = ["/mobile-owner", "/mobile-branch"];

export default function AppShell({
  title,
  children,
  embed,
}: {
  title: string;
  children: React.ReactNode;
  embed?: boolean;
}) {
  const [user, setUser] = useState<any>(null);
  const [allowedPaths, setAllowedPaths] = useState<string[]>([]);
  const [checked, setChecked] = useState(false);
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  const [isMobile, setIsMobile] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [currentPath, setCurrentPath] = useState("");

  useEffect(() => {
    const check = () => setIsMobile(window.innerWidth < 900);
    check();
    window.addEventListener("resize", check);
    return () => window.removeEventListener("resize", check);
  }, []);
  const lastCheckinId = useRef<number>(0);
  const monitorWin = useRef<Window | null>(null);

  useEffect(() => {
    const savedUser = localStorage.getItem("user");

    if (!savedUser) {
      location.href = "/login";
      return;
    }

    try {
      const parsedUser = JSON.parse(savedUser);
      setUser(parsedUser);
      loadPermissions(parsedUser.role);
    } catch (e) {
      localStorage.removeItem("user");
      location.href = "/login";
    }
  }, []);

  const loadPermissions = async (role: string) => {
    const res = await fetch("/api/permissions");

    if (res.status === 401) {
      localStorage.removeItem("user");
      location.href = "/login";
      return;
    }

    const data = await res.json();

    const paths =
      data.rows
        ?.filter((r: any) => r.role === role && r.can_view === "Y")
        .map((r: any) => r.path) || [];
    if (paths.includes("/attendance") && !paths.includes("/attendance-analytics")) {
      paths.push("/attendance-analytics");
    }

    setAllowedPaths(paths);

    const pathname = window.location.pathname;
    setCurrentPath(pathname);

    const currentGroup = menuGroups.find((group) =>
      group.items.some((item) => item[1] === pathname)
    );

    setOpenGroups(currentGroup ? [currentGroup.title] : ["홈"]);

    if (!paths.includes(pathname)) {
      if (usesSharedBranchPages(role)) {
        const fallback = paths.includes("/director-dashboard") ? "/director-dashboard"
          : menuGroups.flatMap((group) => group.items)
            .map(([, path]) => path).find((path) => paths.includes(path) && !getSharedDirectorPage(path));
        location.href = fallback || "/login";
        return;
      }
      location.href = paths.includes("/dashboard")
        ? "/dashboard"
        : paths.includes("/mobile-branch")
        ? "/mobile-branch"
        : "/login";
      return;
    }

    setChecked(true);
    startCheckinPolling();
  };

  const startCheckinPolling = () => {
    const poll = async () => {
      try {
        const res = await fetch("/api/recent-checkins");
        const data = await res.json();
        const newest = data.rows?.[0];
        if (newest && newest.attendance_id !== lastCheckinId.current) {
          if (lastCheckinId.current !== 0) {
            // 모니터 창 자동 열기 비활성화
          }
          lastCheckinId.current = newest.attendance_id;
        }
      } catch {}
    };
    poll();
    setInterval(poll, 8000);
  };

  const logout = async () => {
    localStorage.removeItem("user");
    await fetch("/api/logout", { method: "POST" }).catch(() => {}); // 서버 세션 쿠키도 종료
    location.href = "/login";
  };

  const toggleGroup = (title: string) => {
    setOpenGroups((prev) =>
      prev.includes(title)
        ? prev.filter((g) => g !== title)
        : [...prev, title]
    );
  };

  if (!user || !checked) return null;

  if (embed) {
    return <div style={{ padding: 0, margin: 0, background: "#fff", overflow: "hidden" }}>{children}</div>;
  }

  return (
    <div className="app-shell">
      {/* 모바일 상단 바 */}
      <div className="mobile-topbar">
        <button
          onClick={() => setSidebarOpen(true)}
          style={{ background: "none", border: "none", cursor: "pointer", padding: 4, display: "flex", alignItems: "center" }}
        >
          <svg width="22" height="22" viewBox="0 0 22 22" fill="none"><rect y="4" width="22" height="2" rx="1" fill="#374151"/><rect y="10" width="22" height="2" rx="1" fill="#374151"/><rect y="16" width="22" height="2" rx="1" fill="#374151"/></svg>
        </button>
        <span style={{ fontWeight: 800, fontSize: 16, letterSpacing: 0.5 }}>STRONG <span style={{ color: "var(--accent)" }}>ERP</span></span>
      </div>

      {/* 모바일 사이드바 오버레이 */}
      {isMobile && (
        <div className={`sidebar-overlay${sidebarOpen ? " mobile-open" : ""}`} onClick={() => setSidebarOpen(false)} />
      )}

      <aside className={`sidebar${isMobile && sidebarOpen ? " mobile-open" : ""}`}>
        <div className="logo">
          STRONG<span> ERP</span>
        </div>

        <div style={{ marginBottom: 12, padding: "8px 10px", background: "#F9FAFB", borderRadius: 8, border: "1px solid #E5E7EB" }}>
          <div style={{ fontWeight: 700, fontSize: 14, color: "#111827" }}>{user.name}</div>
          <div style={{ fontSize: 12, color: "#6B7280", marginTop: 2 }}>
            {user.role === "ADMIN" ? "관리자" : user.role === "OWNER" ? "대표" : user.role === "DIRECTOR" ? "관장" : user.role === "COACH" ? "코치" : user.role}
            {user.branch_name ? ` · ${user.branch_name}` : " · 전체지점"}
          </div>
        </div>

        <nav className="nav" style={{ flex: 1, overflowY: "auto" }}>
          {menuGroups.map((group) => {
            const visibleItems = group.items.filter((m) =>
              allowedPaths.includes(m[1]) &&
              (!usesSharedBranchPages(user.role) || !getSharedDirectorPage(m[1])) &&
              (!MOBILE_ONLY_PATHS.includes(m[1]) || isMobile)
            );

            if (visibleItems.length === 0) return null;

            const opened = openGroups.includes(group.title);

            return (
              <div key={group.title}>
                <button
                  className="menu-group-btn"
                  onClick={() => toggleGroup(group.title)}
                >
                  <span>{group.title}</span>
                  <span style={{ fontSize: 14, fontWeight: 400 }}>{opened ? "−" : "+"}</span>
                </button>

                {opened && (
                  <div className="submenu">
                    {visibleItems.map(([name, path]) => (
                      <Link href={path} key={path} className={currentPath === path ? "active" : ""} onClick={() => setSidebarOpen(false)}>
                        {name}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </nav>

        <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid #E5E7EB" }}>
          <button
            className="btn secondary"
            style={{ width: "100%", fontSize: 13, height: 36 }}
            onClick={logout}
          >
            로그아웃
          </button>
        </div>
      </aside>

      <main className="main">
        <div className="topbar">
          <div className="title">{title}</div>

          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <button
              className="btn"
              onClick={() => {
                window.open(
                  "/check-in",
                  "strong-kiosk",
                  "width=1280,height=900,menubar=no,toolbar=no,location=no,status=no"
                );
              }}
            >
              키오스크
            </button>

            <div className="badge">
              {user.role === "OWNER" ? "대표" : "관장"} /{" "}
              {user.branch_name || "전체지점"}
            </div>
          </div>
        </div>

        {children}
      </main>

      <AlertsFloating />

      {user.role === "OWNER" && <a
        href="https://strongboxing.kr/hq"
        target="_blank"
        rel="noopener noreferrer"
        title="홈페이지 관리"
        style={{
          position: "fixed",
          bottom: 28,
          right: 28,
          zIndex: 9000,
          width: 52,
          height: 52,
          borderRadius: "50%",
          background: "#D01E2E",
          color: "#fff",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          boxShadow: "0 4px 16px rgba(208,30,46,0.35)",
          textDecoration: "none",
          fontSize: 22,
          transition: "transform .15s, box-shadow .15s",
        }}
        onMouseEnter={e => {
          (e.currentTarget as HTMLElement).style.transform = "scale(1.1)";
          (e.currentTarget as HTMLElement).style.boxShadow = "0 6px 20px rgba(208,30,46,0.5)";
        }}
        onMouseLeave={e => {
          (e.currentTarget as HTMLElement).style.transform = "scale(1)";
          (e.currentTarget as HTMLElement).style.boxShadow = "0 4px 16px rgba(208,30,46,0.35)";
        }}
      >
        🏠
      </a>}
    </div>
  );
}
