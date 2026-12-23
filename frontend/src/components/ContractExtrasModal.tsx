"use client";

import { useState } from "react";
import useSWR from "swr";
import { api, getApiErrorMessage, notifyApp } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Modal } from "@/components/ui/Modal";
import { Field, Select, TextInput, Textarea } from "@/components/ui/form";
import { SupportImageGallery, SupportImagePicker } from "@/components/SupportImagePicker";
import type {
  ApiEnvelope,
  CheckoutRequestItem,
  ContractOccupantItem,
  HandoverChecklistItem,
} from "@/lib/types";

interface ContractExtrasModalProps {
  contractId: string | null;
  roomCode?: string;
  onClose: () => void;
}

export function ContractExtrasModal({ contractId, roomCode, onClose }: ContractExtrasModalProps) {
  const [tab, setTab] = useState<"occupants" | "checkout" | "handover">("occupants");
  const [error, setError] = useState<string | null>(null);

  // Người ở cùng
  const [occName, setOccName] = useState("");
  const [occPhone, setOccPhone] = useState("");
  const [occNationalId, setOccNationalId] = useState("");
  const [occRel, setOccRel] = useState("");
  const [savingOcc, setSavingOcc] = useState(false);

  // Duyệt trả phòng
  const [respondNote, setRespondNote] = useState("");
  const [respondingId, setRespondingId] = useState<string | null>(null);

  // Checklist bàn giao
  const [phase, setPhase] = useState<"CHECK_IN" | "CHECK_OUT">("CHECK_IN");
  const [itemText, setItemText] = useState("Đồng hồ điện, Đồng hồ nước, Chìa khóa phòng, Máy lạnh");
  const [handoverNote, setHandoverNote] = useState("");
  const [handoverImages, setHandoverImages] = useState<string[]>([]);
  const [savingHandover, setSavingHandover] = useState(false);

  const occupantsSwr = useSWR<ContractOccupantItem[]>(
    contractId ? `/contracts/${contractId}/occupants` : null,
    async (url: string) => (await api.get<ApiEnvelope<ContractOccupantItem[]>>(url)).data.data
  );
  const checkoutSwr = useSWR<CheckoutRequestItem[]>(
    contractId ? `/contracts/${contractId}/checkout-requests` : null,
    async (url: string) => (await api.get<ApiEnvelope<CheckoutRequestItem[]>>(url)).data.data
  );
  const handoverSwr = useSWR<HandoverChecklistItem[]>(
    contractId ? `/contracts/${contractId}/handover` : null,
    async (url: string) => (await api.get<ApiEnvelope<HandoverChecklistItem[]>>(url)).data.data
  );

  async function handleAddOccupant(e: React.FormEvent) {
    e.preventDefault();
    if (!contractId || occName.trim().length < 2) return;
    setSavingOcc(true);
    setError(null);
    try {
      await api.post(`/contracts/${contractId}/occupants`, {
        fullName: occName.trim(),
        phone: occPhone.trim(),
        nationalId: occNationalId.trim(),
        relationship: occRel.trim(),
      });
      setOccName("");
      setOccPhone("");
      setOccNationalId("");
      setOccRel("");
      await occupantsSwr.mutate();
      notifyApp({ tone: "success", message: "Đã thêm người ở cùng" });
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSavingOcc(false);
    }
  }

  async function handleToggleTempResidence(occ: ContractOccupantItem) {
    const isRegistered = occ.tempResidenceStatus === "REGISTERED";
    if (
      isRegistered &&
      typeof window !== "undefined" &&
      !window.confirm(`Xác nhận hủy trạng thái đã đăng ký tạm trú của ${occ.fullName}?`)
    ) {
      return;
    }
    const nextStatus = isRegistered ? "NOT_REGISTERED" : "REGISTERED";
    try {
      await api.patch(`/contracts/occupants/${occ.id}`, {
        tempResidenceStatus: nextStatus,
      });
      await occupantsSwr.mutate();
      notifyApp({
        tone: "success",
        message:
          nextStatus === "REGISTERED"
            ? "Đã đánh dấu đã đăng ký tạm trú"
            : "Đã chuyển về chưa đăng ký tạm trú",
      });
    } catch (err) {
      setError(getApiErrorMessage(err));
    }
  }

  async function handleRemoveOccupant(occupantId: string) {
    try {
      await api.delete(`/contracts/occupants/${occupantId}`);
      await occupantsSwr.mutate();
    } catch (err) {
      setError(getApiErrorMessage(err));
    }
  }

  async function handleRespondCheckout(requestId: string, status: "APPROVED" | "REJECTED") {
    setRespondingId(requestId);
    setError(null);
    try {
      await api.patch(`/contracts/checkout-requests/${requestId}/respond`, {
        status,
        landlordNote: respondNote.trim() || undefined,
      });
      setRespondNote("");
      await checkoutSwr.mutate();
      notifyApp({ tone: "success", message: status === "APPROVED" ? "Đã duyệt trả phòng" : "Đã từ chối yêu cầu" });
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setRespondingId(null);
    }
  }

  async function handleSaveHandover(e: React.FormEvent) {
    e.preventDefault();
    if (!contractId) return;
    setSavingHandover(true);
    setError(null);
    try {
      const items = itemText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ name, condition: "Bình thường" }));
      await api.post(`/contracts/${contractId}/handover`, {
        phase,
        items,
        attachments: handoverImages,
        note: handoverNote.trim() || undefined,
      });
      await handoverSwr.mutate();
      notifyApp({ tone: "success", message: "Đã lưu biên bản bàn giao" });
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSavingHandover(false);
    }
  }

  return (
    <Modal
      open={contractId !== null}
      onClose={onClose}
      title={`Hồ sơ bổ sung hợp đồng${roomCode ? ` · Phòng ${roomCode}` : ""}`}
      size="lg"
      footer={
        <Button variant="secondary" onClick={onClose}>
          Đóng
        </Button>
      }
    >
      <div className="space-y-4">
        {error && <Alert tone="error">{error}</Alert>}

        <div className="flex gap-2 border-b border-border pb-2">
          <Button
            variant={tab === "occupants" ? "primary" : "secondary"}
            onClick={() => setTab("occupants")}
          >
            Người ở cùng ({occupantsSwr.data?.length ?? 0})
          </Button>
          <Button
            variant={tab === "checkout" ? "primary" : "secondary"}
            onClick={() => setTab("checkout")}
          >
            Yêu cầu trả phòng ({checkoutSwr.data?.length ?? 0})
          </Button>
          <Button
            variant={tab === "handover" ? "primary" : "secondary"}
            onClick={() => setTab("handover")}
          >
            Checklist bàn giao
          </Button>
        </div>

        {tab === "occupants" && (
          <div className="space-y-4">
            <form onSubmit={(e) => void handleAddOccupant(e)} className="grid gap-3 sm:grid-cols-2">
              <Field label="Họ tên" htmlFor="occ-name" required>
                <TextInput
                  id="occ-name"
                  value={occName}
                  onChange={(e) => setOccName(e.target.value)}
                  placeholder="Nguyễn Văn B"
                />
              </Field>
              <Field label="Quan hệ" htmlFor="occ-rel">
                <TextInput
                  id="occ-rel"
                  value={occRel}
                  onChange={(e) => setOccRel(e.target.value)}
                  placeholder="Bạn cùng phòng / Người thân"
                />
              </Field>
              <Field label="Số điện thoại" htmlFor="occ-phone">
                <TextInput
                  id="occ-phone"
                  value={occPhone}
                  onChange={(e) => setOccPhone(e.target.value)}
                  placeholder="0912..."
                />
              </Field>
              <Field label="CCCD" htmlFor="occ-cccd">
                <TextInput
                  id="occ-cccd"
                  value={occNationalId}
                  onChange={(e) => setOccNationalId(e.target.value)}
                  placeholder="079..."
                />
              </Field>
              <div className="sm:col-span-2">
                <Button type="submit" loading={savingOcc} disabled={occName.trim().length < 2}>
                  + Thêm người ở cùng
                </Button>
              </div>
            </form>

            <div className="divide-y divide-border rounded-lg border border-border">
              {(occupantsSwr.data ?? []).length === 0 ? (
                <p className="p-3 text-xs text-muted">Chưa có người ở cùng nào được ghi nhận.</p>
              ) : (
                occupantsSwr.data?.map((occ) => {
                  const isRegistered = occ.tempResidenceStatus === "REGISTERED";
                  return (
                    <div key={occ.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold text-ink">
                            {occ.fullName} {occ.relationship ? `(${occ.relationship})` : ""}
                          </p>
                          <Badge tone={isRegistered ? "success" : "warning"}>
                            {isRegistered ? "Đã đăng ký tạm trú" : "Chưa đăng ký tạm trú"}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted">
                          SĐT: {occ.phone ?? "—"} · CCCD: {occ.nationalId ?? "—"}
                          {isRegistered && occ.tempResidenceRegisteredAt
                            ? ` · Ngày ĐK: ${formatDate(occ.tempResidenceRegisteredAt)}`
                            : ""}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Button
                          variant="secondary"
                          onClick={() => void handleToggleTempResidence(occ)}
                        >
                          {isRegistered ? "Hủy ĐK tạm trú" : "Đánh dấu đã ĐK"}
                        </Button>
                        <Button variant="secondary" onClick={() => void handleRemoveOccupant(occ.id)}>
                          Xóa
                        </Button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {tab === "checkout" && (
          <div className="space-y-3">
            {(checkoutSwr.data ?? []).length === 0 ? (
              <p className="text-sm text-muted">Người thuê chưa gửi yêu cầu trả phòng nào.</p>
            ) : (
              checkoutSwr.data?.map((req) => (
                <div key={req.id} className="rounded-lg border border-border p-3 space-y-2 text-sm">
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
                  <p className="text-xs text-muted">Lý do: {req.reason}</p>
                  {req.status === "PENDING" && (
                    <div className="space-y-2 pt-2 border-t border-border">
                      <TextInput
                        value={respondNote}
                        onChange={(e) => setRespondNote(e.target.value)}
                        placeholder="Ghi chú phản hồi (tùy chọn)..."
                      />
                      <div className="flex gap-2">
                        <Button
                          loading={respondingId === req.id}
                          onClick={() => void handleRespondCheckout(req.id, "APPROVED")}
                        >
                          Duyệt trả phòng
                        </Button>
                        <Button
                          variant="secondary"
                          loading={respondingId === req.id}
                          onClick={() => void handleRespondCheckout(req.id, "REJECTED")}
                        >
                          Từ chối
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {tab === "handover" && (
          <div className="space-y-4">
            <form onSubmit={(e) => void handleSaveHandover(e)} className="space-y-3">
              <Field label="Giai đoạn bàn giao" htmlFor="handover-phase">
                <Select
                  id="handover-phase"
                  value={phase}
                  onChange={(e) => setPhase(e.target.value as "CHECK_IN" | "CHECK_OUT")}
                >
                  <option value="CHECK_IN">Nhận phòng (Check-in)</option>
                  <option value="CHECK_OUT">Trả phòng (Check-out)</option>
                </Select>
              </Field>
              <Field label="Hạng mục kiểm tra (cách nhau bằng dấu phẩy)" htmlFor="handover-items">
                <TextInput
                  id="handover-items"
                  value={itemText}
                  onChange={(e) => setItemText(e.target.value)}
                />
              </Field>
              <Field label="Ghi chú hiện trạng" htmlFor="handover-note">
                <Textarea
                  id="handover-note"
                  rows={2}
                  value={handoverNote}
                  onChange={(e) => setHandoverNote(e.target.value)}
                  placeholder="Tường sạch, thiết bị hoạt động tốt..."
                />
              </Field>
              <SupportImagePicker
                images={handoverImages}
                onChange={setHandoverImages}
                maxImages={5}
                label="Ảnh hiện trạng bàn giao (tối đa 5 ảnh)"
              />
              <Button type="submit" loading={savingHandover}>
                Lưu biên bản bàn giao
              </Button>
            </form>

            {(handoverSwr.data ?? []).length > 0 && (
              <div className="space-y-2 border-t border-border pt-3">
                <p className="text-xs font-semibold text-ink">Biên bản đã lưu:</p>
                {handoverSwr.data?.map((h) => (
                  <div key={h.id} className="rounded-lg border border-border p-3 text-xs space-y-1">
                    <p className="font-semibold text-ink">
                      {h.phase === "CHECK_IN" ? "Nhận phòng" : "Trả phòng"} · {formatDate(h.createdAt)}
                    </p>
                    <p className="text-muted">
                      Hạng mục: {h.items.map((i) => `${i.name} (${i.condition})`).join(", ")}
                    </p>
                    {h.note && <p className="text-ink">Ghi chú: {h.note}</p>}
                    <SupportImageGallery urls={h.attachmentUrls} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
