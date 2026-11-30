import { google } from "googleapis";
import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { SolapiMessageService } from "solapi";
import type { PoolConnection, RowDataPacket } from "mysql2/promise";
import pool from "@/lib/db";
import { getUserFromRequest, isAdminOrOwner } from "@/lib/auth";
import { kstToday } from "@/lib/membership-ops";

const receiptSenderKeys: Record<string, string> = {
  철산점: "SOLAPI_FROM_CHULSAN",
  목동점: "SOLAPI_FROM_MOKDONG",
  개봉점: "SOLAPI_FROM_GAEBONG",
  신정점: "SOLAPI_FROM_SINJEONG",
};

async function sendHomepageReceipt(db: PoolConnection, booking: {
  branch: string; name: string; phone: string; date: string; time: string;
}) {
  const from = (process.env[receiptSenderKeys[booking.branch]] || "").replace(/\D/g, "");
  const to = booking.phone;
  const { SOLAPI_API_KEY: apiKey, SOLAPI_API_SECRET: apiSecret } = process.env;
  if (!/^010\d{8}$/.test(to) || !from || !apiKey || !apiSecret) return "skipped";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(booking.date) || booking.date < kstToday() ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(booking.time)) return "skipped";

  const message = `[스트롱복싱 ${booking.branch}] 예약 신청이 접수되었습니다. 신청하신 방문 일시: ${booking.date} ${booking.time}. 담당자가 확인 후 예약 확정 안내를 보내드립니다.`;
  let sent = false;
  try {
    const service = new SolapiMessageService(apiKey, apiSecret);
    const result = await service.send([{ to, from, text: message }], { allowDuplicates: false });
    sent = result.failedMessageList.length === 0;
  } catch {
    console.error("홈페이지 예약 접수 문자 발송 요청 실패");
  }

  try {
    await db.query(
      `INSERT INTO sms_logs (branch_name, target_type, receiver_name, receiver_phone, message, send_status, provider)
       VALUES (?, 'RESERVATION_RECEIPT', ?, ?, ?, ?, 'SOLAPI')`,
      [booking.branch, booking.name, to, message, sent ? "SENT" : "FAILED"]
    );
  } catch {
    console.error("홈페이지 예약 접수 문자 이력 저장 실패");
  }
  return sent ? "sent" : "failed";
}

function decodeBase64(data?: string) {
  if (!data) return "";

  return Buffer.from(
    data.replace(/-/g, "+").replace(/_/g, "/"),
    "base64"
  ).toString("utf-8");
}

function getBody(payload: any): string {
  if (!payload) return "";

  if (payload.body?.data) {
    return decodeBase64(payload.body.data);
  }

  if (payload.parts?.length) {
    return payload.parts.map((p: any) => getBody(p)).join("\n");
  }

  return "";
}

function getHeader(headers: any[], name: string) {
  return (
    headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ||
    ""
  );
}

function cleanText(text: string) {
  return String(text || "")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

function detectBranch(text: string) {
  if (text.includes("철산")) return "철산점";
  if (text.includes("목동")) return "목동점";
  if (text.includes("개봉")) return "개봉점";
  if (text.includes("신정")) return "신정점";
  return "미확인";
}

function detectStatus(text: string) {
  if (text.includes("취소")) return "취소";
  if (text.includes("변경")) return "예약변경";
  if (text.includes("노쇼")) return "노쇼";
  if (text.includes("확정")) return "예약확정";
  if (text.includes("접수")) return "예약접수";
  return "예약접수";
}

function pickName(text: string) {
  const patterns = [
    /이름[:\s]*([가-힣a-zA-Z*]+)/,
    /예약자명\s*\n?\s*([가-힣a-zA-Z*]+님?)/,
    /예약자명\s+([가-힣a-zA-Z*]+님?)/,
    /예약자\s*\n?\s*([가-힣a-zA-Z*]+님?)/,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (match?.[1]) return match[1].replace(/\s+/g, "").replace(/님$/, "").trim();
  }

  return "미확인";
}

function pickPhone(text: string) {
  return text.match(/010[-\s]?\d{4}[-\s]?\d{4}/)?.[0] || "";
}

function normalizePhone(value: string) {
  const onlyNumber = String(value || "").replace(/[^0-9]/g, "");
  const match = onlyNumber.match(/010\d{8}/);
  return match ? match[0] : onlyNumber.slice(0, 20);
}

function hasUnmaskedName(value: unknown) {
  const name = String(value ?? "").trim();
  return name !== "" && name !== "미확인" && !/[*＊○●•…]/.test(name);
}

function hasFullPhone(value: unknown) {
  return /^0\d{9,10}$/.test(String(value ?? "").replace(/[-\s()]/g, ""));
}

function pickRequestedAt(text: string) {
  const match = text.match(
    /예약신청\s*일시\s*\n?\s*(\d{4})\.(\d{1,2})\.(\d{1,2})\.?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?/
  );

  if (!match) return "";

  const y = match[1];
  const mo = String(match[2]).padStart(2, "0");
  const d = String(match[3]).padStart(2, "0");
  const h = String(match[4]).padStart(2, "0");
  const mi = String(match[5]).padStart(2, "0");
  const s = String(match[6] || "00").padStart(2, "0");

  return `${y}-${mo}-${d} ${h}:${mi}:${s}`;
}

function pickHomepageValue(text: string, label: string) {
  const match = text.match(new RegExp(`${label}\\s*[:：]\\s*([^\\n]+)`));
  return match?.[1]?.trim() || "";
}

function pickHomepageReservationNo(text: string) {
  return pickHomepageValue(text, "예약번호");
}

function pickHomepageReservation(subject: string, text: string) {
  const subjectMatch = subject.match(
      /\[홈페이지예약\](?:\[(?:방문 상담|일일 체험)\])?\[([^\]]+)\]\[([^\]]+)\]\s*([^/]+)\s*\/\s*(\d{4}-\d{2}-\d{2})\s*(\d{2}:\d{2})/
    );

  const reservation_no =
    subjectMatch?.[1]?.trim() || pickHomepageValue(text, "예약번호");

  const branch_name =
    subjectMatch?.[2]?.trim() || pickHomepageValue(text, "지점") || detectBranch(text);

  const customer_name =
    subjectMatch?.[3]?.trim() || pickHomepageValue(text, "이름") || "미확인";

  const reservation_date =
    subjectMatch?.[4] || pickHomepageValue(text, "예약일");

  const reservation_time =
    subjectMatch?.[5] || pickHomepageValue(text, "예약시간");

  const phone = normalizePhone(pickHomepageValue(text, "전화번호") || pickPhone(text));
  const goal = pickHomepageValue(text, "운동목적");
  const message = pickHomepageValue(text, "문의사항");

  return {
    reservation_no,
    branch_name,
    customer_name,
    phone,
    reservation_date,
    reservation_time,
    reservation_product: goal ? `홈페이지 체험예약 - ${goal}` : "홈페이지 체험예약",
    status: "예약접수",
    memoExtra: [
      `출처: 홈페이지 예약`,
      `운동목적: ${goal || "-"}`,
      `문의사항: ${message || "-"}`,
    ].join("\n"),
  };
}

function pickReservationDateTime(text: string) {
  const match = text.match(
    /이용일시\s*\n?\s*(\d{4})\.(\d{1,2})\.(\d{1,2})\.?\([^)]+\)\s*(오전|오후)\s*(\d{1,2})[:시]\s*(\d{2})?/
  );

  if (!match) {
    return {
      reservation_date: null,
      reservation_time: "",
      reservation_raw: "",
    };
  }

  const reservation_date = `${match[1]}-${String(match[2]).padStart(
    2,
    "0"
  )}-${String(match[3]).padStart(2, "0")}`;

  const ampm = match[4];
  let hour = Number(match[5]);
  const minute = String(match[6] || "00").padStart(2, "0");

  if (ampm === "오후" && hour < 12) hour += 12;
  if (ampm === "오전" && hour === 12) hour = 0;

  const reservation_time = `${String(hour).padStart(2, "0")}:${minute}`;

  return {
    reservation_date,
    reservation_time,
    reservation_raw: `${match[1]}.${match[2]}.${match[3]} ${ampm} ${match[5]}:${minute}`,
  };
}

function pickProduct(text: string) {
  const patterns = [/예약상품\s*\n?\s*([^\n]+)/, /상품\s*\n?\s*([^\n]+)/];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match?.[1]) {
      return match[1]
        .replace(/이용일시.*/g, "")
        .replace(/결제상태.*/g, "")
        .trim();
    }
  }

  return "방문상담 예약";
}

function pickReservationNo(text: string) {
  const patterns = [
    /예약번호\s*\n?\s*(\d+)/,
    /예약번호[:\s]*(\d+)/,
  ];

  for (const pattern of patterns) {
    const match = text.match(pattern);

    if (match?.[1]) {
      return match[1].trim();
    }
  }

  return "";
}

function pickKakaoName(text: string) {
  return text.match(/예약자명\s*\n?\s*([^\n]+)/)?.[1]?.trim() || "미확인";
}

function pickKakaoReservationNo(text: string) {
  return text.match(/예약번호\s*\n?\s*(\d+)/)?.[1] || "";
}

function pickKakaoProduct(text: string) {
  return text.match(/상품명\s*\n?\s*([^\n]+)/)?.[1]?.trim() || "상담 예약";
}

function pickKakaoDateTime(text: string) {
  const match = text.match(
    /이용일정\s*\n?\s*(\d{4})\.(\d{2})\.(\d{2}).*?(\d{2}):(\d{2})/
  );

  if (!match) {
    return {
      reservation_date: null,
      reservation_time: "",
      reservation_raw: "",
    };
  }

  return {
    reservation_date: `${match[1]}-${match[2]}-${match[3]}`,
    reservation_time: `${match[4]}:${match[5]}`,
    reservation_raw: match[0],
  };
}

export async function GET(req: Request) {
  const cronSecret = req.headers.get("x-cron-secret");
  if (cronSecret && cronSecret === process.env.CRON_SECRET) {
    // cron 자동 호출 허용
  } else {
    const user = await getUserFromRequest(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (!isAdminOrOwner(user.role)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  try {
    const oauth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_CLIENT_ID,
      process.env.GOOGLE_CLIENT_SECRET,
      process.env.GOOGLE_REDIRECT_URI
    );

    oauth2Client.setCredentials({
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
    });

    const gmail = google.gmail({
      version: "v1",
      auth: oauth2Client,
    });

    const list = await gmail.users.messages.list({
      userId: "me",
      q: '("네이버 예약" OR "홈페이지예약") newer_than:7d',
      maxResults: 80,
    });

    const messages = list.data.messages || [];
    let insertedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const receipts = { sent: 0, failed: 0, skipped: 0 };

    for (const msg of messages) {
      const detail = await gmail.users.messages.get({
        userId: "me",
        id: msg.id || "",
        format: "full",
      });

      const headers = detail.data.payload?.headers || [];
      const subject = getHeader(headers, "Subject");
      const snippet = detail.data.snippet || "";
      const body = getBody(detail.data.payload);

      const fullTextRaw = `${subject}\n${snippet}\n${body}`;
      const fullText = cleanText(fullTextRaw);

      const isHomepage = subject.includes("[홈페이지예약]") || fullText.includes("새 홈페이지 체험 예약");
      const isKakao =  subject.includes("카카오톡 예약하기") || fullText.includes("카카오톡 예약하기") || fullText.includes("신규 예약이 확정되었습니다");

      let branch_name = "";
      let status = "";
      let customer_name = "";
      let phone = "";
      let reservation_date: any = null;
      let reservation_time = "";
      let reservation_raw = "";
      let reservation_product = "";
      let sourceType = "";
      let eventType = "";
      let titlePrefix = "";
      let memoExtra = "";
      let reservationNo = "";

      if (isKakao) {

        branch_name = "미확인"; // 하이웍스 계정별로 나중에 결정

        status = "예약확정";

        customer_name = pickKakaoName(fullText).slice(0, 50);

        phone = normalizePhone(pickPhone(fullText));

        const picked = pickKakaoDateTime(fullText);

        reservation_date = picked.reservation_date;
        reservation_time = picked.reservation_time;
        reservation_raw = picked.reservation_raw;

        reservationNo = pickKakaoReservationNo(fullText);

        reservation_product = pickKakaoProduct(fullText);

        sourceType = "KAKAO_RESERVATION";
        eventType = "KAKAO";
        titlePrefix = "카카오예약";
      }

      else if (isHomepage) {
        
        const hp = pickHomepageReservation(subject, fullText);
        branch_name = hp.branch_name;

        if (!["철산점", "목동점", "개봉점", "신정점"].includes(branch_name)) {
          branch_name = detectBranch(fullText);
        }

        status = hp.status;
        customer_name = hp.customer_name.slice(0, 50);
        phone = hp.phone;
        reservation_date = hp.reservation_date;
        reservation_time = hp.reservation_time;
        reservation_product = hp.reservation_product.slice(0, 100);
        reservationNo = hp.reservation_no || pickHomepageReservationNo(fullText);
        sourceType = "HOMEPAGE_RESERVATION";
        eventType = "HOMEPAGE";
        titlePrefix = "홈페이지예약";
        memoExtra = hp.memoExtra;
      } else {
        branch_name = detectBranch(fullText);
        status = detectStatus(fullText);
        customer_name = pickName(fullText).slice(0, 50);
        phone = normalizePhone(pickPhone(fullText));

        const picked = pickReservationDateTime(fullText);
        reservation_date = picked.reservation_date;
        reservation_time = picked.reservation_time;
        reservation_raw = picked.reservation_raw;

        reservation_product = pickProduct(fullText).slice(0, 100);
        reservationNo = pickReservationNo(fullText);
        sourceType = "NAVER_RESERVATION";
        eventType = "NAVER";
        titlePrefix = "네이버예약";
      }

      const requested_at = pickRequestedAt(fullText);

      // 취소 메일은 스킵 — 관장이 직접 취소 처리
      if (status === "취소" || status === "예약취소") {
        skippedCount++;
        continue;
      }

      if (!reservation_date || !reservation_time) {
        skippedCount++;
        continue;
      }

      const startDateTime = `${reservation_date} ${reservation_time}:00`;

      const memo = [
          `예약번호:${reservationNo || "-"}`,
          `메일제목: ${subject}`,
          `예약신청일시: ${requested_at || "-"}`,
         isHomepage ? memoExtra : `이용일시원문: ${reservation_raw || "-"}`,
         "",
         fullText,
      ]
        .join("\n")
        .slice(0, 1500);

      const homepage = sourceType === "HOMEPAGE_RESERVATION";
      const naver = sourceType === "NAVER_RESERVATION";
      const lockKey = homepage || naver
        ? createHash("sha256").update(JSON.stringify([sourceType, reservationNo || (naver ? msg.id : [phone, branch_name, reservation_date, reservation_time])])).digest("hex")
        : "";
      const connection = lockKey ? await pool.getConnection() : null;
      const db = connection ?? pool;
      let locked = false;
      let inserting = false;
      try {
        if (connection) {
          const [lockRows] = await connection.query<RowDataPacket[]>("SELECT GET_LOCK(?, 10) AS acquired", [lockKey]);
          locked = Number(lockRows[0]?.acquired) === 1;
          if (!locked) {
            skippedCount++;
            continue;
          }
        }

        const [sameReservationRows]: any = await db.query(
          `
          SELECT *
          FROM naver_reservations
          WHERE source_email_id = ?
          OR (
                ? <> ''
            AND ${naver
              ? "LOCATE(CONCAT(CHAR(10), '예약번호:', ?, CHAR(10)), CONCAT(CHAR(10), REPLACE(memo, CHAR(13), ''), CHAR(10))) > 0"
              : "memo LIKE ?"}
          )
          OR (
                ? = ''
            AND phone = ?
            AND branch_name = ?
            AND reservation_date = ?
            AND reservation_time = ?
          )
          ORDER BY reservation_id DESC
          LIMIT 1
          `,
          [
            msg.id,
            reservationNo,
            naver ? reservationNo : `%예약번호:${reservationNo}%`,
            reservationNo,
            phone,
            branch_name,
            reservation_date,
            reservation_time,
          ]
          );

        if (sameReservationRows.length > 0) {
          const reservationId = sameReservationRows[0].reservation_id;
          const existing = sameReservationRows[0];

          // 네이버 메일보다 ERP에 저장된 전체 이름과 전화번호를 우선한다.
          const safePhone = (!hasFullPhone(phone) || (naver && hasFullPhone(existing.phone))) && existing.phone
            ? existing.phone : phone;
          const safeName = (!hasUnmaskedName(customer_name) || (naver && hasUnmaskedName(existing.customer_name))) && existing.customer_name
            ? existing.customer_name : customer_name;

          // 운영 메모 보존: 기존 memo에서 ---MAIL--- 앞 운영 메모 추출 후 새 메일 텍스트 앞에 붙이기
          const MAIL_SEP = "---MAIL---";
          const existingMemo = String(existing.memo || "");
          const sepIdx = existingMemo.indexOf(MAIL_SEP);
          const existingOpsMemo = sepIdx >= 0 ? existingMemo.slice(0, sepIdx).trim() : "";
          const newMemo = existingOpsMemo
            ? `${existingOpsMemo}\n${MAIL_SEP}\n${memo}`
            : memo;
          const safeMemo = newMemo.slice(0, 2000);

          await db.query(
            `
            UPDATE naver_reservations
            SET
              branch_name = ?,
              customer_name = CASE WHEN customer_name <=> ? THEN ? ELSE customer_name END,
              phone = CASE WHEN phone <=> ? THEN ? ELSE phone END,
              reservation_date = ?,
              reservation_time = ?,
              reservation_product = ?,
              status = CASE WHEN ? THEN status ELSE ? END,
              source_email_id = ?,
              memo = ?
            WHERE reservation_id = ?
            `,
            [
              branch_name,
              existing.customer_name,
              safeName,
              existing.phone,
              safePhone,
              reservation_date,
              reservation_time,
              reservation_product,
              homepage,
              status,
              msg.id,
              safeMemo,
              reservationId,
            ]
          );

          const [savedRows] = await db.query<RowDataPacket[]>(
            "SELECT customer_name, phone FROM naver_reservations WHERE reservation_id = ?",
            [reservationId]
          );
          const saved = savedRows[0];
          const calendarSourceId = reservationNo || String(reservationId) || msg.id || "";

          const [calendarRows]: any = await db.query(
            `
            SELECT event_id, status, customer_name, phone
            FROM calendar_events
            WHERE source_type = ?
              AND source_id = ?
            LIMIT 1
            `,
            [sourceType, calendarSourceId]
          );

          const calendar = calendarRows[0];
          const savedPhone = saved?.phone ?? safePhone;
          const savedName = saved?.customer_name ?? safeName;
          const calendarPhone = hasFullPhone(savedPhone) ? savedPhone : calendar?.phone || savedPhone;
          const calendarName = hasUnmaskedName(savedName) ? savedName : calendar?.customer_name || savedName;

          if (calendar) {
            const existingStatus = calendar.status;
            const lockedStatuses = ["상담완료", "확인완료", "노쇼", "취소", "예약취소"];
            const incomingIsCancellation = ["취소", "예약취소"].includes(status);
            // 취소는 항상 반영, 취소/완료/노쇼 상태는 확정 메일로 덮어쓰지 않음
            const keepStatus = incomingIsCancellation
              ? status
              : (lockedStatuses.includes(existingStatus) ? existingStatus : status);

            await db.query(
              `
              UPDATE calendar_events
              SET
                branch_name = ?,
                event_type = ?,
                title = ?,
                customer_name = ?,
                phone = ?,
                start_datetime = ?,
                memo = ?,
                status = CASE WHEN ? THEN status ELSE ? END,
                source_id = ?
              WHERE event_id = ?
              `,
              [
                branch_name,
                eventType,
                `${titlePrefix} - ${calendarName} [${reservation_product}]`,
                calendarName,
                calendarPhone,
                startDateTime,
                memo,
                homepage,
                keepStatus,
                calendarSourceId,
                calendar.event_id,
              ]
            );
          } else {
            await db.query(
              `
              INSERT INTO calendar_events
              (
                branch_name,
                event_type,
                title,
                customer_name,
                phone,
                start_datetime,
                end_datetime,
                memo,
                status,
                source_type,
                source_id
              )
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              `,
              [
                branch_name,
                eventType,
                `${titlePrefix} - ${calendarName}`,
                calendarName,
                calendarPhone,
                startDateTime,
                null,
                memo,
                homepage ? existing.status : status,
                sourceType,
                calendarSourceId,
              ]
            );
          }

          updatedCount++;
          continue;
        }

        if (connection) {
          await connection.beginTransaction();
          inserting = true;
        }
        const [insertResult]: any = await db.query(
          `
          INSERT INTO naver_reservations
          (
            branch_name,
            customer_name,
            phone,
            reservation_date,
            reservation_time,
            reservation_product,
            status,
            source_email_id,
            memo
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            branch_name,
            customer_name,
            phone,
            reservation_date,
            reservation_time,
            reservation_product,
            status,
            msg.id,
            memo,
          ]
        );

        await db.query(
          `
          INSERT INTO calendar_events
          (
            branch_name,
            event_type,
            title,
            customer_name,
            phone,
            start_datetime,
            end_datetime,
            memo,
            status,
            source_type,
            source_id
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
          [
            branch_name,
            eventType,
            `${titlePrefix} - ${customer_name} [${reservation_product}]`,
            customer_name,
            phone,
            startDateTime,
            null,
            memo,
            status,
            sourceType,
            reservationNo || String(insertResult.insertId) || msg.id,
          ]
        );

        if (connection) {
          await connection.commit();
          inserting = false;
        }
        insertedCount++;
        // Gmail의 발신함에 있는 홈페이지 알림만 자동 문자 발송에 사용한다.
        if (homepage && connection && status === "예약접수") {
          const receiptPhone = pickHomepageValue(cleanText(body), "전화번호").replace(/[-\s]/g, "");
          const outcome = detail.data.labelIds?.includes("SENT") && subject.startsWith("[홈페이지예약]") && reservationNo
            ? await sendHomepageReceipt(connection, { branch: branch_name, name: customer_name, phone: receiptPhone, date: reservation_date, time: reservation_time })
            : "skipped";
          receipts[outcome]++;
        }
      } finally {
        if (connection) {
          if (locked) {
            try {
              if (inserting) await connection.rollback();
              await connection.query("SELECT RELEASE_LOCK(?)", [lockKey]);
              connection.release();
            } catch {
              connection.destroy();
            }
          } else {
            connection.release();
          }
        }
      }
    }

    return NextResponse.json({
      success: true,
      checked: messages.length,
      inserted: insertedCount,
      updated: updatedCount,
      skipped: skippedCount,
      receipt_sms: receipts,
    });
  } catch (error) {
    console.error(error);

    return NextResponse.json({
      success: false,
      message: "예약 메일 동기화 실패",
      error,
    });
  }
}
