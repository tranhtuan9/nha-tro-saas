"use client";

import { useState } from "react";
import useSWR from "swr";
import { api, getApiErrorMessage, notifyApp } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Field, TextInput, Textarea } from "@/components/ui/form";
import { SupportImageGallery } from "@/components/SupportImagePicker";
import type {
  ApiEnvelope,
  CheckoutRequestItem,
  ContractOccupantItem,
  HandoverChecklistItem,
} from "@/lib/types";

export function RenterCheckoutSection({ contractId }: { contractId: string }) {
  const [openModal, setOpenModal] = useState(false);
  const [requestedDate, setRequestedDate] = useState("");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkoutSwr = useSWR<CheckoutRequestItem[]>(
    `/contracts/${contractId}/checkout-requests`,
    async (url: string) => (await api.get<ApiEnvelope<CheckoutRequestItem[]>>(url)).data.data
  );

  const handoverSwr = useSWR<HandoverChecklistItem[]>(
    `/contracts/${contractId}/handover`,
    async (url: string) => (await api.get<ApiEnvelope<HandoverChecklistItem[]>>(url)).data.data
  );

  const occupantsSwr = useSWR<ContractOccupantItem[]>(
    `/contracts/${contractId}/occupants`,
    async (url: string) => (await api.get<ApiEnvelope<ContractOccupantItem[]>>(url)).data.data
  );

  const hasPending = (checkoutSwr.data ?? []).some((r) => r.status === "PENDING");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!requestedDate || !reason.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.post(`/contracts/${contractId}/checkout-request`, {
        requestedDate,
        reason: reason.trim(),
      });
      setOpenModal(false);
      setRequestedDate("");
      setReason("");
      await checkoutSwr.mutate();
      notifyApp({ tone: "success", message: "Đã gửi yêu cầu trả phòng tới chủ trọ" });
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="rounded-xl border border-border bg-surface p-4 shadow-card space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-ink">Trả phòng & Bàn giao</h3>
          <p className="text-xs text-muted">
            Gửi yêu cầu trả phòng trước khi kết thúc hợp đồng và xem biên bản bàn giao có ảnh.
          </p>
        </div>
        <Button onClick={() => setOpenModal(true)} disabled={hasPending}>
          {hasPending ? "Đang chờ duyệt trả phòng" : "Yêu cầu trả phòng"}
        </Button>
      </div>

      {(checkoutSwr.data ?? []).map((req) => (
        <div key={req.id} className="rounded-lg border border-border bg-surface-muted/40 p-3 text-xs space-y-1">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-ink">
              Ngày dự kiến trả: {formatDate(req.requestedDate)}
            </span>
            <Badge
              tone={
                req.status === "APPROVED"
                  ? "success"
                  : req.status === "REJECTED"
                    ? "danger"
                    : "warning"
              }
            >
              {req.status === "APPROVED"
                ? "Đã duyệt"
                : req.status === "REJECTED"
                  ? "Từ chối"
                  : "Chờ duyệt"}
            </Badge>
          </div>
          <p className="text-muted">Lý do: {req.reason}</p>
          {req.landlordNote && <p className="text-ink">Phản hồi chủ trọ: {req.landlordNote}</p>}
        </div>
      ))}

      {(handoverSwr.data ?? []).map((h) => (
        <div key={h.id} className="rounded-lg border border-border p-3 text-xs space-y-1">
          <p className="font-semibold text-ink">
            Biên bản bàn giao ({h.phase === "CHECK_IN" ? "Nhận phòng" : "Trả phòng"}) ·{" "}
            {formatDate(h.createdAt)}
          </p>
          <p className="text-muted">
            Hạng mục: {h.items.map((i) => `${i.name} (${i.condition})`).join(", ")}
          </p>
          {h.note && <p className="text-ink">Ghi chú: {h.note}</p>}
          <SupportImageGallery urls={h.attachmentUrls} />
        </div>
      ))}

      {(occupantsSwr.data ?? []).length > 0 && (
        <div className="rounded-lg border border-border p-3 text-xs space-y-1.5">
          <p className="font-semibold text-ink">
            Người ở cùng / Tạm trú ({occupantsSwr.data?.length ?? 0})
          </p>
          <ul className="space-y-1.5 text-muted">
            {occupantsSwr.data?.map((occ) => {
              const isRegistered = occ.tempResidenceStatus === "REGISTERED";
              return (
                <li key={occ.id} className="flex flex-wrap items-center gap-2">
                  <span>
                    • <span className="font-medium text-ink">{occ.fullName}</span>
                    {occ.relationship ? ` (${occ.relationship})` : ""} · SĐT: {occ.phone ?? "—"} · CCCD:{" "}
                    {occ.nationalId ?? "—"}
                  </span>
                  <Badge tone={isRegistered ? "success" : "warning"}>
                    {isRegistered
                      ? `Đã ĐK tạm trú${occ.tempResidenceRegisteredAt ? ` (${formatDate(occ.tempResidenceRegisteredAt)})` : ""}`
                      : "Chưa ĐK tạm trú"}
                  </Badge>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <Modal
        open={openModal}
        onClose={() => setOpenModal(false)}
        title="Gửi yêu cầu trả phòng"
        size="sm"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setOpenModal(false)}>
              Hủy
            </Button>
            <Button
              loading={submitting}
              disabled={!requestedDate || !reason.trim()}
              onClick={(e) => void handleSubmit(e as unknown as React.FormEvent)}
            >
              Gửi yêu cầu
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          {error && <Alert tone="error">{error}</Alert>}
          <Field label="Ngày dự kiến trả phòng" htmlFor="checkout-date" required>
            <TextInput
              id="checkout-date"
              type="date"
              value={requestedDate}
              onChange={(e) => setRequestedDate(e.target.value)}
            />
          </Field>
          <Field label="Lý do trả phòng" htmlFor="checkout-reason" required>
            <Textarea
              id="checkout-reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Chuyển công tác / Hết hạn hợp đồng..."
            />
          </Field>
        </div>
      </Modal>
    </div>
  );
}
