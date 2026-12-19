"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import useSWR from "swr";
import {
  createInvoice,
  getActiveServices,
  getInvoice,
  getInvoiceApiErrorMessage,
  getInvoices,
  getMeterSheet,
  notifyApp,
  previewInvoice,
} from "@/lib/api";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { MonthPicker } from "@/components/ui/MonthPicker";
import { PageHeader } from "@/components/ui/PageHeader";
import { Select } from "@/components/ui/form";
import {
  currentBillingMonth,
  formatBillingMonth,
  formatCurrency,
  formatInvoiceRoomStatusTag,
} from "@/lib/format";
import { usePagedList } from "@/lib/use-paged-list";
import type {
  Contract,
  CreateInvoiceInput,
  InvoicePreview,
  Property,
  Renter,
  Room,
  ServiceItem,
} from "@/lib/types";

export default function CreateInvoicePage() {
  const router = useRouter();
  const [selectedPropertyId, setSelectedPropertyId] = useState("");
  const [selectedContractId, setSelectedContractId] = useState("");
  const [billingMonth, setBillingMonth] = useState(currentBillingMonth());
  const [prorateRent, setProrateRent] = useState(false);
  const [excludedServiceIds, setExcludedServiceIds] = useState<Record<string, boolean>>({});
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [previewState, setPreviewState] = useState<{
    key: string;
    data: InvoicePreview | null;
    error: string | null;
  } | null>(null);
  const [isInherited, setIsInherited] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [loadingPreviewKey, setLoadingPreviewKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const properties = usePagedList<Property>("/properties", { pageSize: 100 });
  const activeProperties = useMemo(
    () =>
      properties.rows
        .filter((property) => property.isActive)
        .sort((a, b) => a.name.localeCompare(b.name, "vi", { numeric: true })),
    [properties.rows],
  );

  // Không tự động chọn nhà trọ: để người dùng tự chọn
  const propertyId = selectedPropertyId;

  const activeContracts = usePagedList<Contract>("/contracts", {
    pageSize: 100,
    status: "ACTIVE",
    propertyId: propertyId || undefined,
  });

  const rooms = usePagedList<Room>("/rooms", { pageSize: 100 });
  const renters = usePagedList<Renter>("/renters", { pageSize: 100 });

  const { data: servicesEnvelope } = useSWR(
    propertyId ? ["/services", propertyId] : null,
    () => getActiveServices(propertyId).then((data) => ({ data })),
    { revalidateOnFocus: false },
  );
  const services = useMemo<ServiceItem[]>(() => servicesEnvelope?.data ?? [], [servicesEnvelope]);

  const { data: meterSheet, isLoading: meterLoading } = useSWR(
    propertyId && billingMonth ? ["/meter-readings/sheet", propertyId, billingMonth] : null,
    () => getMeterSheet(propertyId, billingMonth),
    { revalidateOnFocus: false },
  );

  const roomById = useMemo(() => new Map(rooms.rows.map((room) => [room.id, room])), [rooms.rows]);
  const renterById = useMemo(
    () => new Map(renters.rows.map((renter) => [renter.id, renter])),
    [renters.rows],
  );
  const contractById = useMemo(
    () => new Map(activeContracts.rows.map((contract) => [contract.id, contract])),
    [activeContracts.rows],
  );

  // Sắp xếp hợp đồng theo mã phòng tự nhiên tăng dần (P101 -> P102 -> P103...)
  const sortedActiveContracts = useMemo(() => {
    return [...activeContracts.rows].sort((a, b) => {
      const roomA = roomById.get(a.roomId)?.roomCode ?? "";
      const roomB = roomById.get(b.roomId)?.roomCode ?? "";
      return roomA.localeCompare(roomB, "vi", { numeric: true });
    });
  }, [activeContracts.rows, roomById]);

  // Không tự động chọn hợp đồng: chỉ lấy khi người dùng đã chọn
  const contractId = (selectedContractId && activeContracts.rows.some((c) => c.id === selectedContractId))
    ? selectedContractId
    : "";

  const selectedContract = contractId ? contractById.get(contractId) : undefined;

  const meterRowByRoomId = useMemo(
    () => new Map((meterSheet?.data ?? []).map((row) => [row.roomId, row])),
    [meterSheet],
  );

  const meterRow = useMemo(() => {
    if (!selectedContract) return null;
    return meterRowByRoomId.get(selectedContract.roomId) ?? null;
  }, [selectedContract, meterRowByRoomId]);

  const alreadyInvoiced = Boolean(selectedContract) && !meterLoading && Boolean(meterRow?.locked);
  const noMeterReading = Boolean(selectedContract) && !meterLoading && meterRow !== null && !meterRow.current;

  const isServiceSelected = (id: string) => !excludedServiceIds[id];
  const toggleService = (id: string) => {
    setExcludedServiceIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const serviceInputs = useMemo<CreateInvoiceInput["services"]>(() => {
    return services
      .filter((s) => !excludedServiceIds[s.id])
      .map((s) => ({
        serviceId: s.id,
        quantity: quantities[s.id] ?? 1,
      }));
  }, [services, excludedServiceIds, quantities]);

  // Tự động kế thừa dịch vụ từ hóa đơn kỳ gần nhất của hợp đồng này (nếu có)
  useEffect(() => {
    if (!contractId || services.length === 0) return;
    let cancelled = false;

    async function inheritFromLastInvoice() {
      try {
        const paged = await getInvoices({ contractId, pageSize: 1 });
        if (cancelled) return;

        if (!paged.data || paged.data.length === 0) {
          setIsInherited(false);
          return;
        }

        const latestInvoice = await getInvoice(paged.data[0].id);
        if (cancelled) return;

        if (!latestInvoice.lineItems || latestInvoice.lineItems.length === 0) {
          setIsInherited(false);
          return;
        }

        const newQuantities: Record<string, number> = {};
        const newExcluded: Record<string, boolean> = {};

        for (const s of services) {
          const matched = latestInvoice.lineItems.find((item) => item.serviceId === s.id);
          if (matched) {
            newQuantities[s.id] = Number(matched.quantity) || 1;
            newExcluded[s.id] = false;
          } else {
            newExcluded[s.id] = true;
          }
        }

        setQuantities(newQuantities);
        setExcludedServiceIds(newExcluded);
        setIsInherited(true);
      } catch {
        setIsInherited(false);
      }
    }

    inheritFromLastInvoice();
    return () => {
      cancelled = true;
    };
  }, [contractId, services]);

  const canPreview = Boolean(contractId && billingMonth && !meterLoading && !alreadyInvoiced && !noMeterReading);
  const previewRequestKey = useMemo(
    () =>
      canPreview
        ? JSON.stringify({ contractId, billingMonth, services: serviceInputs, prorateRent })
        : null,
    [canPreview, contractId, billingMonth, serviceInputs, prorateRent]
  );
  const preview = previewRequestKey && previewState?.key === previewRequestKey ? previewState.data : null;
  const previewing = Boolean(previewRequestKey && loadingPreviewKey === previewRequestKey);
  const previewError =
    previewRequestKey && previewState?.key === previewRequestKey ? previewState.error : null;
  const error = submitError ?? previewError;

  // Tự động gọi preview khi các thông tin thay đổi và phòng sẵn sàng lập hóa đơn
  useEffect(() => {
    if (!previewRequestKey) {
      return;
    }
    const requestKey = previewRequestKey;
    let cancelled = false;
    async function loadPreview() {
      setLoadingPreviewKey(requestKey);
      try {
        const data = await previewInvoice({
          contractId,
          billingMonth,
          services: serviceInputs,
          prorateRent,
        });
        if (!cancelled) {
          setPreviewState({ key: requestKey, data, error: null });
        }
      } catch (err) {
        if (!cancelled) {
          setPreviewState({
            key: requestKey,
            data: null,
            error: getInvoiceApiErrorMessage(err),
          });
        }
      } finally {
        if (!cancelled) {
          setLoadingPreviewKey((current) => (current === requestKey ? null : current));
        }
      }
    }
    const timer = setTimeout(loadPreview, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [previewRequestKey, contractId, billingMonth, serviceInputs, prorateRent]);

  // Preview chỉ hiển thị khi hợp đồng sẵn sàng lập hóa đơn kỳ này
  const activePreview =
    contractId && billingMonth && !alreadyInvoiced && !noMeterReading ? preview : null;

  async function handleConfirmCreate() {
    if (!contractId || !billingMonth) {
      setSubmitError("Vui lòng chọn đầy đủ nhà trọ, phòng và kỳ hóa đơn");
      return;
    }
    if (alreadyInvoiced) {
      setSubmitError(`Phòng này đã lập hóa đơn cho kỳ ${formatBillingMonth(billingMonth)} rồi.`);
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await createInvoice({
        contractId,
        billingMonth,
        services: serviceInputs,
        prorateRent,
      });
      notifyApp({ tone: "success", message: "Đã lập hóa đơn thành công" });
      router.push("/landlord/invoices");
    } catch (err) {
      setSubmitError(getInvoiceApiErrorMessage(err));
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        breadcrumb="Trang chủ / Hóa đơn / Lập hóa đơn"
        title="Lập hóa đơn"
        description="Lập hóa đơn thu tiền phòng, điện nước và các phí dịch vụ hàng tháng."
      />

      {error && <Alert tone="error">{error}</Alert>}

      {/* Bố cục 2 cột Split-Screen chuẩn theo thiết kế (Ảnh 1) */}
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12 items-start">
        {/* CỘT TRÁI (8 Cột): CÁC BƯỚC THIẾT LẬP */}
        <div className="lg:col-span-8 space-y-8 bg-white p-6 rounded-xl border border-slate-200 shadow-sm">
          {/* 1. Chọn phòng và kỳ */}
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">1. Chọn phòng và kỳ</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Nhà trọ</label>
                <Select
                  value={propertyId}
                  onChange={(e) => {
                    setSelectedPropertyId(e.target.value);
                    setSelectedContractId("");
                  }}
                >
                  <option value="">-- Chọn nhà trọ --</option>
                  {activeProperties.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Phòng</label>
                <Select
                  value={contractId}
                  onChange={(e) => setSelectedContractId(e.target.value)}
                  disabled={!propertyId || sortedActiveContracts.length === 0}
                >
                  <option value="">-- Chọn phòng --</option>
                  {sortedActiveContracts.map((c) => {
                    const room = roomById.get(c.roomId);
                    const renter = renterById.get(c.renterId);
                    const mRow = meterRowByRoomId.get(c.roomId);
                    return (
                      <option key={c.id} value={c.id} disabled={Boolean(mRow?.locked)}>
                        Phòng {room?.roomCode ?? "—"} ({renter?.fullName ?? "Khách"})
                        {formatInvoiceRoomStatusTag(mRow)}
                      </option>
                    );
                  })}
                </Select>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">Kỳ hóa đơn</label>
                <MonthPicker
                  value={billingMonth}
                  onChange={(val) => setBillingMonth(val)}
                  prefix="Kỳ "
                />
              </div>
            </div>

            {alreadyInvoiced && (
              <Alert tone="warning">
                Phòng này đã lập hóa đơn cho kỳ {formatBillingMonth(billingMonth)} rồi. Vui lòng chọn
                phòng khác hoặc chuyển kỳ khác.
              </Alert>
            )}
            {noMeterReading && (
              <Alert tone="warning">
                Phòng này chưa chốt chỉ số điện nước cho kỳ {formatBillingMonth(billingMonth)}. Vui
                lòng ghi chỉ số ở mục &ldquo;Điện nước &amp; dịch vụ&rdquo; trước khi lập hóa đơn.
              </Alert>
            )}
          </section>

          {/* 2. Chỉ số điện nước đã ghi nhận */}
          <section className="space-y-3">
            <h2 className="text-sm font-bold text-slate-900">2. Chỉ số điện nước đã ghi nhận</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="text-xs text-slate-500 font-medium">Chỉ số điện:</p>
                <p className="mt-1 text-sm font-bold text-slate-900">
                  {!contractId ? (
                    <span className="text-slate-400 font-normal">Vui lòng chọn phòng để xem chỉ số</span>
                  ) : meterLoading ? (
                    "Đang kiểm tra..."
                  ) : meterRow?.current ? (
                    `Điện: ${meterRow.previous?.electricityIndex ?? 0} → ${meterRow.current.electricityIndex} (${meterRow.current.electricityUsage} kWh)`
                  ) : (
                    <span className="text-amber-600 font-normal">Chưa chốt số kỳ này</span>
                  )}
                </p>
              </div>

              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                <p className="text-xs text-slate-500 font-medium">Chỉ số nước:</p>
                <p className="mt-1 text-sm font-bold text-slate-900">
                  {!contractId ? (
                    <span className="text-slate-400 font-normal">Vui lòng chọn phòng để xem chỉ số</span>
                  ) : meterLoading ? (
                    "Đang kiểm tra..."
                  ) : meterRow?.current ? (
                    `Nước: ${meterRow.previous?.waterIndex ?? 0} → ${meterRow.current.waterIndex} (${meterRow.current.waterUsage} m³)`
                  ) : (
                    <span className="text-amber-600 font-normal">Chưa chốt số kỳ này</span>
                  )}
                </p>
              </div>
            </div>
          </section>

          {/* 3. Dịch vụ áp dụng */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-900">3. Dịch vụ áp dụng</h2>
              {isInherited && (
                <span className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-blue-700 border border-blue-100">
                  <span className="h-1.5 w-1.5 rounded-full bg-blue-500"></span>
                  Tự động kế thừa từ hóa đơn kỳ gần nhất
                </span>
              )}
            </div>
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <table className="w-full text-left text-sm border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/75 text-xs font-semibold text-slate-600">
                    <th className="w-12 px-4 py-3 text-center"></th>
                    <th className="px-4 py-3">Dịch vụ</th>
                    <th className="px-4 py-3">Đơn giá</th>
                    <th className="px-4 py-3">Số lượng</th>
                    <th className="px-4 py-3 text-right">Thành tiền</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700">
                  {!propertyId ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        Vui lòng chọn nhà trọ để hiển thị danh mục dịch vụ
                      </td>
                    </tr>
                  ) : services.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        Nhà trọ chưa có dịch vụ nào đang hoạt động
                      </td>
                    </tr>
                  ) : (
                    services.map((s) => {
                      const isChecked = isServiceSelected(s.id);
                      const qty = quantities[s.id] ?? 1;
                      const subtotal = Number(s.unitPrice) * qty;

                      return (
                        <tr key={s.id} className="hover:bg-slate-50/80 transition-colors">
                          <td className="px-4 py-3.5 text-center">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleService(s.id)}
                              className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                            />
                          </td>
                          <td className="px-4 py-3.5 font-medium text-slate-900">{s.name}</td>
                          <td className="px-4 py-3.5 text-slate-600">
                            {formatCurrency(s.unitPrice)} / {s.unit}
                          </td>
                          <td className="px-4 py-3.5">
                            <input
                              type="number"
                              min="1"
                              value={qty}
                              disabled={!isChecked}
                              onChange={(e) =>
                                setQuantities((prev) => ({
                                  ...prev,
                                  [s.id]: Math.max(1, Number(e.target.value) || 1),
                                }))
                              }
                              className="w-16 h-8 text-center rounded border border-slate-300 px-2 text-sm disabled:bg-slate-100"
                            />
                          </td>
                          <td className="px-4 py-3.5 text-right font-medium text-slate-900">
                            {isChecked ? formatCurrency(subtotal) : "—"}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* CỘT PHẢI (4 Cột): HÓA ĐƠN TẠM TÍNH (STICKY PANEL) */}
        <div className="lg:col-span-4 sticky top-24">
          <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm space-y-6">
            <h3 className="text-base font-bold text-slate-900 border-b border-slate-100 pb-3">
              Hóa đơn tạm tính
            </h3>

            {previewing ? (
              <div className="py-8 text-center text-xs text-slate-400">Đang tính toán lại...</div>
            ) : activePreview ? (
              <div className="space-y-3.5 text-sm">
                <label className="flex items-start gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    className="mt-0.5 rounded border-slate-300 text-blue-600"
                    checked={prorateRent}
                    onChange={(e) => setProrateRent(e.target.checked)}
                  />
                  <span>
                    Tính tiền phòng theo số ngày ở thực tế (Pro-rata) nếu hợp đồng bắt đầu/kết thúc giữa tháng
                  </span>
                </label>

                <div className="flex justify-between items-center text-slate-600">
                  <span>
                    Tiền phòng
                    {activePreview.proration?.isProrated
                      ? ` (${activePreview.proration.activeDays}/${activePreview.proration.daysInMonth} ngày)`
                      : ""}
                    :
                  </span>
                  <span className="font-semibold text-slate-900">{formatCurrency(activePreview.rentAmount)}</span>
                </div>
                <div className="flex justify-between items-center text-slate-600">
                  <span>Tiền điện ({meterRow?.current?.electricityUsage ?? 0} kWh):</span>
                  <span className="font-semibold text-slate-900">{formatCurrency(activePreview.electricityAmount)}</span>
                </div>
                <div className="flex justify-between items-center text-slate-600">
                  <span>Tiền nước ({meterRow?.current?.waterUsage ?? 0} m³):</span>
                  <span className="font-semibold text-slate-900">{formatCurrency(activePreview.waterAmount)}</span>
                </div>
                <div className="flex justify-between items-center text-slate-600">
                  <span>Dịch vụ ({activePreview.lineItems.length}):</span>
                  <span className="font-semibold text-slate-900">{formatCurrency(activePreview.serviceAmount)}</span>
                </div>

                <div className="border-t border-slate-200 pt-4 flex justify-between items-baseline">
                  <span className="font-bold text-slate-900 text-base">Tổng cộng:</span>
                  <span className="text-2xl font-extrabold text-blue-600">
                    {formatCurrency(activePreview.totalAmount)}
                  </span>
                </div>
              </div>
            ) : (
              <div className="py-8 text-center text-xs text-slate-400">
                Chưa có dữ liệu tạm tính. Vui lòng chọn nhà trọ và phòng.
              </div>
            )}

            <div className="flex items-center gap-3 pt-2">
              <Link href="/landlord/invoices" className="flex-1">
                <Button variant="secondary" className="w-full h-10 text-sm">
                  Hủy
                </Button>
              </Link>
              <Button
                className="flex-1 h-10 text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
                onClick={() => void handleConfirmCreate()}
                disabled={!activePreview || previewing}
                loading={submitting}
              >
                Xác nhận tạo hóa đơn
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
