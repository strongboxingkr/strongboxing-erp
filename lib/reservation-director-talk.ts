import type { PoolConnection, RowDataPacket } from "mysql2/promise";

import { getBranchProfiles } from "@/lib/branch-integrations";

export function hasCompleteReservationContact(name: unknown, phone: unknown) {
  return typeof name === "string" && !!name.trim() && !/[*＊•●○]/.test(name)
    && /^010\d{8}$/.test(String(phone ?? "").replace(/[\s-]/g, ""));
}

export async function sendVerifiedReservationDirectorTalk(
  db: PoolConnection,
  booking: {
    branch: string;
    date: string;
    time: string;
    customerName: string;
    customerPhone: string;
    product: string;
    status: string;
  },
): Promise<"accepted" | "failed" | "skipped"> {
  const profile = getBranchProfiles().get(booking.branch);
  if (!profile) return "skipped";
  const appKey = process.env.NHN_ALIMTALK_APP_KEY?.trim();
  const secretKey = process.env.NHN_ALIMTALK_SECRET_KEY?.trim();
  const senderKey = process.env[`NHN_ALIMTALK_SENDER_KEY_${profile}`]?.trim();
  const templateCode = process.env[`NHN_ALIMTALK_TEMPLATE_CODE_${profile}`]?.trim();
  if (!appKey || !secretKey || !senderKey || !templateCode) return "skipped";

  try {
    const [rows] = await db.query<RowDataPacket[]>(
      `SELECT option_value FROM settings_options
       WHERE option_type = 'RESERVATION_ALERT_PHONE' AND option_name = ? AND use_yn = 'Y'
       LIMIT 1`,
      [booking.branch],
    );
    const to = String(rows[0]?.option_value ?? "").replace(/\D/g, "");
    if (!/^010\d{8}$/.test(to)) return "skipped";

    const response = await fetch(
      `https://kakaotalk-bizmessage.api.nhncloudservice.com/alimtalk/v2.3/appkeys/${encodeURIComponent(appKey)}/messages`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Secret-Key": secretKey },
        body: JSON.stringify({
          senderKey,
          templateCode,
          recipientList: [{
            recipientNo: to,
            templateParameter: {
              지점: booking.branch,
              예약일시: `${booking.date} ${booking.time}`.trim(),
              예약자명: booking.customerName,
              연락처: booking.customerPhone,
              예약상품: booking.product,
              예약상태: booking.status,
            },
            resendParameter: { isResend: false },
          }],
        }),
        signal: AbortSignal.timeout(5000),
      },
    );
    const result = await response.json();
    if (!response.ok || result?.header?.isSuccessful !== true || result?.message?.sendResults?.[0]?.resultCode !== 0) {
      console.error("관장 예약 알림톡 요청 거절", booking.branch, response.status);
      return "failed";
    }
    return "accepted";
  } catch {
    console.error("관장 예약 알림톡 요청 실패", booking.branch);
    return "failed";
  }
}
