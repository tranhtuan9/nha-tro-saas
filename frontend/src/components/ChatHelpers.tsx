"use client";

import Link from "next/link";
import { useEffect } from "react";
import { API_BASE_URL } from "@/lib/api";
import { formatBillingMonth, formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { SupportImageGallery } from "@/components/SupportImagePicker";
import type {
  ChatContractCardData,
  ChatInvoiceCardData,
  ChatMessageItem,
} from "@/lib/types";

const INVOICE_STATUS_VI: Record<string, string> = {
  UNPAID: "Chưa thanh toán",
  OVERDUE: "Quá hạn",
  PAID: "Đã thanh toán",
  CANCELLED: "Đã hủy",
};

const CONTRACT_STATUS_VI: Record<string, string> = {
  ACTIVE: "Đang hiệu lực",
  ENDED: "Đã kết thúc",
  TERMINATED: "Đã chấm dứt",
};

export function useChatStream(
  enabled: boolean,
  onEvent: (event: { type: string; threadId?: string; senderId?: string }) => void
) {
  useEffect(() => {
    if (!enabled) return;
    const base = API_BASE_URL.replace(/\/$/, "");
    const es = new EventSource(`${base}/chat/stream`, { withCredentials: true });
    es.onmessage = (ev) => {
      try {
        const parsed = JSON.parse(ev.data) as { type: string; threadId?: string; senderId?: string };
        onEvent(parsed);
      } catch {
        // Bỏ qua payload không hợp lệ
      }
    };
    return () => {
      es.close();
    };
  }, [enabled, onEvent]);
}

export function ChatMessageBubble({
  msg,
  isMine,
  viewerRole,
}: {
  msg: ChatMessageItem;
  isMine: boolean;
  viewerRole: "LANDLORD" | "RENTER";
}) {
  const invoiceCard =
    msg.cardType === "INVOICE" ? (msg.cardData as ChatInvoiceCardData | null) : null;
  const contractCard =
    msg.cardType === "CONTRACT" ? (msg.cardData as ChatContractCardData | null) : null;

  return (
    <div className={`flex flex-col ${isMine ? "items-end" : "items-start"}`}>
      <div
        className={`max-w-[78%] space-y-2 rounded-2xl px-3.5 py-2 text-sm ${
          isMine
            ? "bg-primary text-white"
            : "border border-border bg-surface-muted text-ink"
        }`}
      >
        {msg.content && <p className="whitespace-pre-wrap">{msg.content}</p>}

        {msg.attachmentUrls && msg.attachmentUrls.length > 0 && (
          <SupportImageGallery urls={msg.attachmentUrls} />
        )}

        {invoiceCard && (
          <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-800 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="font-bold text-blue-700">
                Hóa đơn {formatBillingMonth(invoiceCard.billingMonth)} · Phòng {invoiceCard.roomCode}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                {INVOICE_STATUS_VI[invoiceCard.status] ?? invoiceCard.status}
              </span>
            </div>
            <p className="mt-1 text-sm font-bold text-slate-900">
              {formatCurrency(invoiceCard.totalAmount)}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Hạn thanh toán: {formatDate(invoiceCard.dueDate)}
            </p>
            <Link
              href={viewerRole === "RENTER" ? "/renter/invoices" : "/landlord/invoices"}
              className="mt-2 inline-block font-semibold text-blue-600 hover:underline"
            >
              {viewerRole === "RENTER" && invoiceCard.status !== "PAID"
                ? "Xem & Thanh toán (payOS) →"
                : "Xem chi tiết hóa đơn →"}
            </Link>
          </div>
        )}

        {contractCard && (
          <div className="rounded-xl border border-slate-200 bg-white p-3 text-xs text-slate-800 shadow-sm">
            <div className="flex items-center justify-between gap-3">
              <span className="font-bold text-emerald-700">
                Hợp đồng · Phòng {contractCard.roomCode}
              </span>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                {CONTRACT_STATUS_VI[contractCard.status] ?? contractCard.status}
              </span>
            </div>
            <p className="mt-1 text-[11px] text-slate-600">{contractCard.propertyName}</p>
            <p className="mt-1 font-semibold text-slate-900">
              Giá thuê: {formatCurrency(contractCard.monthlyRent)}/tháng
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Thời hạn: {formatDate(contractCard.startDate)} – {formatDate(contractCard.endDate)}
            </p>
            <Link
              href={viewerRole === "RENTER" ? "/renter/overview" : "/landlord/renters"}
              className="mt-2 inline-block font-semibold text-emerald-700 hover:underline"
            >
              Xem thông tin hợp đồng →
            </Link>
          </div>
        )}
      </div>
      <span className="mt-1 text-[11px] text-muted">{formatDateTime(msg.createdAt)}</span>
    </div>
  );
}
