"use client";

import { useEffect, useRef, useState } from "react";
import AppShell from "@/components/AppShell";
import { apiFetch } from "@/lib/api";
import { nextRenewalStart } from "@/lib/renewal-dates";

type ImportPreview = {
  file: File;
  branch: string;
  preview: Array<{ row: number; name: string; kind: "new" | "update"; key: string; changes: Array<{ field: string; before: string | number | null; after: string | number }> }>;
  skipCount: number;
  unchangedCount: number;
  skipReasons?: string[];
};

function addMonths(dateString: string, months: number) {
  const date = new Date(dateString);
  date.setMonth(date.getMonth() + months);
  date.setDate(date.getDate() - 1);
  return date.toISOString().slice(0, 10);
}

const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const pageSize = 13;

const miniBtnStyle = {
  padding: "5px 9px",
  fontSize: 12,
  height: 30,
  minWidth: 42,
  borderRadius: 10,
  whiteSpace: "nowrap" as const,
};

const makeDefaultForm = () => ({
  member_id: null as any,
  branch_name: "",
  name: "",
  phone: "",
  checkin_code: "",
  pass_type: "PERIOD",
  product_name: "",
  weekly_limit: null as number | null,
  remaining_count: 0,
  start_date: today,
  end_date: addMonths(today, 1),
  status: "ACTIVE",
  memo: "",
  locker_no: "",
  member_no: "",
  gender: "",
  birth_date: "",
  emergency_contact: "",
  address: "",
  join_date: today,
  staff_name: "",
  checkin_sms_enabled: 0,
  checkout_sms_enabled: 0,
  has_uniform: 0,
  has_locker: 0,
  payment_date_new: today,
});

export default function MembersPage() {
  const [members, setMembers] = useState<any[]>([]);
  const [branches, setBranches] = useState<any[]>([]);
  const [products, setProducts] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [user, setUser] = useState<any>(null);
  const [page, setPage] = useState(1);
  const [branch, setBranch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | "ACTIVE" | "EXPIRED">("ALL");
  const [autoEditId, setAutoEditId] = useState("");
  const [returnToDetail, setReturnToDetail] = useState(false);
  const [embedMode, setEmbedMode] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [selectedImport, setSelectedImport] = useState<string[]>([]);
  const importDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (importPreview && !importDialog.current?.open) importDialog.current?.showModal();
  }, [importPreview]);
  const [availableLockers, setAvailableLockers] = useState<any[]>([]);
  const [showLockerPicker, setShowLockerPicker] = useState(false);

  const loadAvailableLockers = async (branchName: string) => {
    try {
      const [lockersRes, zonesRes] = await Promise.all([
        apiFetch(`/api/lockers?branch_name=${encodeURIComponent(branchName)}`),
        apiFetch(`/api/locker-zones?branch_name=${encodeURIComponent(branchName)}`),
      ]);
      const lockersJson = await lockersRes.json();
      const zonesJson = await zonesRes.json();
      const occupied = new Set(
        (lockersJson.rows || []).filter((r: any) => r.member_id).map((r: any) => `${r.locker_zone || "*"}:${Number(r.locker_no)}`)
      );
      const zones: any[] = zonesJson.rows || [];
      const empty: { locker_zone: string | null; locker_no: number }[] = [];
      for (const zone of zones) {
        for (let no = Number(zone.start_no); no <= Number(zone.end_no); no++) {
          if (!occupied.has(`*:${no}`) && !occupied.has(`${zone.zone_name || "A"}:${no}`)) {
            empty.push({ locker_zone: zone.zone_name || "A", locker_no: no });
          }
        }
      }
      setAvailableLockers(empty);
      setShowLockerPicker(true);
    } catch {}
  };

  const [showForm, setShowForm] = useState(false);
  const [isEdit, setIsEdit] = useState(false);
  const [form, setForm] = useState(makeDefaultForm());
  // 결제 호출용 idempotency key (등록/재등록 모달 오픈 시 갱신, 성공 시 갱신, 오류 재시도는 재사용)
  const [memberPayKey, setMemberPayKey] = useState(() => crypto.randomUUID());
  const [reregPayKey, setReregPayKey] = useState(() => crypto.randomUUID());
  const reregSavingRef = useRef(false);
  const [reregSaving, setReregSaving] = useState(false);

  const [showHoldForm, setShowHoldForm] = useState(false);
  const [holdMember, setHoldMember] = useState<any>(null);

  const [showExtendForm, setShowExtendForm] = useState(false);
  const [extendMember, setExtendMember] = useState<any>(null);

  const [showSmsPreview, setShowSmsPreview] = useState(false);
  const [smsMessage, setSmsMessage] = useState("");

  const [showBulkExtend, setShowBulkExtend] = useState(false);
  const [bulkExtendDays, setBulkExtendDays] = useState("1");
  const [bulkExtendBranch, setBulkExtendBranch] = useState("");
  const [bulkExtendDirection, setBulkExtendDirection] = useState("+");
  const [bulkExtendBaseDate, setBulkExtendBaseDate] = useState(today);
  const [bulkExtendExcludeHold, setBulkExtendExcludeHold] = useState(false);
  const [bulkExtendExcludeNotStarted, setBulkExtendExcludeNotStarted] = useState(false);

  const [extendForm, setExtendForm] = useState({
    months: 1,
    count: 1,
    customMonths: "",
    customCount: "",
    extend_locker: false,
    customLockerEndDate: "",
  });

  const [reregForm, setReregForm] = useState<{
    product_name: string; weekly_limit?: number | null; payment_date: string; start_date: string;
    payment_method: string; amount: string; discount_amount: string;
    final_amount: string; memo: string;
    extend_locker?: boolean; locker_end_date?: string;
    renewal_uniform?: boolean;
    total_count?: string;
    new_locker?: { locker_no: string; locker_zone: string; end_date: string };
    use_date?: string; end_date?: string;
  }>({
    product_name: "",
    weekly_limit: null,
    payment_date: today,
    start_date: today,
    payment_method: "CARD",
    amount: "",
    discount_amount: "0",
    final_amount: "",
    memo: "",
  });

  const [holdForm, setHoldForm] = useState({
    hold_start: today,
    hold_end: today,
    reason: "",
  });

  const getUser = () => {
    if (typeof window === "undefined") return null;
    const savedUser = localStorage.getItem("user");
    return savedUser ? JSON.parse(savedUser) : null;
  };

  const isAdminOrOwner = user?.role === "ADMIN" || user?.role === "OWNER";
  // DIRECTOR는 자기 지점만 보므로 지점 컬럼 숨김
  const showBranchCol = isAdminOrOwner;
  const memberGridColumns = showBranchCol
    ? "36px 80px 60px 110px 155px 55px 50px 60px 55px 75px 125px"
    : "36px 100px 120px 155px 60px 55px 70px 60px 82px 125px";

  const loadBranches = async () => {
    const res = await apiFetch("/api/settings?option_type=BRANCH");
    const data = await res.json();
    setBranches(data.rows || []);
  };

  const loadProducts = async () => {
    const res = await apiFetch("/api/settings?option_type=PASS_PRODUCT");
    const data = await res.json();
    const rows = data.rows || [];
    setProducts(rows);

    if (rows.length > 0) {
      setForm((prev) => ({
        ...prev,
        // 수정 모드일 때만 자동 설정 (신규 등록 시엔 사용자가 직접 선택)
        product_name: isEdit ? (prev.product_name || rows[0].option_name) : prev.product_name,
        pass_type: isEdit ? (prev.pass_type || rows[0].option_value || "PERIOD") : prev.pass_type,
      }));
    }
  };

  const loadMembers = async (currentUser = user) => {
    let url = "/api/members";

    if (
      currentUser &&
      currentUser.role !== "ADMIN" &&
      currentUser.role !== "OWNER"
    ) {
      url += `?branch_name=${encodeURIComponent(currentUser.branch_name)}`;
    }

    const res = await apiFetch(url);
    const data = await res.json();

    setMembers(data.rows || []);
    setPage(1);
  };

  useEffect(() => {
    const savedUser = getUser();
    setUser(savedUser);

    const params = new URLSearchParams(window.location.search);
    setSearch(window.history.state?.memberSearch || "");
    setAutoEditId(params.get("member_id") || "");
    setReturnToDetail(params.get("return") === "detail");
    setEmbedMode(params.get("embed") === "1");

    loadBranches();
    loadProducts();
    loadMembers(savedUser);
  }, []);

  useEffect(() => {
    setPage(1);
  }, [search]);

  useEffect(() => {
    if (!autoEditId || members.length === 0) return;

    const target = members.find(
      (m: any) => String(m.member_id) === String(autoEditId)
    );

    if (!target) return;

    openEdit(target);
    setAutoEditId("");
    const url = new URL(window.location.href);
    url.searchParams.delete("member_id");
    url.searchParams.delete("return");
    url.searchParams.delete("embed");
    window.history.replaceState(window.history.state, "", url);
  }, [autoEditId, members]);

  const openAdd = () => {
    const firstProduct = products[0];
    const firstBranch = branches[0];

    setIsEdit(false);
    setForm({
      ...makeDefaultForm(),
      branch_name:
        user && user.role !== "ADMIN" && user.role !== "OWNER"
          ? user.branch_name
          : firstBranch?.option_name || "",
      product_name: "",
      pass_type: "PERIOD",
    });

    setMemberPayKey(crypto.randomUUID());
    setShowForm(true);
    setShowHoldForm(false);
    setShowExtendForm(false);
    setShowSmsPreview(false);

    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const openEdit = async (m: any) => {
    setIsEdit(true);

    // 최근 결제 불러오기
    let latestPayment: any = null;
    try {
      const pRes = await apiFetch(`/api/payments/latest?member_id=${m.member_id}`);
      const pData = await pRes.json();
      if (pData.success && pData.payment) latestPayment = pData.payment;
    } catch {}

    setForm({
      member_id: m.member_id,
      branch_name: m.branch_name || "",
      name: m.name || "",
      phone: m.phone || "",
      checkin_code: m.checkin_code || "",
      pass_type: m.pass_type || "PERIOD",
      product_name: m.product_name || "",
      weekly_limit: m.weekly_limit ?? null,
      remaining_count: m.remaining_count || 0,
      start_date: m.start_date?.slice(0, 10) || today,
      end_date: m.end_date?.slice(0, 10) || today,
      status: m.status || "ACTIVE",
      memo: m.memo || "",
      locker_no: m.locker_no || "",
      member_no: m.member_no || "",
      gender: m.gender || "",
      birth_date: m.birth_date?.slice(0, 10) || "",
      emergency_contact: m.emergency_contact || "",
      address: m.address || "",
      join_date: m.join_date?.slice(0, 10) || "",
      staff_name: m.staff_name || "",
      checkin_sms_enabled: m.checkin_sms_enabled ?? m.attendance_sms_enabled ?? 0,
      attendance_sms_enabled: m.checkin_sms_enabled ?? m.attendance_sms_enabled ?? 0,
      checkout_sms_enabled: m.checkout_sms_enabled || 0,
      has_uniform: m.has_uniform || 0,
      has_locker: m.has_locker || 0,
      locker_end_date: m.locker_end_date?.slice(0, 10) || "",
      // 최근 결제 채우기
      payment_amount: latestPayment ? String(latestPayment.final_amount) : "",
      payment_method_new: latestPayment?.payment_method || "CARD",
      payment_date_new: latestPayment?.payment_date?.slice(0, 10) || "",
      latest_payment_id: latestPayment?.payment_id || null,
      payment_changed: false,
    } as any);

    setReregForm({
      product_name: m.product_name || "",
      payment_date: today,
      start_date: today,
      payment_method: "CARD",
      amount: "",
      discount_amount: "0",
      final_amount: "",
      memo: "",
    });

    setShowForm(true);
    setShowHoldForm(false);
    setShowExtendForm(false);
    setShowSmsPreview(false);

    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const calcFromProductAndLimit = (productName: string, weeklyLimit: number | null, startDate: string) => {
    const product = products.find((p) => p.option_name === productName);
    const monthMatch = productName.match(/(\d+)\s*개월/);
    const months = monthMatch ? parseInt(monthMatch[1]) : 1;
    const isDaily = product?.option_value === "DAILY";
    const isCount = !isDaily && weeklyLimit !== null;
    const passType = isDaily ? "DAILY" : isCount ? "COUNT" : "PERIOD";
    const remaining = isCount ? (weeklyLimit! * months * 4) : 0;
    const endDate = isDaily || !startDate ? startDate : addMonths(startDate, months);
    return { passType, remaining, endDate };
  };

  const handleProductChange = (productName: string) => {
    const weeklyMatch = productName.match(/주(\d+)회/);
    const weeklyLimit = weeklyMatch ? parseInt(weeklyMatch[1]) : ((form as any).weekly_limit ?? null);
    const { passType, remaining, endDate } = calcFromProductAndLimit(productName, weeklyLimit, form.start_date);
    setForm({
      ...form,
      product_name: productName,
      pass_type: passType,
      weekly_limit: weeklyLimit,
      remaining_count: remaining,
      end_date: endDate,
      locker_end_date: isEdit ? (form as any).locker_end_date : endDate,
    } as any);
  };

  const handleWeeklyLimitChange = (val: string) => {
    const weeklyLimit = val === "" ? null : Number(val);
    const { passType, remaining, endDate } = calcFromProductAndLimit(form.product_name, weeklyLimit, form.start_date);
    setForm({
      ...form,
      weekly_limit: weeklyLimit,
      pass_type: passType,
      remaining_count: remaining,
      end_date: endDate,
      locker_end_date: isEdit ? (form as any).locker_end_date : endDate,
    } as any);
  };

  const saveMember = async () => {
    const original = isEdit ? members.find(m => m.member_id === form.member_id) : null;
    const originalLockerEnd = original?.locker_end_date?.slice(0, 10) || "";
    const targetForm = {
      ...form,
      branch_name: isAdminOrOwner ? form.branch_name : user?.branch_name,
      ...(isEdit && original && (form as any).locker_end_date === originalLockerEnd ? { locker_end_date: undefined } : {}),
    };

    // end_date가 오늘 이후인데 EXPIRED면 자동으로 ACTIVE로 보정
    if (targetForm.status === "EXPIRED" && targetForm.end_date && targetForm.end_date >= today) {
      targetForm.status = "ACTIVE";
    }

    if (!targetForm.branch_name) {
      alert("지점을 선택해주세요.");
      return;
    }

    if (!targetForm.product_name) {
      alert("프로그램을 선택해주세요.");
      return;
    }

    if (!targetForm.start_date || !targetForm.end_date || targetForm.end_date < targetForm.start_date) {
      alert("운동 시작일과 만료일을 확인해주세요.");
      return;
    }

    if (!isEdit && Number(targetForm.has_locker) === 1 && !targetForm.locker_no) {
      alert("락커 사용을 선택했으면 락커 번호를 입력해주세요.");
      return;
    }

    if (!isEdit && !Number((targetForm as any).payment_amount)) {
      const go = window.confirm("결제금액이 입력되지 않았습니다.\n계속 저장하시겠습니까?\n(회원 상세내역 → 결제 탭에서 나중에 추가할 수 있습니다.)");
      if (!go) return;
    }

    const url = isEdit ? "/api/members/update" : "/api/members/add";

    const res = await apiFetch(url, {
      method: "POST",
      body: JSON.stringify(targetForm),
    });

    const data = await res.json();

    if (data.success) {
      const newMemberId = data.member_id;
      // 추가 결제 (수정 모드 + add 모드)
      const payMode = (targetForm as any).payMode;
      const payMemberId = isEdit ? targetForm.member_id : newMemberId;
      if (isEdit && payMode === "add") {
        const addAmt = Number((targetForm as any).add_payment_amount || 0);
        const addProduct = ((targetForm as any).add_product_name || "").trim();
        if (addAmt > 0 && addProduct) {
          await apiFetch("/api/payments/add", {
            method: "POST",
            body: JSON.stringify({
              member_id: payMemberId,
              branch_name: targetForm.branch_name,
              payment_date: (targetForm as any).add_payment_date || today,
              start_date: targetForm.start_date,
              payment_method: (targetForm as any).add_payment_method || "CARD",
              product_name: addProduct,
              amount: addAmt,
              final_amount: addAmt,
              memo: "",
              payment_purpose: "GENERAL",
            }),
          });
        }
      }
      // 결제금액 처리
      const payAmt = Number((targetForm as any).payment_amount || 0);
      const latestPaymentId = (targetForm as any).latest_payment_id;
      const paymentChanged = !!(targetForm as any).payment_changed;
      if (payMemberId && payAmt > 0) {
        if (isEdit && latestPaymentId) {
          // 결제 정보를 명시적으로 수정한 경우에만 PATCH 실행
          if (paymentChanged) {
            await apiFetch(`/api/payments/${latestPaymentId}`, {
              method: "PATCH",
              body: JSON.stringify({
                payment_date: (targetForm as any).payment_date_new || today,
                payment_method: (targetForm as any).payment_method_new || "CARD",
                amount: payAmt,
                final_amount: payAmt,
              }),
            });
          }
        } else {
          // 신규 결제 등록 — 결제 실패 시 회원은 이미 생성됨, 별도 안내
          const payRes = await apiFetch("/api/payments/add", {
            method: "POST",
            body: JSON.stringify({
              member_id: payMemberId,
              branch_name: targetForm.branch_name,
              payment_date: (targetForm as any).payment_date_new || today,
              start_date: targetForm.start_date,
              payment_method: (targetForm as any).payment_method_new || "CARD",
              product_name: targetForm.product_name,
              amount: payAmt,
              final_amount: payAmt,
              memo: "",
              idempotency_key: memberPayKey,
              payment_purpose: "PASS",
            }),
          });
          const payJson = await payRes.json().catch(() => ({ success: false, message: "응답 파싱 실패" }));
          if (!payJson.success) {
            // 회원은 생성됐으나 결제만 실패 — 중복 등록 방지를 위해 폼 닫고 명시적으로 안내
            alert(
              `회원 등록은 완료됐습니다 (ID: ${payMemberId}).\n` +
              `결제 등록 실패: ${payJson.message || "알 수 없는 오류"}\n\n` +
              `회원 상세 화면에서 결제를 직접 추가해 주세요.\n` +
              `(이 창을 닫지 않고 다시 저장하면 회원이 중복 생성될 수 있습니다.)`
            );
            setShowForm(false);
            setIsEdit(false);
            setForm(makeDefaultForm());
            loadMembers(user);
            return;
          }
        }
      }
      alert(isEdit ? "회원 수정 완료!" : "회원 등록 완료!");
      setMemberPayKey(crypto.randomUUID());
      setShowForm(false);
      setIsEdit(false);
      setForm(makeDefaultForm());
      if (embedMode) {
        window.parent.postMessage({ type: "MEMBER_SAVED", member_id: form.member_id }, "*");
        return;
      }
      if (returnToDetail && isEdit && form.member_id) {
        location.href = `/member-detail?member_id=${form.member_id}`;
        return;
      }
      loadMembers(user);
    } else {
      alert(data.message || "저장 실패");
    }
  };

  const openExtend = (m: any) => {
    setShowLockerPicker(false);
    setAvailableLockers([]);
    setExtendMember(m);
    const autoStart = nextRenewalStart(m.end_date, today);
    setReregForm({
      product_name: m.product_name || "",
      payment_date: today,
      start_date: autoStart,
      payment_method: "CARD",
      amount: "",
      discount_amount: "0",
      final_amount: "",
      memo: "",
      extend_locker: false,
    });

    setReregPayKey(crypto.randomUUID());
    setShowExtendForm(true);
    setShowForm(false);
    setShowHoldForm(false);
    setShowSmsPreview(false);

    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const saveRereg = async () => {
    if (!extendMember || reregSavingRef.current) return;
    if (!reregForm.product_name) { alert("상품을 선택해주세요"); return; }
    if (!reregForm.final_amount) { alert("결제금액을 입력해주세요"); return; }
    const newLocker = reregForm.new_locker;
    if (newLocker && !/^\d+$/.test(newLocker.locker_no.trim())) { alert("배정할 락커 번호를 입력해주세요."); return; }

    const startDate = (reregForm as any).start_date || reregForm.payment_date;
    const useDate = (reregForm as any).use_date || null;
    const selProduct = products.find((p: any) => p.option_name === reregForm.product_name);
    const isDaily = selProduct?.option_value === "DAILY";
    const endDate = !isDaily ? (reregForm as any).end_date || null : null;

    const payload: any = {
      member_id: extendMember.member_id,
      branch_name: extendMember.branch_name,
      payment_date: reregForm.payment_date,
      start_date: startDate,
      end_date: endDate || null,
      payment_method: reregForm.payment_method,
      product_name: reregForm.product_name,
      weekly_limit: reregForm.weekly_limit,
      schedule_renewal: true,
      renewal_uniform: reregForm.renewal_uniform,
      renewal_total_count: reregForm.total_count ? Number(reregForm.total_count) : undefined,
      new_locker: newLocker,
      amount: Number(reregForm.amount) || Number(reregForm.final_amount),
      discount_amount: Number(reregForm.discount_amount) || 0,
      final_amount: Number(reregForm.final_amount),
      memo: reregForm.memo,
      payment_purpose: "PASS",
    };
    if (useDate) payload.use_date = useDate;
    // 라커 기간 연장: payments/add와 같은 트랜잭션에서 처리 (별도 API 호출 불필요)
    if (reregForm.extend_locker && !isDaily && extendMember.locker_no) {
      payload.extend_locker = true;
      payload.locker_end_date = (reregForm as any).locker_end_date || endDate;
    }
    reregSavingRef.current = true;
    setReregSaving(true);
    let data;
    try {
      const res = await apiFetch("/api/payments/add", {
        method: "POST",
        body: JSON.stringify({ ...payload, idempotency_key: reregPayKey }),
      });
      if (res.status >= 500) throw new Error("Renewal result unknown");
      data = await res.json();
    } catch {
      alert("저장 결과를 확인하지 못했습니다. 같은 내용으로 다시 저장하면 기존 결제부터 확인합니다.");
      return;
    } finally {
      reregSavingRef.current = false;
      setReregSaving(false);
    }

    if (data.success) {
      alert(data.scheduled ? data.message : "재등록 완료!");
      setReregPayKey(crypto.randomUUID());
      setShowExtendForm(false);
      setExtendMember(null);
      loadMembers(user);
    } else {
      alert(data.message || "재등록 실패");
    }
  };

  const saveExtend = async () => {
    if (!extendMember) return;

    let nextEndDate = extendMember.end_date;
    let nextCount = Number(extendMember.remaining_count || 0);

    if (extendMember.pass_type === "PERIOD") {
      const addValue = extendForm.customMonths
        ? Number(extendForm.customMonths)
        : extendForm.months;

      nextEndDate = addMonths(extendMember.end_date, addValue);
    } else {
      const addValue = extendForm.customCount
        ? Number(extendForm.customCount)
        : extendForm.count;

      nextCount += addValue;
    }

    const updatePayload: any = {
      ...extendMember,
      end_date: nextEndDate,
      remaining_count: nextCount,
      status: "ACTIVE",
    };
    // 라커 기간 연장: members/update와 같은 트랜잭션에서 처리
    // locker_end_date를 명시한 경우에만 lockers.end_date 갱신 (기본 미선택: 기간 유지)
    if (extendForm.extend_locker && nextEndDate && extendMember.locker_no) {
      updatePayload.locker_end_date = extendForm.customLockerEndDate || nextEndDate;
    }

    const res = await apiFetch("/api/members/update", {
      method: "POST",
      body: JSON.stringify(updatePayload),
    });

    const data = await res.json();

    if (data.success) {
      const extendedMonths = extendMember.pass_type === "PERIOD"
        ? (extendForm.customMonths ? Number(extendForm.customMonths) : extendForm.months)
        : null;
      const extendedCount = extendMember.pass_type !== "PERIOD"
        ? (extendForm.customCount ? Number(extendForm.customCount) : extendForm.count)
        : null;
      const extendLabel = extendMember.pass_type === "PERIOD"
        ? `${extendedMonths}개월 연장`
        : `${extendedCount}회 연장`;
      const message = `${extendMember.name} 회원님
안녕하세요 스트롱복싱 ${extendMember.branch_name}입니다 🥊

회원권 연장이 완료되었습니다.

상품 : ${extendMember.product_name} (${extendLabel})

${
  extendMember.pass_type === "PERIOD"
    ? `만료일 : ${nextEndDate}`
    : `남은횟수 : ${nextCount}회`
}

감사합니다 😄`;

      setSmsMessage(message);
      setShowSmsPreview(true);
      setShowExtendForm(false);
      loadMembers(user);
    } else {
      alert(data.message || "연장 실패");
    }
  };

  const openHold = (m: any) => {
    setHoldMember(m);
    setHoldForm({
      hold_start: today,
      hold_end: today,
      reason: "",
    });

    setShowHoldForm(true);
    setShowForm(false);
    setShowExtendForm(false);
    setShowSmsPreview(false);

    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const saveHold = async () => {
    if (!holdMember) return;

    const res = await apiFetch("/api/members/hold", {
      method: "POST",
      body: JSON.stringify({
        member_id: holdMember.member_id,
        hold_start: holdForm.hold_start,
        hold_end: holdForm.hold_end,
        reason: holdForm.reason,
      }),
    });

    const data = await res.json();

    if (data.success) {
      alert("휴회 처리 완료!");
      setShowHoldForm(false);
      setHoldMember(null);
      loadMembers(user);
    } else {
      alert(data.message || "휴회 처리 실패");
    }
  };

  const deleteMember = async (m: any) => {
    if (!confirm(`${m.name} 회원을 삭제 처리할까요?`)) return;

    const res = await apiFetch("/api/members/delete", {
      method: "POST",
      body: JSON.stringify({
        member_id: m.member_id,
      }),
    });

    const data = await res.json();

    if (data.success) {
      alert("회원 삭제 완료");
      loadMembers(user);
    } else {
      alert(data.message || "회원 삭제 실패");
    }
  };

  const uploadExcel = async (e: any) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    const importBranch = branch || user?.branch_name || "";

    setUploading(true);

    try {
      const formData = new FormData();

      formData.append("file", file);
      formData.append("branch_name", importBranch);

      const res = await fetch("/api/members/import", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();

      if (data.success) {
        setSelectedImport([]);
        setImportPreview({ ...data, file, branch: importBranch });
      } else {
        alert(data.message || "엑셀 미리보기를 불러오지 못했습니다.");
      }
    } catch {
      alert("엑셀 미리보기를 불러오지 못했습니다.");
    } finally {
      setUploading(false);
    }
  };

  const applyImport = async () => {
    if (!importPreview || !selectedImport.length || uploading) return;
    setUploading(true);
    try {
      const payload = new FormData();
      payload.append("file", importPreview.file);
      payload.append("branch_name", importPreview.branch);
      payload.append("mode", "apply");
      for (const key of selectedImport) payload.append("selection", key);
      const response = await apiFetch("/api/members/import", { method: "POST", body: payload });
      const result = await response.json();
      if (!result.success) throw new Error(result.message);
      importDialog.current?.close();
      alert(`${result.successCount}건 반영${result.unappliedCount ? `, ${result.unappliedCount}건 미반영. 최신 목록으로 다시 비교해주세요.` : ""}`);
      await loadMembers(user);
    } catch (error) {
      alert(error instanceof Error ? error.message : "회원 업로드 실패");
    } finally {
      setUploading(false);
    }
  };

  const getRemainingDisplay = (m: any) => {
    if (m.status === "REST") return { text: "휴회중", color: "#f59e0b" };
    if (m.pass_type === "COUNT" || m.weekly_limit != null) {
      const count = Number(m.remaining_count ?? 0);
      return count > 0
        ? { text: `${count}회`, color: "#60a5fa" }
        : { text: "0회", color: "#ef4444" };
    }
    if (!m.end_date) return { text: "-", color: "#666" };
    const endStr = m.end_date.slice(0, 10);
    const diff = Math.ceil(
      (new Date(endStr).getTime() - new Date(today).getTime()) / (1000 * 60 * 60 * 24)
    );
    if (diff < 0) return { text: "만료", color: "#ef4444" };
    if (diff === 0) return { text: "오늘", color: "#ff4d6d" };
    return {
      text: `${diff}일`,
      color: diff <= 7 ? "#ff4d6d" : diff <= 30 ? "#f59e0b" : "#22c55e",
    };
  };

  const getStatus = (m: any) => {
    if (m.status === "REST") return { text: "휴회", color: "#f59e0b" };

    const todayStr = new Date().toISOString().slice(0, 10);
    const endStr = m.end_date?.slice(0, 10);

    if (m.status === "EXPIRED" && !(endStr && endStr >= todayStr)) return { text: "만료", color: "#ef4444" };
    if (!endStr || endStr < todayStr) return { text: "만료", color: "#ef4444" };

    const diff = (new Date(endStr).getTime() - new Date(todayStr).getTime()) / (1000 * 60 * 60 * 24);
    if (diff <= 7) return { text: "만료임박", color: "#ff4d6d" };

    return { text: "정상", color: "#22c55e" };
  };

  const filtered = members.filter((m) => {
    const matchBranch = !branch || m.branch_name === branch;

    const matchSearch =
      !search ||
      m.name?.includes(search) ||
      m.phone?.includes(search) ||
      m.product_name?.includes(search) ||
      m.memo?.includes(search) ||
      [m.checkin_code, m.locker_no, m.member_no, m.staff_name].some((value) => String(value ?? "").includes(search));

    const todayDate = new Date().toISOString().slice(0, 10);
    const isExpired = (m.status === "EXPIRED" && !(m.end_date && m.end_date.slice(0, 10) >= todayDate)) ||
      (m.pass_type !== "COUNT" && m.end_date && m.end_date.slice(0, 10) < todayDate) ||
      (m.pass_type === "COUNT" && Number(m.remaining_count) <= 0);
    const matchStatus =
      statusFilter === "ALL" ||
      (statusFilter === "ACTIVE" && !isExpired && m.status !== "REST") ||
      (statusFilter === "EXPIRED" && isExpired);

    return matchBranch && matchSearch && matchStatus;
  });

  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const pagedMembers = filtered.slice((page - 1) * pageSize, page * pageSize);

  const activeCount = members.filter((m) => {
    const td = new Date().toISOString().slice(0, 10);
    const exp =
      (m.status === "EXPIRED" && !(m.end_date && m.end_date.slice(0, 10) >= td)) ||
      (m.pass_type !== "COUNT" && m.end_date && m.end_date.slice(0, 10) < td) ||
      (m.pass_type === "COUNT" && Number(m.remaining_count) <= 0);
    return !exp && m.status !== "REST";
  }).length;
  const expiredCount = members.filter((m) => {
    const td = new Date().toISOString().slice(0, 10);
    return (
      (m.status === "EXPIRED" && !(m.end_date && m.end_date.slice(0, 10) >= td)) ||
      (m.pass_type !== "COUNT" && m.end_date && m.end_date.slice(0, 10) < td) ||
      (m.pass_type === "COUNT" && Number(m.remaining_count) <= 0)
    );
  }).length;

  return (
    <AppShell title="회원관리" embed={embedMode}>
      {importPreview && (
        <dialog ref={importDialog} aria-labelledby="member-import-title"
          style={{ width: "min(960px, 94vw)", maxHeight: "85vh", border: "1px solid var(--line)", borderRadius: 14, padding: 24 }}
          onCancel={(event) => { if (uploading) event.preventDefault(); }}
          onClose={() => setImportPreview(null)}>
          <h2 id="member-import-title">회원 엑셀 미리보기</h2>
          <p>{importPreview.branch} · {importPreview.file.name}</p>
          <p>신규 {importPreview.preview.filter((row) => row.kind === "new").length}건 · 변경 {importPreview.preview.filter((row) => row.kind === "update").length}건 · 동일 {importPreview.unchangedCount}건 · 제외 {importPreview.skipCount}건</p>
          {!!importPreview.skipReasons?.length && (
            <details><summary>제외 사유 보기</summary><ul>{importPreview.skipReasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></details>
          )}
          {!importPreview.preview.length && <p>적용할 신규 또는 변경 항목이 없습니다.</p>}
          <div style={{ maxHeight: "45vh", overflow: "auto" }}>
            <table style={{ width: "100%" }}>
              <thead><tr><th>선택</th><th>회원</th><th>구분</th><th>반영 내용</th></tr></thead>
              <tbody>{importPreview.preview.map((row) => (
                <tr key={row.key}>
                  <td><input type="checkbox" disabled={uploading} aria-label={`${row.row}행 ${row.name} 선택`} checked={selectedImport.includes(row.key)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setSelectedImport((current) => checked ? [...current, row.key] : current.filter((key) => key !== row.key));
                    }} /></td>
                  <td>{row.name} ({row.row}행)</td><td>{row.kind === "new" ? "신규" : "변경"}</td>
                  <td>{row.changes.map((change) => <div key={change.field}>{change.field} · {change.before ?? "—"} → {change.after}</div>)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
            <button type="button" className="btn secondary" disabled={uploading} onClick={() => importDialog.current?.close()}>닫기</button>
            <button type="button" className="btn" disabled={uploading || !selectedImport.length} onClick={applyImport}>선택 {selectedImport.length}건 적용</button>
          </div>
        </dialog>
      )}
      {/* 컴팩트 툴바 */}
      <div
        style={{
          display: embedMode ? "none" : "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
          marginBottom: 8,
          padding: "6px 0",
        }}
      >
        {/* 필터 탭 */}
        <div style={{ display: "flex", gap: 4 }}>
          {([
            ["ALL", `전체 ${members.length}`],
            ["ACTIVE", `유효 ${activeCount}`],
            ["EXPIRED", `만료 ${expiredCount}`],
          ] as const).map(([val, label]) => (
            <button
              key={val}
              className={statusFilter === val ? "btn" : "btn secondary"}
              style={{ fontSize: 12, padding: "4px 12px", height: 32 }}
              onClick={() => { setStatusFilter(val); setPage(1); }}
            >
              {label}
            </button>
          ))}
        </div>

        <div style={{ width: 1, height: 24, background: "#374151", margin: "0 4px" }} />

        {/* 지점 필터 (admin/owner) */}
        {isAdminOrOwner && (
          <select
            className="input"
            style={{ width: 110, height: 32, padding: "0 8px", fontSize: 13 }}
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
          >
            <option value="">전체 지점</option>
            <option value="철산점">철산점</option>
            <option value="목동점">목동점</option>
            <option value="신정점">신정점</option>
            <option value="개봉점">개봉점</option>
          </select>
        )}

        {/* 검색 */}
        <input
          className="input"
          placeholder="이름 · 전화 · 회원권 검색"
          style={{ width: 220, height: 32, padding: "0 10px", fontSize: 13 }}
          value={search}
          onChange={(e) => {
            const value = e.target.value;
            setSearch(value);
            window.history.replaceState({ ...window.history.state, memberSearch: value }, "");
          }}
        />

        <span style={{ fontSize: 12, color: "#9ca3af", marginLeft: 2 }}>
          {filtered.length}명
        </span>

        {/* 오른쪽 버튼 그룹 */}
        <div className="erp-member-toolbar-actions">
          <button
            className="btn"
            style={{ background: "#f97316", color: "#fff", height: 32, fontSize: 13, padding: "0 14px" }}
            onClick={() => {
              setBulkExtendBranch(isAdminOrOwner ? "" : (user?.branch_name || ""));
              setBulkExtendDays("1");
              setShowBulkExtend(true);
            }}
          >
            일괄 연장
          </button>
          <button className="btn" style={{ height: 32, fontSize: 13, padding: "0 14px" }} onClick={openAdd}>
            회원등록
          </button>
          <label className="btn secondary" style={{ cursor: "pointer", height: 32, fontSize: 13, padding: "0 14px", display: "flex", alignItems: "center" }}>
            {uploading ? "업로드중..." : "엑셀업로드"}
            <input hidden type="file" accept=".xlsx,.xls" onChange={uploadExcel} />
          </label>
          <a
            className="btn secondary"
            style={{ height: 32, fontSize: 13, padding: "0 14px", display: "flex", alignItems: "center", textDecoration: "none" }}
            href={`/api/members/export${
              (() => {
                const b = isAdminOrOwner ? branch : (user?.branch_name || "");
                return b ? `?branch_name=${encodeURIComponent(b)}` : "";
              })()
            }`}
            download
          >
            엑셀다운
          </a>
          <button className="btn secondary" style={{ height: 32, fontSize: 13, padding: "0 12px" }} onClick={() => loadMembers(user)}>
            새로고침
          </button>
        </div>
      </div>

      {showForm && (
        <div
          style={embedMode ? {} : { position: "fixed", inset: 0, background: "rgba(0,0,0,0.5)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center", padding: 16 }}
          onClick={embedMode ? undefined : (e) => { if (e.target === e.currentTarget) setShowForm(false); }}
        >
          <div
            style={{
              background: "var(--bg)",
              borderRadius: embedMode ? 0 : 16,
              width: "100%",
              maxWidth: 860,
              maxHeight: embedMode ? undefined : "92vh",
              display: "flex",
              flexDirection: "column",
              boxShadow: embedMode ? "none" : "0 8px 48px rgba(0,0,0,.28)",
              overflow: "hidden",
            }}
          >
            {/* ── 헤더 ── */}
            {!embedMode && (
              <div style={{ padding: "16px 24px", borderBottom: "1px solid var(--line)", display: "flex", justifyContent: "space-between", alignItems: "center", flexShrink: 0 }}>
                <span style={{ fontSize: 16, fontWeight: 700, color: "var(--fg)" }}>{isEdit ? "회원 수정" : "회원 등록"}</span>
                <button onClick={() => setShowForm(false)} style={{ background: "none", border: "none", fontSize: 20, color: "var(--muted)", cursor: "pointer", lineHeight: 1, padding: 4 }}>✕</button>
              </div>
            )}

            {/* ── 본문 (스크롤) ── */}
            <div style={{ padding: "20px 24px", overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 0 }}>
              <style>{`
                .em-label { font-size: 13px; font-weight: 600; color: var(--muted); margin-bottom: 5px; display: block; }
                .em-section-title { font-size: 12px; font-weight: 700; color: #6b7280; letter-spacing: .05em; text-transform: uppercase; padding-bottom: 6px; border-bottom: 1px solid var(--line); margin-bottom: 14px; }
                .em-grid4 { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: 12px; }
                .em-grid3 { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: 12px; }
                .em-grid2 { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 12px; }
                .em-field input, .em-field select, .em-field textarea { width: 100%; box-sizing: border-box; height: 38px; padding: 0 10px; font-size: 14px; border: 1px solid #d1d5db; border-radius: 6px; background: var(--bg); color: var(--fg); outline: none; transition: border-color .15s; }
                .em-field input:focus, .em-field select:focus, .em-field textarea:focus { border-color: #3b82f6; box-shadow: 0 0 0 2px rgba(59,130,246,.12); }
                .em-field textarea { height: auto; min-height: 68px; padding: 8px 10px; line-height: 1.5; resize: vertical; }
                .em-field input[type=date] { padding: 0 8px; }
                .em-static { height: 38px; padding: 0 10px; font-size: 14px; border: 1px solid #d1d5db; border-radius: 6px; background: var(--panel2); color: var(--muted); display: flex; align-items: center; }
                .em-opt-row { display: flex; flex-wrap: wrap; gap: 10px; }
                .em-opt-label { display: flex; align-items: center; gap: 7px; font-size: 14px; color: var(--fg); cursor: pointer; padding: 7px 12px; border: 1px solid var(--line); border-radius: 8px; user-select: none; transition: background .12s; }
                .em-opt-label:hover { background: var(--panel2); }
                .em-opt-label input[type=checkbox] { width: 16px; height: 16px; margin: 0; accent-color: #3b82f6; }
                .em-pay-tab { padding: 6px 16px; font-size: 13px; font-weight: 600; border-radius: 6px; border: 1px solid var(--line); cursor: pointer; background: var(--panel2); color: var(--muted); transition: all .15s; }
                .em-pay-tab.active { background: #3b82f6; color: #fff; border-color: #3b82f6; }
                .em-method-btn { padding: 0 16px; height: 38px; font-size: 13px; font-weight: 600; border-radius: 6px; border: 1px solid var(--line); cursor: pointer; background: var(--panel2); color: var(--fg); transition: all .15s; }
                .em-method-btn.active { background: #3b82f6; color: #fff; border-color: #3b82f6; }
                @media (max-width: 640px) {
                  .em-grid4 { grid-template-columns: repeat(2, minmax(0,1fr)); }
                  .em-grid3 { grid-template-columns: repeat(2, minmax(0,1fr)); }
                }
                @media (max-width: 400px) {
                  .em-grid4, .em-grid3, .em-grid2 { grid-template-columns: 1fr; }
                }
              `}</style>

              {/* ── 기본 정보 ── */}
              <div style={{ marginBottom: 20 }}>
                <div className="em-section-title">기본 정보</div>
                <div className="em-grid4">
                  <div className="em-field">
                    <label className="em-label">지점 {!isAdminOrOwner ? "" : <span style={{ color: "#ef4444" }}>*</span>}</label>
                    {isAdminOrOwner ? (
                      <select value={form.branch_name} onChange={(e) => setForm({ ...form, branch_name: e.target.value })}>
                        <option value="">지점 선택</option>
                        {branches.map((b) => <option key={b.option_id} value={b.option_name}>{b.option_name}</option>)}
                      </select>
                    ) : (
                      <div className="em-static">{user?.branch_name}</div>
                    )}
                  </div>
                  <div className="em-field">
                    <label className="em-label">이름 <span style={{ color: "#ef4444" }}>*</span></label>
                    <input placeholder="홍길동" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
                  </div>
                  <div className="em-field">
                    <label className="em-label">전화번호</label>
                    <input placeholder="010-0000-0000" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
                  </div>
                  <div className="em-field">
                    <label className="em-label">출석번호</label>
                    <input placeholder="숫자 최대 8자리" maxLength={8} value={form.checkin_code} onChange={(e) => setForm({ ...form, checkin_code: e.target.value.replace(/[^0-9]/g, "").slice(0, 8) })} />
                  </div>
                  <div className="em-field">
                    <label className="em-label">성별</label>
                    <select value={form.gender} onChange={(e) => setForm({ ...form, gender: e.target.value })}>
                      <option value="">선택</option>
                      <option value="남">남</option>
                      <option value="여">여</option>
                    </select>
                  </div>
                  <div className="em-field">
                    <label className="em-label">생년월일</label>
                    <input type="date" value={form.birth_date} onChange={(e) => setForm({ ...form, birth_date: e.target.value })} />
                  </div>
                  <div className="em-field">
                    <label className="em-label" htmlFor="member-join-date">가입일</label>
                    <input id="member-join-date" type="date" value={form.join_date} onChange={(e) => setForm({ ...form, join_date: e.target.value })} />
                  </div>
                  <div className="em-field">
                    <label className="em-label">라커번호</label>
                    <input placeholder="미지정" value={form.locker_no} onChange={(e) => setForm({ ...form, locker_no: e.target.value })} />
                  </div>
                  <div className="em-field">
                    <label className="em-label">담당자</label>
                    <input placeholder="담당 직원명" value={form.staff_name} onChange={(e) => setForm({ ...form, staff_name: e.target.value })} />
                  </div>
                </div>
              </div>

              {/* ── 회원권 정보 ── */}
              <div style={{ marginBottom: 20 }}>
                <div className="em-section-title">회원권 정보</div>
                <div className="em-grid4" style={{ marginBottom: 12 }}>
                  <div className="em-field">
                    <label className="em-label">프로그램</label>
                    <select value={form.product_name} onChange={(e) => handleProductChange(e.target.value)}>
                      <option value="">선택</option>
                      {products.filter((p: any) => p.option_value === "PERIOD").map((p: any) => <option key={p.option_id} value={p.option_name}>{p.option_name}</option>)}
                    </select>
                  </div>
                  {form.pass_type !== "DAILY" && (
                  <div className="em-field">
                    <label className="em-label">횟수제한</label>
                    <select value={(form as any).weekly_limit ?? ""} onChange={(e) => handleWeeklyLimitChange(e.target.value)}>
                      <option value="">--</option>
                      <option value="1">주1회</option>
                      <option value="2">주2회</option>
                      <option value="3">주3회</option>
                    </select>
                  </div>
                  )}
                  <div className="em-field">
                    <label className="em-label">운동 시작일</label>
                    <input type="date" value={form.start_date} onChange={(e) => {
                      const newStart = e.target.value;
                      if (!newStart) {
                        setForm({ ...form, start_date: "" });
                        return;
                      }
                      const previousStart = form.start_date || members.find(m => m.member_id === form.member_id)?.start_date?.slice(0, 10);
                      if (isEdit && previousStart && form.end_date) {
                        const moveBy = Date.parse(newStart) - Date.parse(previousStart);
                        const newEndDate = new Date(Date.parse(form.end_date) + moveBy).toISOString().slice(0, 10);
                        const lockerEnd = (form as any).locker_end_date;
                        const newLockerEnd = lockerEnd && form.locker_no
                          ? new Date(Date.parse(lockerEnd) + moveBy).toISOString().slice(0, 10)
                          : lockerEnd;
                        setForm({ ...form, start_date: newStart, end_date: newEndDate, locker_end_date: newLockerEnd } as any);
                      } else {
                        const { endDate: newEndDate } = calcFromProductAndLimit(form.product_name, (form as any).weekly_limit ?? null, newStart);
                        setForm({ ...form, start_date: newStart, end_date: newEndDate, locker_end_date: isEdit ? (form as any).locker_end_date : newEndDate } as any);
                      }
                    }} />
                  </div>
                  <div className="em-field">
                    <label className="em-label">만료일</label>
                    <input type="date" value={form.end_date} onChange={(e) => setForm({ ...form, end_date: e.target.value, locker_end_date: isEdit ? (form as any).locker_end_date : e.target.value } as any)} />
                  </div>
                  <div className="em-field">
                    <label className="em-label">잔여횟수</label>
                    <input type="number" placeholder="0" value={form.remaining_count} onChange={(e) => setForm({ ...form, remaining_count: Number(e.target.value), payment_changed: true } as any)} />
                  </div>
                </div>

                {isEdit && Number(form.has_locker) === 1 && (
                  <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 14px", background: "var(--panel2)", border: "1px solid var(--line)", borderRadius: 8, marginTop: 4 }}>
                    <span style={{ fontSize: 13, color: "var(--muted)", whiteSpace: "nowrap" }}>라커 종료일</span>
                    <div className="em-field" style={{ margin: 0, flex: "0 0 auto" }}>
                      <input type="date" style={{ width: 160 }} value={(form as any).locker_end_date || ""} onChange={(e) => setForm({ ...form, locker_end_date: e.target.value } as any)} />
                    </div>
                    <span style={{ fontSize: 12, color: "var(--muted)" }}>라커번호: {form.locker_no || "미지정"}</span>
                  </div>
                )}
              </div>

              {/* ── 이용 옵션 ── */}
              <div style={{ marginBottom: 20 }}>
                <div className="em-section-title">이용 옵션</div>
                <div style={{ marginBottom: 10 }}>
                  <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600, marginBottom: 8 }}>문자 알림 설정</div>
                  <div className="em-opt-row">
                    <label className="em-opt-label">
                      <input type="checkbox" checked={Number(form.checkin_sms_enabled) === 1} onChange={(e) => setForm({ ...form, checkin_sms_enabled: e.target.checked ? 1 : 0, attendance_sms_enabled: e.target.checked ? 1 : 0 } as any)} />
                      입장 문자
                    </label>
                    <label className="em-opt-label">
                      <input type="checkbox" checked={Number(form.checkout_sms_enabled) === 1} onChange={(e) => setForm({ ...form, checkout_sms_enabled: e.target.checked ? 1 : 0 })} />
                      운동 종료 문자
                    </label>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 600, marginBottom: 8 }}>이용 옵션</div>
                  <div className="em-opt-row">
                    <label className="em-opt-label">
                      <input type="checkbox" checked={Number(form.has_uniform) === 1} onChange={(e) => setForm({ ...form, has_uniform: e.target.checked ? 1 : 0 })} />
                      운동복 대여
                    </label>
                    <label className="em-opt-label">
                      <input type="checkbox" checked={Number(form.has_locker) === 1} onChange={(e) => {
                        const checked = e.target.checked;
                        setForm({ ...form, has_locker: checked ? 1 : 0, locker_no: checked ? form.locker_no : "" });
                      }} />
                      라커 사용
                    </label>
                  </div>
                </div>

                {Number(form.has_locker) === 1 && (
                  <div style={{ marginTop: 10, padding: "12px 14px", background: "var(--panel2)", border: "1px solid var(--line)", borderRadius: 8, display: "flex", flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
                    <div>
                      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 4 }}>락커 번호 <span style={{ color: "#ef4444" }}>*</span></div>
                      <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                        <input className="input" placeholder="예) 27" style={{ width: 80 }}
                          value={form.locker_no}
                          onChange={(e) => { setForm({ ...form, locker_no: e.target.value }); setShowLockerPicker(false); }} />
                        <button type="button" className="btn secondary" style={{ fontSize: 12, height: 32, padding: "0 10px", whiteSpace: "nowrap" }}
                          onClick={() => {
                            const bn = (isAdminOrOwner ? form.branch_name : user?.branch_name) || "";
                            if (!bn) { alert("지점을 먼저 선택해주세요."); return; }
                            if (showLockerPicker) { setShowLockerPicker(false); return; }
                            loadAvailableLockers(bn);
                          }}>빈 락커</button>
                      </div>
                      {showLockerPicker && (
                        <div style={{ marginTop: 6, maxHeight: 160, overflowY: "auto", border: "1px solid var(--line)", borderRadius: 6, background: "var(--bg)" }}>
                          {availableLockers.length === 0 ? (
                            <div style={{ padding: "8px 12px", fontSize: 12, color: "var(--muted)" }}>빈 락커 없음</div>
                          ) : availableLockers.map((l: any) => (
                            <div key={`${l.locker_zone}-${l.locker_no}`}
                              style={{ padding: "7px 12px", fontSize: 13, cursor: "pointer", borderBottom: "1px solid var(--line)" }}
                              onClick={() => { setForm({ ...form, locker_no: l.locker_zone ? `${l.locker_zone}-${l.locker_no}` : String(l.locker_no) }); setShowLockerPicker(false); }}>
                              {l.locker_zone ? `${l.locker_zone}-${l.locker_no}` : l.locker_no}번
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                    <div>
                      <div style={{ fontSize: 12, color: "var(--muted)", marginBottom: 4 }}>락커 만료일</div>
                      <input type="date" className="input" style={{ width: 150 }}
                        value={(form as any).locker_end_date || (isEdit ? "" : form.end_date)}
                        onChange={(e) => setForm({ ...form, locker_end_date: e.target.value } as any)} />
                    </div>
                  </div>
                )}
              </div>

              {/* ── 메모 ── */}
              <div style={{ marginBottom: 20 }}>
                <div className="em-section-title">메모</div>
                <div className="em-field">
                  <label className="em-label">메모</label>
                  <textarea placeholder="특이사항, 참고 내용" value={form.memo} onChange={(e) => setForm({ ...form, memo: e.target.value })} style={{ minHeight: 72 }} />
                </div>
              </div>

              {/* ── 결제 정보 (신규 등록 시에만) ── */}
              {!isEdit && (
                <div style={{ marginBottom: 4 }}>
                  <div style={{ paddingBottom: 6, borderBottom: "1px solid var(--line)", marginBottom: 14 }}>
                    <span style={{ fontSize: 12, fontWeight: 700, color: "#6b7280", letterSpacing: ".05em", textTransform: "uppercase" }}>결제 정보 (선택)</span>
                  </div>
                  <div className="em-grid3">
                    <div className="em-field">
                      <label className="em-label">결제금액</label>
                      <input type="number" placeholder="금액 (원)" value={(form as any).payment_amount || ""} onChange={(e) => setForm({ ...form, payment_amount: e.target.value, payment_changed: true } as any)} />
                    </div>
                    <div>
                      <div className="em-label">결제수단</div>
                      <div style={{ display: "flex", gap: 6 }}>
                        {[["CARD", "카드"], ["CASH", "현금"], ["TRANSFER", "계좌이체"]].map(([v, l]) => (
                          <button key={v} type="button" className={`em-method-btn${(form as any).payment_method_new === v ? " active" : ""}`} onClick={() => setForm({ ...form, payment_method_new: v, payment_changed: true } as any)}>{l}</button>
                        ))}
                      </div>
                    </div>
                    <div className="em-field">
                      <label className="em-label">결제일</label>
                      <input type="date" value={(form as any).payment_date_new || today} onChange={(e) => setForm({ ...form, payment_date_new: e.target.value, payment_changed: true } as any)} />
                    </div>
                  </div>
                </div>
              )}
              {/* 수정 모드: 결제·재등록은 상세 페이지에서 */}
              {isEdit && (
                <div style={{ padding: "10px 14px", background: "#f8fafc", border: "1px solid #e5e7eb", borderRadius: 8, fontSize: 13, color: "#6b7280" }}>
                  결제 수정·재등록은 <strong style={{ color: "#2563eb", cursor: "pointer" }} onClick={() => { location.href = `/member-detail?member_id=${form.member_id}`; }}>회원 상세</strong>에서 할 수 있어요.
                </div>
              )}
            </div>

            {/* ── 하단 버튼 (고정) ── */}
            <div style={{ padding: "14px 24px", borderTop: "1px solid var(--line)", display: "flex", alignItems: "center", gap: 8, flexShrink: 0, flexWrap: "wrap", background: "var(--bg)" }}>
              {/* 왼쪽: 보조 액션 */}
              {isEdit && form.member_id && (
                <div style={{ display: "flex", gap: 8 }}>
                  <button className="btn secondary" style={{ fontSize: 13, height: 36, padding: "0 14px" }} onClick={() => { setShowForm(false); openHold({ ...form, member_id: form.member_id }); }}>휴회</button>
                  <button className="btn secondary" style={{ fontSize: 13, height: 36, padding: "0 14px" }} onClick={() => { location.href = `/member-detail?member_id=${form.member_id}`; }}>상세</button>
                  <button className="btn secondary" style={{ fontSize: 13, height: 36, padding: "0 14px", color: "#ef4444" }} onClick={() => { deleteMember(form); setShowForm(false); }}>삭제</button>
                </div>
              )}
              {/* 오른쪽: 주 액션 */}
              <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                <button className="btn secondary" style={{ fontSize: 13, height: 36, padding: "0 16px" }} onClick={() => setShowForm(false)}>취소</button>
                <button className="btn" style={{ fontSize: 13, height: 36, padding: "0 20px", fontWeight: 700 }} onClick={saveMember}>{isEdit ? "수정 저장" : "회원 저장"}</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showExtendForm && extendMember && (
        <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", display: "flex", alignItems: "center", justifyContent: "center", zIndex: 9999, padding: 16 }} onClick={() => setShowExtendForm(false)}>
          <div style={{ background: "#fff", borderRadius: 10, width: "100%", maxWidth: 800, maxHeight: "90vh", display: "flex", flexDirection: "column", boxShadow: "0 8px 40px rgba(0,0,0,.18)" }} onClick={e => e.stopPropagation()}>

            {/* 헤더 */}
            <div style={{ padding: "14px 20px", borderBottom: "1px solid #e5e7eb", display: "flex", justifyContent: "space-between", alignItems: "center", flexShrink: 0 }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 700, color: "#111827" }}>회원권 재등록</div>
                <div style={{ fontSize: 13, color: "#6b7280", marginTop: 2 }}>{extendMember.name} · 현재: {extendMember.product_name}</div>
              </div>
              <button onClick={() => setShowExtendForm(false)} style={{ background: "none", border: "none", fontSize: 20, color: "#9ca3af", cursor: "pointer", lineHeight: 1 }}>✕</button>
            </div>

            {/* 폼 본문 */}
            <div style={{ padding: "18px 20px", display: "flex", flexDirection: "column", gap: 12, overflowY: "auto", flex: 1 }}>

              {/* 프로그램 + 주N회 — 2열 그리드 */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>프로그램 <span style={{ color: "#dc2626" }}>*</span></div>
                  <select className="input" style={{ height: "auto", minHeight: 38, padding: "8px 10px", lineHeight: "1.4", fontSize: 14 }} value={reregForm.product_name} onChange={(e) => setReregForm({ ...reregForm, product_name: e.target.value, total_count: "" })}>
                    <option value="">선택</option>
                    {products.filter((p: any) => p.option_value === "PERIOD").map((p: any) => (
                      <option key={p.option_name} value={p.option_name}>{p.option_name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>주N회 제한</div>
                  <select className="input" style={{ height: "auto", minHeight: 38, padding: "8px 10px", lineHeight: "1.4", fontSize: 14 }} value={reregForm.weekly_limit ?? ""} onChange={e => setReregForm({ ...reregForm, weekly_limit: e.target.value === "" ? null : Number(e.target.value) })}>
                    <option value="">--</option>
                    <option value="1">주1회</option>
                    <option value="2">주2회</option>
                    <option value="3">주3회</option>
                  </select>
                </div>
              </div>

              {reregForm.product_name && products.find(p => p.option_name === reregForm.product_name)?.option_value !== "DAILY" && (
                <label style={{ display: "grid", gap: 6, fontSize: 13 }}>
                  총 이용횟수
                  <input className="input" type="number" min="1" step="1" value={reregForm.total_count ?? ""}
                    placeholder="비워두면 상품 설정 적용"
                    onChange={e => setReregForm({ ...reregForm, total_count: e.target.value })} />
                  <span style={{ color: "#475569" }}>직접 입력하면 해당 기간에 입력한 횟수만큼 이용할 수 있어요.</span>
                </label>
              )}
              {/* 시작일 / 결제일 */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                {(() => {
                  const selProduct = products.find((p: any) => p.option_name === reregForm.product_name);
                  const isDaily = selProduct?.option_value === "DAILY";
                  return isDaily ? (
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>이용일</div>
                      <input className="input" type="date" style={{ height: 38, fontSize: 14 }}
                        value={(reregForm as any).use_date || reregForm.payment_date}
                        onChange={(e) => setReregForm({ ...reregForm, use_date: e.target.value } as any)} />
                      <div style={{ fontSize: 11, color: "#f97316", marginTop: 3 }}>일일권 사용 날짜</div>
                    </div>
                  ) : (
                    <div>
                      <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>시작일</div>
                      <input className="input" type="date" style={{ height: 38, fontSize: 14 }}
                        value={(reregForm as any).start_date || reregForm.payment_date}
                        onChange={(e) => setReregForm({ ...reregForm, start_date: e.target.value } as any)} />
                      <div style={{ fontSize: 11, color: "#6b7280", marginTop: 3 }}>기존 회원권과 겹치면 가능한 시작일을 안내합니다.</div>
                    </div>
                  );
                })()}
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>결제일</div>
                  <input className="input" type="date" style={{ height: 38, fontSize: 14 }}
                    value={reregForm.payment_date}
                    onChange={(e) => setReregForm({ ...reregForm, payment_date: e.target.value })} />
                </div>
              </div>

              {/* 실결제금액 / 결제수단 */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>실결제금액 <span style={{ color: "#dc2626" }}>*</span></div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <input className="input" type="number" placeholder="0" style={{ height: 38, fontSize: 14, fontWeight: 700, color: "var(--accent)", flex: 1 }}
                      value={reregForm.final_amount}
                      onChange={(e) => setReregForm({ ...reregForm, final_amount: e.target.value, amount: e.target.value })} />
                    <span style={{ fontSize: 13, color: "#6b7280", whiteSpace: "nowrap" }}>원</span>
                  </div>
                </div>
                <div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>결제수단</div>
                  <select className="input" style={{ height: 38, fontSize: 14 }} value={reregForm.payment_method} onChange={(e) => setReregForm({ ...reregForm, payment_method: e.target.value })}>
                    <option value="CARD">카드</option>
                    <option value="CASH">현금</option>
                    <option value="TRANSFER">계좌이체</option>
                  </select>
                </div>
              </div>

              {/* 메모 — 전체 너비 */}
              <div>
                <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>메모 <span style={{ fontWeight: 400, color: "#9ca3af" }}>(선택)</span></div>
                <textarea className="input" placeholder="메모" rows={2} style={{ fontSize: 14, resize: "vertical", lineHeight: "1.5" }}
                  value={reregForm.memo}
                  onChange={(e) => setReregForm({ ...reregForm, memo: e.target.value })} />
              </div>

              <label style={{ display: "grid", gap: 6, marginBottom: 12 }}>
                운동복 대여
                <select className="input" value={reregForm.renewal_uniform === undefined ? "" : String(reregForm.renewal_uniform)}
                  onChange={e => setReregForm({ ...reregForm, renewal_uniform: e.target.value === "" ? undefined : e.target.value === "true" })}>
                  <option value="">현재 설정 유지</option>
                  <option value="true">대여 사용</option>
                  <option value="false">대여 안 함</option>
                </select>
              </label>
              {/* 락커 연장 (있을 때만) */}
              {!extendMember.locker_no && (
                <div style={{ display: "grid", gap: 8 }}>
                  <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input type="checkbox" checked={!!reregForm.new_locker} onChange={e => {
                      setShowLockerPicker(false);
                      setReregForm({ ...reregForm, new_locker: e.target.checked ? { locker_no: "", locker_zone: "", end_date: "" } : undefined });
                    }} />
                    새 락커 함께 배정
                  </label>
                  {reregForm.new_locker && (
                    <>
                      <label>락커 번호
                        <input className="input" inputMode="numeric" value={reregForm.new_locker.locker_no}
                          onChange={e => setReregForm({ ...reregForm, new_locker: { ...reregForm.new_locker!, locker_no: e.target.value, locker_zone: "" } })} />
                      </label>
                      <button className="btn secondary" type="button" onClick={() => loadAvailableLockers(extendMember.branch_name)}>빈 락커 보기</button>
                      {showLockerPicker && (
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 6, maxHeight: 160, overflowY: "auto" }}>
                          {availableLockers.length === 0 && <span>빈 락커 없음</span>}
                          {availableLockers.map(locker => (
                            <button key={`${locker.locker_zone}-${locker.locker_no}`} className="btn secondary" type="button"
                              onClick={() => {
                                setReregForm({ ...reregForm, new_locker: { ...reregForm.new_locker!, locker_no: String(locker.locker_no), locker_zone: locker.locker_zone } });
                                setShowLockerPicker(false);
                              }}>{locker.locker_zone}-{locker.locker_no}</button>
                          ))}
                        </div>
                      )}
                      {reregForm.new_locker.locker_zone && <span>선택한 구역 {reregForm.new_locker.locker_zone}</span>}
                      <label>락커 종료일 <span style={{ color: "#6b7280" }}>(선택하지 않으면 회원권 만료일)</span>
                        <input type="date" className="input" value={reregForm.new_locker.end_date}
                          onChange={e => setReregForm({ ...reregForm, new_locker: { ...reregForm.new_locker!, end_date: e.target.value } })} />
                      </label>
                    </>
                  )}
                </div>
              )}
              {extendMember.locker_no && (
                <div style={{ padding: "12px 14px", background: "#f8fafc", borderRadius: 8, border: "1px solid #e5e7eb" }}>
                  <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 6 }}>
                    현재 락커: <strong>{extendMember.locker_no}</strong>
                    {extendMember.locker_end_date
                      ? <span style={{ marginLeft: 8 }}>락커 종료일: {String(extendMember.locker_end_date).slice(0, 10)}</span>
                      : extendMember.end_date
                        ? <span style={{ marginLeft: 8, color: "#9ca3af" }}>회원권 종료일: {extendMember.end_date.slice(0, 10)}</span>
                        : null
                    }
                  </div>
                  <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14 }}>
                    <input type="checkbox" checked={!!(reregForm as any).extend_locker}
                      onChange={(e) => setReregForm({ ...reregForm, extend_locker: e.target.checked } as any)} />
                    락커 기간도 함께 연장
                  </label>
                  {(reregForm as any).extend_locker && (() => {
                    const selProd = products.find((p: any) => p.option_name === reregForm.product_name);
                    const durationMonths = Number(selProd?.duration_months || 0);
                    const startDate = (reregForm as any).start_date || reregForm.payment_date;
                    const computedEnd = durationMonths > 0 ? addMonths(startDate, durationMonths) : (reregForm as any).end_date || "";
                    const displayEnd = (reregForm as any).locker_end_date || computedEnd;
                    return (
                      <div style={{ marginTop: 10 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, color: "#6b7280", marginBottom: 4 }}>
                          락커 종료일 <span style={{ color: "#f97316" }}>(변경 후: {displayEnd || "미정"})</span>
                        </div>
                        <input className="input" type="date" style={{ height: 38, fontSize: 14 }}
                          value={displayEnd}
                          onChange={(e) => setReregForm({ ...reregForm, locker_end_date: e.target.value } as any)} />
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* 푸터 버튼 */}
            <div style={{ padding: "12px 20px", borderTop: "1px solid #e5e7eb", display: "flex", justifyContent: "flex-end", gap: 8, flexShrink: 0 }}>
              <button className="btn secondary" disabled={reregSaving} style={{ height: 38, fontSize: 14, padding: "0 18px" }} onClick={() => setShowExtendForm(false)}>취소</button>
              <button className="btn" disabled={reregSaving} style={{ height: 38, fontSize: 14, padding: "0 18px" }} onClick={saveRereg}>{reregSaving ? "처리 중..." : "재등록 저장"}</button>
            </div>

          </div>
        </div>
      )}

      {showSmsPreview && (
        <div className="card" style={{ marginBottom: 18, borderRadius: 24 }}>
          <h2>문자 미리보기</h2>

          <textarea
            className="input"
            value={smsMessage}
            onChange={(e) => setSmsMessage(e.target.value)}
            style={{ minHeight: 220, width: "100%" }}
          />

          <div style={{ display: "flex", gap: 10, marginTop: 16 }}>
            <button
              className="btn"
              onClick={async () => {
                const res = await apiFetch("/api/sms/send", {
                  method: "POST",
                  body: JSON.stringify({
                    branch_name: extendMember?.branch_name,
                    message: smsMessage,
                    is_test: true,
                    test_phone: extendMember?.phone,
                  }),
                });

                const data = await res.json();

                if (data.success) {
                  alert("문자 발송 완료 😎");
                } else {
                  alert(data.message || "문자 발송 실패");
                }

                setShowSmsPreview(false);
                setExtendMember(null);
              }}
            >
              문자 보내기
            </button>

            <button
              className="btn secondary"
              onClick={() => {
                setShowSmsPreview(false);
                setExtendMember(null);
              }}
            >
              취소
            </button>
          </div>
        </div>
      )}

      {showBulkExtend && (
        <div style={{
          position: "fixed", inset: 0, background: "rgba(0,0,0,0.45)", zIndex: 9999,
          display: "flex", alignItems: "center", justifyContent: "center"
        }}>
          <div className="card" style={{ width: 420, borderRadius: 16, padding: 28 }}>
            <h2 style={{ marginTop: 0, fontSize: 18, textAlign: "center", marginBottom: 20 }}>- 기간일괄연장 -</h2>

            <table style={{ width: "100%", borderCollapse: "collapse", marginBottom: 16, fontSize: 13 }}>
              <tbody>
                <tr>
                  <td style={{ background: "#f3f4f6", padding: "10px 14px", fontWeight: 600, width: 72, verticalAlign: "top", border: "1px solid #e5e7eb" }}>구분</td>
                  <td style={{ padding: "10px 14px", border: "1px solid #e5e7eb" }}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                      <input type="checkbox" checked readOnly /> 티켓기간
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                      <input type="checkbox" checked={bulkExtendExcludeHold} onChange={e => setBulkExtendExcludeHold(e.target.checked)} />
                      정지중인 티켓은 제외
                    </label>
                    <label style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <input type="checkbox" checked={bulkExtendExcludeNotStarted} onChange={e => setBulkExtendExcludeNotStarted(e.target.checked)} />
                      미시작 사용권은 제외
                    </label>
                  </td>
                </tr>
                {isAdminOrOwner && (
                  <tr>
                    <td style={{ background: "#f3f4f6", padding: "10px 14px", fontWeight: 600, border: "1px solid #e5e7eb" }}>지점</td>
                    <td style={{ padding: "10px 14px", border: "1px solid #e5e7eb" }}>
                      <select className="input" style={{ width: "100%" }} value={bulkExtendBranch} onChange={e => setBulkExtendBranch(e.target.value)}>
                        <option value="">지점을 선택하세요</option>
                        <option value="철산점">철산점</option>
                        <option value="목동점">목동점</option>
                        <option value="신정점">신정점</option>
                        <option value="개봉점">개봉점</option>
                      </select>
                    </td>
                  </tr>
                )}
                {!isAdminOrOwner && (
                  <tr>
                    <td style={{ background: "#f3f4f6", padding: "10px 14px", fontWeight: 600, border: "1px solid #e5e7eb" }}>지점</td>
                    <td style={{ padding: "10px 14px", border: "1px solid #e5e7eb" }}><strong>{user?.branch_name}</strong></td>
                  </tr>
                )}
                <tr>
                  <td style={{ background: "#f3f4f6", padding: "10px 14px", fontWeight: 600, verticalAlign: "top", border: "1px solid #e5e7eb" }}>조정일</td>
                  <td style={{ padding: "10px 14px", border: "1px solid #e5e7eb" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                      <span style={{ fontSize: 12, color: "#555", width: 44 }}>기준일 :</span>
                      <input type="date" className="input" style={{ flex: 1 }} value={bulkExtendBaseDate} onChange={e => setBulkExtendBaseDate(e.target.value)} />
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                      <span style={{ fontSize: 12, color: "#555", width: 44 }}>조정일 :</span>
                      <select className="input" style={{ width: 60 }} value={bulkExtendDirection} onChange={e => setBulkExtendDirection(e.target.value)}>
                        <option value="+">+</option>
                        <option value="-">-</option>
                      </select>
                      <input type="number" className="input" min={1} style={{ width: 70 }} value={bulkExtendDays} onChange={e => setBulkExtendDays(e.target.value)} />
                      <span style={{ fontSize: 13 }}>일</span>
                    </div>
                    <div style={{ fontSize: 11, color: "#888", lineHeight: 1.6 }}>
                      ※ 기간을 연장시켜줄 경우는 + 선택하고 줄여줄 경우는 - 를 선택합니다.<br/>
                      ※ 선택된 조정일 만큼 체크된 기간이 유효회원을 기준으로 변경 적용됩니다.<br/>
                      ※ 선택한 기준일에 당시의 유효회원을 기준으로 적용됩니다.
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>

            <p style={{ color: "#ef4444", fontSize: 12, textAlign: "center", marginBottom: 16 }}>
              ※ 유효회원 전체가 적용되니 신중하게 체크하시고 변경하시기 바랍니다.
            </p>

            <div style={{ display: "flex", gap: 10 }}>
              <button
                className="btn"
                style={{ flex: 1, background: "#374151", color: "#fff" }}
                onClick={async () => {
                  const targetBranch = isAdminOrOwner ? bulkExtendBranch : user?.branch_name;
                  if (!targetBranch) { alert("지점을 선택해주세요"); return; }
                  const days = parseInt(bulkExtendDays);
                  if (!days || days <= 0) { alert("조정일을 입력해주세요"); return; }
                  const actualDays = bulkExtendDirection === "-" ? -days : days;
                  const label = bulkExtendDirection === "+" ? `${days}일 연장` : `${days}일 단축`;
                  if (!confirm(`${targetBranch} 유효회원 만료일을 ${label}하시겠습니까?`)) return;
                  const res = await apiFetch("/api/members/bulk-extend", {
                    method: "POST",
                    body: JSON.stringify({
                      branch_name: targetBranch,
                      days: actualDays,
                      base_date: bulkExtendBaseDate,
                      exclude_hold: bulkExtendExcludeHold,
                      exclude_not_started: bulkExtendExcludeNotStarted,
                    }),
                  });
                  const data = await res.json();
                  if (data.success) {
                    alert(data.message);
                    setShowBulkExtend(false);
                    loadMembers(user);
                  } else {
                    alert(data.message || "변경 실패");
                  }
                }}
              >
                일괄변경
              </button>
              <button className="btn" style={{ flex: 1 }} onClick={() => setShowBulkExtend(false)}>
                취소
              </button>
            </div>
          </div>
        </div>
      )}

      {showHoldForm && holdMember && (
        <div className="card" style={{ marginBottom: 18, borderRadius: 24 }}>
          <h2>휴회 처리</h2>

          <div style={{ color: "#aaa", marginBottom: 14 }}>
            {holdMember.name} / 현재 만료일 {holdMember.end_date?.slice(0, 10)}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
            <input
              className="input"
              type="date"
              value={holdForm.hold_start}
              onChange={(e) =>
                setHoldForm({ ...holdForm, hold_start: e.target.value })
              }
            />

            <input
              className="input"
              type="date"
              value={holdForm.hold_end}
              onChange={(e) =>
                setHoldForm({ ...holdForm, hold_end: e.target.value })
              }
            />

            <input
              className="input"
              placeholder="휴회 사유"
              value={holdForm.reason}
              onChange={(e) =>
                setHoldForm({ ...holdForm, reason: e.target.value })
              }
            />
          </div>

          <div style={{ display: "flex", gap: 10, marginTop: 14 }}>
            <button className="btn" onClick={saveHold}>
              휴회 처리
            </button>

            <button className="btn secondary" onClick={() => setShowHoldForm(false)}>
              취소
            </button>
          </div>
        </div>
      )}

      {/* 테이블 — 고정 헤더 + 내부 스크롤 */}
      {!embedMode && <p className="mobile-scroll-hint">회원 목록은 좌우로 밀어 나머지 항목을 확인하세요.</p>}
      <div
        className="card erp-member-list"
        style={{
          borderRadius: 12,
          padding: 0,
          display: embedMode ? "none" : undefined,
        }}
      >
        {/* 고정 헤더 */}
        <div
          className="erp-member-grid-row"
          style={{
            display: "grid",
            gridTemplateColumns: memberGridColumns,
            gap: 8,
            padding: "7px 12px",
            borderBottom: "1px solid #374151",
            color: "#9ca3af",
            fontSize: 11,
            fontWeight: 900,
            alignItems: "center",
            background: "rgba(255,255,255,0.04)",
            flexShrink: 0,
            letterSpacing: "0.03em",
          }}
        >
          <div>#</div>
          <div>회원명</div>
          {showBranchCol && <div>지점</div>}
          <div>프로그램</div>
          <div>이용기간</div>
          <div>잔여</div>
          <div>락카</div>
          <div>출석번호</div>
          <div>상태</div>
          <div>가입일</div>
          <div>관리</div>
        </div>

        <div>
          {pagedMembers.map((m, index) => {
            const status = getStatus(m);
            const remaining = getRemainingDisplay(m);

            return (
              <div
                key={m.member_id}
                className="erp-member-grid-row"
                style={{
                  display: "grid",
                  gridTemplateColumns: memberGridColumns,
                  gap: 8,
                  padding: "5px 12px",
                  borderBottom: "1px solid #1f2937",
                  alignItems: "center",
                  cursor: "pointer",
                  fontSize: 13,
                  minHeight: 36,
                }}
                onClick={() => {
                  location.href = `/member-detail?member_id=${m.member_id}`;
                }}
              >
                <div style={{ color: "#6b7280", fontSize: 11 }}>{(page - 1) * pageSize + index + 1}</div>

                <div style={{ fontWeight: 700, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{m.name}</div>

                {showBranchCol && (
                  <div style={{ color: "#60a5fa", fontSize: 12, fontWeight: 700 }}>
                    {m.branch_name}
                  </div>
                )}

                <div style={{ fontSize: 12, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {m.product_name
                    ? (m.weekly_limit ? `주${m.weekly_limit}회 · ${m.product_name}` : m.product_name)
                    : <span style={{ color: "#555" }}>미등록</span>}
                </div>

                <div style={{ fontSize: 11, color: "#9ca3af" }}>
                  {m.start_date?.slice(0, 10) || "-"} ~ {m.end_date?.slice(0, 10) || "-"}
                </div>

                <div style={{ fontWeight: 700, color: remaining.color, fontSize: 13 }}>
                  {remaining.text}
                </div>

                <div style={{ fontSize: 12, color: m.locker_no ? "#e2e8f0" : "#4b5563" }}>
                  {m.locker_no ? (m.locker_zone && m.locker_zone !== "락카" ? `${m.locker_zone}-${m.locker_no}` : String(m.locker_no)) : "없음"}
                </div>

                <div style={{ fontSize: 12, color: "#9ca3af" }}>{m.checkin_code || "-"}</div>

                <div>
                  <span
                    style={{
                      background: `${status.color}22`,
                      color: status.color,
                      padding: "2px 7px",
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 900,
                      whiteSpace: "nowrap",
                    }}
                  >
                    {status.text}
                  </span>
                </div>

                <div style={{ fontSize: 11, color: "#6b7280" }}>
                  {m.join_date?.slice(0, 10) || m.start_date?.slice(0, 10) || "-"}
                </div>

                <div
                  style={{ display: "flex", gap: 5, flexWrap: "nowrap" }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    className="btn secondary"
                    onClick={() => openEdit(m)}
                    style={{ ...miniBtnStyle, height: 28, padding: "3px 8px" }}
                  >
                    수정
                  </button>
                  <button
                    className="btn"
                    onClick={() => openExtend(m)}
                    style={{ ...miniBtnStyle, height: 28, padding: "3px 8px" }}
                  >
                    재등록
                  </button>
                </div>
              </div>
            );
          })}

          {filtered.length === 0 && (
            <div style={{ padding: 32, textAlign: "center", color: "#555" }}>
              회원이 없습니다.
            </div>
          )}
        </div>

        {/* 페이지네이션 (테이블 하단 고정) */}
        {totalPages > 1 && (
          <nav
            className="erp-member-pagination"
            aria-label="회원 목록 페이지"
            style={{
              display: "flex",
              justifyContent: "center",
              alignItems: "center",
              gap: 4,
              padding: "6px 12px",
              borderTop: "1px solid #1f2937",
              flexShrink: 0,
              flexWrap: "wrap",
            }}
          >
            <button
              className="btn secondary"
              style={{ height: 28, padding: "0 10px", fontSize: 12 }}
              disabled={page === 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              이전
            </button>

            {(() => {
              const groupSize = 10;
              const currentGroup = Math.floor((page - 1) / groupSize);
              const startPage = currentGroup * groupSize + 1;
              const endPage = Math.min(startPage + groupSize - 1, totalPages);
              return (
                <>
                  {startPage > 1 && (
                    <button className="btn secondary" style={{ height: 28, padding: "0 8px", fontSize: 12 }}
                      onClick={() => setPage(Math.max(1, startPage - groupSize))}>◀◀</button>
                  )}
                  {Array.from({ length: endPage - startPage + 1 }).map((_, i) => {
                    const pageNum = startPage + i;
                    return (
                      <button key={pageNum}
                        className={page === pageNum ? "btn" : "btn secondary"}
                        aria-current={page === pageNum ? "page" : undefined}
                        style={{ height: 28, minWidth: 32, padding: "0 6px", fontSize: 12 }}
                        onClick={() => setPage(pageNum)}>
                        {pageNum}
                      </button>
                    );
                  })}
                  {endPage < totalPages && (
                    <button className="btn secondary" style={{ height: 28, padding: "0 8px", fontSize: 12 }}
                      onClick={() => setPage(Math.min(totalPages, startPage + groupSize))}>▶▶</button>
                  )}
                </>
              );
            })()}

            <button
              className="btn secondary"
              style={{ height: 28, padding: "0 10px", fontSize: 12 }}
              disabled={page === totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              다음
            </button>

            <span style={{ fontSize: 11, color: "#6b7280", marginLeft: 4 }}>
              {page} / {totalPages}
            </span>
          </nav>
        )}
      </div>
    </AppShell>
  );
}
