"use client";

import { useEffect, useMemo, useState } from "react";
import { api, ApiError, getApiErrorMessage, notifyApp } from "@/lib/api";
import { Icon } from "@/components/icons";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { DataTable, type Column } from "@/components/ui/DataTable";
import { FilterBar, SearchInput } from "@/components/ui/FilterBar";
import { Field, Select, TextInput } from "@/components/ui/form";
import { FormModal } from "@/components/ui/FormModal";
import { KpiCard } from "@/components/ui/KpiCard";
import { PageHeader } from "@/components/ui/PageHeader";
import { ActionButton, RowActions } from "@/components/ui/RowActions";
import { Tabs } from "@/components/ui/Tabs";
import { useAuth } from "@/lib/auth-context";
import { currentBillingMonth, formatBillingMonth, formatCurrency, shiftBillingMonth } from "@/lib/format";
import { downloadStyledExcel, parseSpreadsheetFile } from "@/lib/csv";
import { usePagedList } from "@/lib/use-paged-list";
import type { MeterSheetResponse, MeterSheetRow, Property, ServiceItem } from "@/lib/types";
import useSWR from "swr";

type DraftMap = Record<string, { electricityIndex: string; waterIndex: string }>;

interface SaveItem {
  row: MeterSheetRow;
  electricityIndex: string;
  waterIndex: string;
}

interface SaveFailure {
  roomCode: string;
  message: string;
}

function parseAmount(value: string): number | null {
  const raw = value.trim().replace(/\s/g, "").replace(/,/g, ".");
  if (!raw) return null;
  const amount = Number(raw);
  return Number.isFinite(amount) ? amount : null;
}

function formatIndex(value: number): string {
  return value.toLocaleString("vi-VN", { maximumFractionDigits: 2 });
}

function useDebouncedValue(value: string, delayMs = 300): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function collectSaveItem(row: MeterSheetRow, draft: DraftMap[string] | undefined): SaveItem | null {
  const current = row.current;
  const rawElec = draft?.electricityIndex.trim() ?? "";
  const rawWater = draft?.waterIndex.trim() ?? "";
  const electricityIndex = rawElec !== "" ? rawElec : (current?.electricityIndex ?? "");
  const waterIndex = rawWater !== "" ? rawWater : (current?.waterIndex ?? "");
  if (!current) {
    if (rawElec === "" && rawWater === "") return null;
    return { row, electricityIndex, waterIndex };
  }
  if (electricityIndex === current.electricityIndex && waterIndex === current.waterIndex) return null;
  return { row, electricityIndex, waterIndex };
}

function validateSaveItem(item: SaveItem): string | null {
  if (item.electricityIndex === "") {
    return "Đang thiếu chỉ số điện";
  }
  const elec = parseAmount(item.electricityIndex);
  if (elec === null) {
    return "Chỉ số điện không đúng định dạng số";
  }
  if (elec < 0) {
    return "Chỉ số điện không được là số âm";
  }
  if (item.waterIndex === "") {
    return "Đang thiếu chỉ số nước";
  }
  const water = parseAmount(item.waterIndex);
  if (water === null) {
    return "Chỉ số nước không đúng định dạng số";
  }
  if (water < 0) {
    return "Chỉ số nước không được là số âm";
  }
  return null;
}

function computeUsage(row: MeterSheetRow, draft: DraftMap[string] | undefined): {
  electricity: number | null;
  water: number | null;
} {
  const item = collectSaveItem(row, draft);
  const previousElec = row.previous ? Number(row.previous.electricityIndex) : null;
  const previousWater = row.previous ? Number(row.previous.waterIndex) : null;
  if (item) {
    const elec = parseAmount(item.electricityIndex);
    const water = parseAmount(item.waterIndex);
    return {
      electricity: elec !== null && previousElec !== null ? elec - previousElec : null,
      water: water !== null && previousWater !== null ? water - previousWater : null,
    };
  }
  if (row.current) {
    return {
      electricity: Number(row.current.electricityUsage),
      water: Number(row.current.waterUsage),
    };
  }
  return { electricity: null, water: null };
}

interface ServiceFormModalProps {
  mode: "create" | "edit";
  service: ServiceItem | null;
  properties: Property[];
  open: boolean;
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}

function ServiceFormModal({ mode, service, properties, open, onClose, onSaved }: ServiceFormModalProps) {
  const isCreate = mode === "create";
  const activeProperties = useMemo(
    () => properties.filter((property) => property.isActive),
    [properties],
  );
  const [propertyId, setPropertyId] = useState(service?.propertyId ?? "");
  const [name, setName] = useState(service?.name ?? "");
  const [unit, setUnit] = useState(service?.unit ?? "");
  const [unitPrice, setUnitPrice] = useState(service?.unitPrice ?? "");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const nextErrors: Record<string, string> = {};
    if (isCreate && !propertyId) nextErrors.propertyId = "Vui lòng chọn nhà trọ";
    if (!name.trim()) nextErrors.name = "Vui lòng nhập tên dịch vụ";
    else if (name.trim().length > 100) nextErrors.name = "Tên dịch vụ tối đa 100 ký tự";
    if (!unit.trim()) nextErrors.unit = "Vui lòng nhập đơn vị tính";
    else if (unit.trim().length > 30) nextErrors.unit = "Đơn vị tính tối đa 30 ký tự";
    const price = parseAmount(unitPrice);
    if (unitPrice.trim() === "") nextErrors.unitPrice = "Vui lòng nhập đơn giá";
    else if (price === null || price < 0) nextErrors.unitPrice = "Đơn giá không hợp lệ";
    else if (!Number.isInteger(price)) nextErrors.unitPrice = "Đơn giá phải là số nguyên (VND)";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSubmitting(true);
    setError(null);
    try {
      if (isCreate) {
        await api.post("/services", {
          propertyId,
          name: name.trim(),
          unit: unit.trim(),
          unitPrice: price,
        });
        notifyApp({ tone: "success", message: "Đã thêm dịch vụ mới" });
      } else {
        await api.patch(`/services/${service?.id}`, {
          name: name.trim(),
          unit: unit.trim(),
          unitPrice: price,
        });
        notifyApp({ tone: "success", message: "Đã lưu thay đổi dịch vụ" });
      }
      await onSaved();
      onClose();
    } catch (err) {
      setError(getApiErrorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  const noProperties = isCreate && activeProperties.length === 0;

  return (
    <FormModal
      open={open}
      onClose={onClose}
      title={isCreate ? "Thêm dịch vụ" : "Chỉnh sửa dịch vụ"}
      submitLabel={isCreate ? "Thêm dịch vụ" : "Lưu"}
      submitting={submitting}
      error={error ?? (noProperties ? "Chưa có nhà trọ hoạt động. Hãy thêm nhà trọ trước." : null)}
      onSubmit={handleSubmit}
    >
      {isCreate && (
        <Field label="Nhà trọ" htmlFor="service-property" required error={errors.propertyId}>
          <Select
            id="service-property"
            value={propertyId}
            onChange={(event) => setPropertyId(event.target.value)}
            error={Boolean(errors.propertyId)}
            disabled={noProperties}
          >
            <option value="">Chọn nhà trọ</option>
            {activeProperties.map((property) => (
              <option key={property.id} value={property.id}>
                {property.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Tên dịch vụ" htmlFor="service-name" required error={errors.name}>
        <TextInput
          id="service-name"
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Ví dụ: Internet wifi"
          error={Boolean(errors.name)}
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Đơn vị tính" htmlFor="service-unit" required error={errors.unit}>
          <TextInput
            id="service-unit"
            value={unit}
            onChange={(event) => setUnit(event.target.value)}
            placeholder="Ví dụ: tháng"
            error={Boolean(errors.unit)}
          />
        </Field>
        <Field label="Đơn giá (đ)" htmlFor="service-price" required error={errors.unitPrice}>
          <TextInput
            id="service-price"
            inputMode="numeric"
            value={unitPrice}
            onChange={(event) => setUnitPrice(event.target.value)}
            placeholder="Ví dụ: 100000"
            error={Boolean(errors.unitPrice)}
          />
        </Field>
      </div>
      <p className="text-xs text-muted">
        Đơn giá mới chỉ áp dụng cho hóa đơn lập từ kỳ tiếp theo; hóa đơn đã chốt giữ nguyên đơn giá
        tại thời điểm lập.
      </p>
    </FormModal>
  );
}

export default function MetersServicesPage() {
  const { canCreate } = useAuth();

  const [tab, setTab] = useState("meters");

  const allProperties = usePagedList<Property>("/properties", { pageSize: 100 });
  const activeProperties = useMemo(
    () =>
      allProperties.rows
        .filter((property) => property.isActive)
        .sort((a, b) => a.name.localeCompare(b.name, "vi", { numeric: true })),
    [allProperties.rows],
  );

  const [selectedPropertyId, setSelectedPropertyId] = useState<string>("");
  const [billingMonth, setBillingMonth] = useState(() => currentBillingMonth());
  const [drafts, setDrafts] = useState<DraftMap>({});
  const [entryFilter, setEntryFilter] = useState("");
  const [saveErrors, setSaveErrors] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [pendingAnomaly, setPendingAnomaly] = useState<SaveItem[]>([]);
  const [anomalyError, setAnomalyError] = useState<string | null>(null);

  function resetSheetScope() {
    setDrafts({});
    setSaveErrors([]);
  }

  function changeProperty(value: string) {
    setSelectedPropertyId(value);
    resetSheetScope();
  }

  function changeMonth(offset: number) {
    setBillingMonth((month) => shiftBillingMonth(month, offset));
    resetSheetScope();
  }

  const sheetPath = selectedPropertyId
    ? `/meter-readings/sheet?propertyId=${encodeURIComponent(selectedPropertyId)}&billingMonth=${encodeURIComponent(
        billingMonth,
      )}`
    : null;
  const {
    data: sheetData,
    error: sheetError,
    isLoading: sheetLoading,
    mutate: reloadSheet,
  } = useSWR(
    sheetPath,
    sheetPath
      ? async (url: string) => (await api.get<MeterSheetResponse>(url)).data
      : null,
    { revalidateOnFocus: false },
  );
  const sheetRows = useMemo(() => sheetData?.data ?? [], [sheetData]);

  const selectedProperty = useMemo(
    () => activeProperties.find((property) => property.id === selectedPropertyId) ?? null,
    [activeProperties, selectedPropertyId],
  );

  const [serviceSearch, setServiceSearch] = useState("");
  const [servicePropertyId, setServicePropertyId] = useState("");
  const [serviceStatus, setServiceStatus] = useState("");
  const [servicePage, setServicePage] = useState(1);
  const debouncedServiceSearch = useDebouncedValue(serviceSearch);

  const servicesList = usePagedList<ServiceItem>("/services", {
    page: servicePage,
    pageSize: 10,
    search: debouncedServiceSearch || undefined,
    propertyId: servicePropertyId || undefined,
    isActive: serviceStatus || undefined,
  });
  const totalServices = usePagedList<ServiceItem>("/services", { pageSize: 1 });
  const activeServices = usePagedList<ServiceItem>("/services", { pageSize: 1, isActive: "true" });
  const inactiveServices = usePagedList<ServiceItem>("/services", { pageSize: 1, isActive: "false" });

  const [serviceModal, setServiceModal] = useState<
    { mode: "create" | "edit"; service: ServiceItem | null } | null
  >(null);
  const [serviceStatusTarget, setServiceStatusTarget] = useState<
    { service: ServiceItem; next: "activate" | "deactivate" } | null
  >(null);
  const [serviceStatusBusy, setServiceStatusBusy] = useState(false);
  const [serviceStatusError, setServiceStatusError] = useState<string | null>(null);

  const dirtyItems = useMemo(
    () => sheetRows.map((row) => collectSaveItem(row, drafts[row.roomId])).filter((item): item is SaveItem => item !== null),
    [sheetRows, drafts],
  );

  const filteredSheetRows = useMemo(() => {
    if (entryFilter === "entered") return sheetRows.filter((row) => row.current !== null);
    if (entryFilter === "missing") return sheetRows.filter((row) => row.current === null);
    return sheetRows;
  }, [sheetRows, entryFilter]);

  const enteredCount = useMemo(() => sheetRows.filter((row) => row.current !== null).length, [sheetRows]);

  const usageSummary = useMemo(() => {
    let electricity = 0;
    let water = 0;
    for (const row of sheetRows) {
      const usage = computeUsage(row, drafts[row.roomId]);
      if (usage.electricity !== null) electricity += usage.electricity;
      if (usage.water !== null) water += usage.water;
    }
    return { electricity, water };
  }, [sheetRows, drafts]);

  function setDraft(roomId: string, field: "electricityIndex" | "waterIndex", value: string) {
    setDrafts((previous) => {
      const existing = previous[roomId] ?? { electricityIndex: "", waterIndex: "" };
      return { ...previous, [roomId]: { ...existing, [field]: value } };
    });
  }

  async function performSave(items: SaveItem[], confirmAnomaly: boolean): Promise<{
    saved: string[];
    failed: SaveFailure[];
    anomaly: SaveItem[];
  }> {
    const saved: string[] = [];
    const failed: SaveFailure[] = [];
    const anomaly: SaveItem[] = [];
    for (const item of items) {
      try {
        const body = {
          electricityIndex: parseAmount(item.electricityIndex),
          waterIndex: parseAmount(item.waterIndex),
          ...(confirmAnomaly && { confirmAnomaly: true }),
        };
        if (item.row.current) {
          await api.patch(`/meter-readings/${item.row.current.id}`, body);
        } else {
          await api.post("/meter-readings", {
            roomId: item.row.roomId,
            billingMonth,
            electricityIndex: body.electricityIndex,
            waterIndex: body.waterIndex,
            ...(confirmAnomaly && { confirmAnomaly: true }),
          });
        }
        saved.push(item.row.roomId);
      } catch (err) {
        if (err instanceof ApiError && err.code === "METER_INDEX_DECREASED" && !confirmAnomaly) {
          anomaly.push(item);
        } else {
          failed.push({ roomCode: item.row.roomCode, message: getApiErrorMessage(err) });
        }
      }
    }
    return { saved, failed, anomaly };
  }

  function applySaveResults(result: { saved: string[]; failed: SaveFailure[] }): void {
    if (result.saved.length > 0) {
      setDrafts((previous) => {
        const next = { ...previous };
        for (const roomId of result.saved) delete next[roomId];
        return next;
      });
    }
    setSaveErrors(result.failed.map((failure) => `${failure.roomCode}: ${failure.message}`));
  }

  async function handleSave() {
    const invalid = dirtyItems.find((item) => validateSaveItem(item) !== null);
    if (invalid) {
      setSaveErrors([
        `${invalid.row.roomCode}: ${validateSaveItem(invalid)}`,
      ]);
      return;
    }
    setSaving(true);
    setSaveErrors([]);
    try {
      const first = await performSave(dirtyItems, false);
      applySaveResults(first);
      const savedCount = first.saved.length;
      const totalCount = dirtyItems.length;
      if (first.anomaly.length > 0) {
        setAnomalyError(null);
        setPendingAnomaly(first.anomaly);
        if (savedCount > 0) {
          notifyApp({ tone: "success", message: `Đã lưu ${savedCount}/${totalCount} dòng chỉ số` });
          await reloadSheet();
        }
      } else {
        notifyApp({
          tone: savedCount === totalCount ? "success" : "error",
          message:
            savedCount === totalCount
              ? `Đã lưu ${savedCount} dòng chỉ số`
              : `Chỉ lưu được ${savedCount}/${totalCount} dòng chỉ số`,
        });
        if (savedCount > 0) await reloadSheet();
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleConfirmAnomaly() {
    setSaving(true);
    setAnomalyError(null);
    try {
      const retry = await performSave(pendingAnomaly, true);
      applySaveResults(retry);
      notifyApp({
        tone: retry.failed.length === 0 ? "success" : "error",
        message:
          retry.failed.length === 0
            ? `Đã lưu ${retry.saved.length} dòng chỉ số (xác nhận thay đồng hồ)`
            : `Chỉ lưu được ${retry.saved.length}/${pendingAnomaly.length} dòng chỉ số`,
      });
      setPendingAnomaly([]);
      await reloadSheet();
    } catch (err) {
      setAnomalyError(getApiErrorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  function handleCancelAnomaly() {
    setPendingAnomaly([]);
    setAnomalyError(null);
  }

  async function confirmServiceStatus() {
    if (!serviceStatusTarget) return;
    setServiceStatusBusy(true);
    setServiceStatusError(null);
    try {
      const { service, next } = serviceStatusTarget;
      await api.patch(`/services/${service.id}/${next === "activate" ? "activate" : "deactivate"}`);
      notifyApp({
        tone: "success",
        message: next === "activate" ? `Đã kích hoạt lại "${service.name}"` : `Đã ngừng sử dụng "${service.name}"`,
      });
      setServiceStatusTarget(null);
      await Promise.all([servicesList.mutate(), totalServices.mutate(), activeServices.mutate(), inactiveServices.mutate()]);
    } catch (err) {
      setServiceStatusError(getApiErrorMessage(err));
    } finally {
      setServiceStatusBusy(false);
    }
  }

  function resetDrafts() {
    setDrafts({});
    setSaveErrors([]);
  }

  function handleDownloadTemplateXlsx() {
    if (sheetRows.length === 0) return;
    downloadStyledExcel({
      filename: `mau-chi-so-${billingMonth}.xlsx`,
      title: `MẪU NHẬP CHỈ SỐ ĐIỆN NƯỚC - KỲ ${formatBillingMonth(billingMonth)}`,
      subtitle: `${selectedProperty?.name ?? ""} · Điền số mới vào 2 cột "Chỉ số điện mới" và "Chỉ số nước mới" rồi nhập lại vào hệ thống.`,
      columns: [
        { header: "Mã phòng", align: "center", widthPx: 95 },
        { header: "Chỉ số điện cũ", align: "right", widthPx: 125 },
        { header: "Chỉ số nước cũ", align: "right", widthPx: 125 },
        { header: "Chỉ số điện mới", align: "right", widthPx: 130 },
        { header: "Chỉ số nước mới", align: "right", widthPx: 130 },
      ],
      rows: sheetRows.map((row) => [
        row.roomCode,
        row.previous?.electricityIndex ?? "",
        row.previous?.waterIndex ?? "",
        drafts[row.roomId]?.electricityIndex ?? row.current?.electricityIndex ?? "",
        drafts[row.roomId]?.waterIndex ?? row.current?.waterIndex ?? "",
      ]),
    });
  }

  function handleExportStyledExcel() {
    if (sheetRows.length === 0) return;
    const elecPrice = Number(selectedProperty?.electricityUnitPrice ?? 0);
    const waterPrice = Number(selectedProperty?.waterUnitPrice ?? 0);
    let totalElecUsage = 0;
    let totalWaterUsage = 0;
    let totalEstimated = 0;

    const rows = sheetRows.map((row) => {
      const usage = computeUsage(row, drafts[row.roomId]);
      const elecUsage = usage.electricity !== null && usage.electricity > 0 ? usage.electricity : 0;
      const waterUsage = usage.water !== null && usage.water > 0 ? usage.water : 0;
      const estimated = Math.round(elecUsage * elecPrice + waterUsage * waterPrice);
      totalElecUsage += elecUsage;
      totalWaterUsage += waterUsage;
      totalEstimated += estimated;

      const elecNew = drafts[row.roomId]?.electricityIndex ?? row.current?.electricityIndex ?? "";
      const waterNew = drafts[row.roomId]?.waterIndex ?? row.current?.waterIndex ?? "";
      const statusText = row.locked
        ? "Đã lập hóa đơn"
        : row.current
          ? row.anomaly
            ? "Đã ghi (Bất thường)"
            : "Đã ghi"
          : "Chưa nhập";

      return [
        row.roomCode,
        row.renter?.fullName ?? "Trống",
        row.previous?.electricityIndex ?? "",
        elecNew,
        usage.electricity !== null ? elecUsage : "",
        row.previous?.waterIndex ?? "",
        waterNew,
        usage.water !== null ? waterUsage : "",
        usage.electricity !== null || usage.water !== null ? estimated : "",
        statusText,
      ];
    });

    downloadStyledExcel({
      filename: `bang-chi-so-${billingMonth}.xlsx`,
      title: `BẢNG CHỈ SỐ ĐIỆN NƯỚC - KỲ ${formatBillingMonth(billingMonth)}`,
      subtitle: `${selectedProperty?.name ?? ""} · Đơn giá: Điện ${elecPrice.toLocaleString("vi-VN")} đ/kWh, Nước ${waterPrice.toLocaleString("vi-VN")} đ/m³`,
      columns: [
        { header: "Phòng", align: "center", widthPx: 75 },
        { header: "Người thuê", align: "left", widthPx: 170 },
        { header: "Điện cũ", align: "right", widthPx: 90 },
        { header: "Điện mới", align: "right", widthPx: 90 },
        { header: "Tiêu thụ (kWh)", align: "right", widthPx: 110 },
        { header: "Nước cũ", align: "right", widthPx: 90 },
        { header: "Nước mới", align: "right", widthPx: 90 },
        { header: "Tiêu thụ (m³)", align: "right", widthPx: 105 },
        { header: "Tiền tạm tính", align: "right", format: "currency", widthPx: 125 },
        { header: "Trạng thái", align: "center", widthPx: 135 },
      ],
      rows,
      summaryRow: [
        "",
        "TỔNG CỘNG",
        "",
        "",
        totalElecUsage,
        "",
        "",
        totalWaterUsage,
        totalEstimated,
        "",
      ],
    });
  }

  async function handleImportExcel(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    const matrix = await parseSpreadsheetFile(file);
    if (matrix.length < 2) {
      notifyApp({ tone: "error", message: "File Excel trống hoặc thiếu dữ liệu" });
      return;
    }

    let headerRowIdx = -1;
    let colRoom = -1;
    let colElec = -1;
    let colWater = -1;

    for (let i = 0; i < Math.min(matrix.length, 6); i += 1) {
      const normalized = matrix[i].map((col) => col.toLowerCase().trim());
      const rIdx = normalized.findIndex(
        (c) => c === "ma_phong" || c === "mã phòng" || c.includes("phòng") || c === "roomcode"
      );
      const eIdx = normalized.findIndex(
        (c) => c === "chi_so_dien_moi" || c.includes("điện mới")
      );
      const wIdx = normalized.findIndex(
        (c) => c === "chi_so_nuoc_moi" || c.includes("nước mới")
      );
      if (rIdx !== -1 && eIdx !== -1 && wIdx !== -1) {
        headerRowIdx = i;
        colRoom = rIdx;
        colElec = eIdx;
        colWater = wIdx;
        break;
      }
    }

    if (headerRowIdx === -1) {
      notifyApp({
        tone: "error",
        message: "File chưa đúng cột mẫu (cần Mã phòng, Chỉ số điện mới, Chỉ số nước mới)",
      });
      return;
    }

    const byCode = new Map(sheetRows.map((r) => [r.roomCode.toLowerCase(), r]));
    const nextDrafts: DraftMap = { ...drafts };
    let matched = 0;
    const unknownRooms: string[] = [];

    for (const row of matrix.slice(headerRowIdx + 1)) {
      const roomCode = (row[colRoom] ?? "").trim();
      if (!roomCode) continue;
      const target = byCode.get(roomCode.toLowerCase());
      if (!target) {
        unknownRooms.push(roomCode);
        continue;
      }
      const elecVal = (row[colElec] ?? "").trim();
      const waterVal = (row[colWater] ?? "").trim();
      if (elecVal === "" && waterVal === "") continue;
      nextDrafts[target.roomId] = {
        electricityIndex: elecVal || drafts[target.roomId]?.electricityIndex || target.current?.electricityIndex || "",
        waterIndex: waterVal || drafts[target.roomId]?.waterIndex || target.current?.waterIndex || "",
      };
      matched += 1;
    }

    setDrafts(nextDrafts);
    setSaveErrors(
      unknownRooms.length > 0
        ? [`Không tìm thấy mã phòng trong cơ sở đang chọn: ${unknownRooms.join(", ")}`]
        : []
    );
    notifyApp({
      tone: matched > 0 ? "success" : "info",
      message: `Đã nạp chỉ số cho ${matched} phòng từ file. Bấm "Lưu tất cả" để ghi nhận.`,
    });
  }

  const nextMonthDisabled = billingMonth >= currentBillingMonth();

  const sheetColumns: Column<MeterSheetRow>[] = [
    {
      key: "room",
      header: "Phòng",
      cell: (row) => (
        <div className="min-w-0">
          <p className="font-semibold text-ink">{row.roomCode}</p>
          <p className="text-xs text-muted">{row.renter?.fullName ?? "Không có người thuê"}</p>
        </div>
      ),
    },
    {
      key: "prevElec",
      header: "Điện cũ",
      align: "right",
      cell: (row) => (
        <span className="whitespace-nowrap text-muted">{row.previous ? row.previous.electricityIndex : "—"}</span>
      ),
    },
    {
      key: "newElec",
      header: "Điện mới (kWh)",
      align: "right",
      cell: (row) => {
        const draft = drafts[row.roomId];
        const disabled = row.locked || (!row.current && !canCreate);
        return (
          <input
            type="number"
            min={0}
            step="any"
            aria-label={`Chỉ số điện mới phòng ${row.roomCode}`}
            title={
              row.locked
                ? "Chỉ số đã khóa do có hóa đơn"
                : !row.current && !canCreate
                  ? "Hết hạn gói: chỉ tạo được chỉ số khi thuê lại"
                  : undefined
            }
            disabled={disabled}
            value={draft?.electricityIndex ?? row.current?.electricityIndex ?? ""}
            onChange={(event) => setDraft(row.roomId, "electricityIndex", event.target.value)}
            className="h-9 w-28 rounded-lg border border-border bg-surface px-2 text-right text-sm text-ink focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:cursor-not-allowed disabled:bg-surface-container disabled:text-muted"
          />
        );
      },
    },
    {
      key: "elecUsage",
      header: "Tiêu thụ (kWh)",
      align: "right",
      cell: (row) => {
        const usage = computeUsage(row, drafts[row.roomId]).electricity;
        if (usage === null) return <span className="text-muted">—</span>;
        return (
          <span className={usage < 0 ? "font-semibold text-danger-text" : "whitespace-nowrap"}>
            {formatIndex(usage)}
          </span>
        );
      },
    },
    {
      key: "prevWater",
      header: "Nước cũ",
      align: "right",
      cell: (row) => (
        <span className="whitespace-nowrap text-muted">{row.previous ? row.previous.waterIndex : "—"}</span>
      ),
    },
    {
      key: "newWater",
      header: "Nước mới (m³)",
      align: "right",
      cell: (row) => {
        const draft = drafts[row.roomId];
        const disabled = row.locked || (!row.current && !canCreate);
        return (
          <input
            type="number"
            min={0}
            step="any"
            aria-label={`Chỉ số nước mới phòng ${row.roomCode}`}
            title={
              row.locked
                ? "Chỉ số đã khóa do có hóa đơn"
                : !row.current && !canCreate
                  ? "Hết hạn gói: chỉ tạo được chỉ số khi thuê lại"
                  : undefined
            }
            disabled={disabled}
            value={draft?.waterIndex ?? row.current?.waterIndex ?? ""}
            onChange={(event) => setDraft(row.roomId, "waterIndex", event.target.value)}
            className="h-9 w-28 rounded-lg border border-border bg-surface px-2 text-right text-sm text-ink focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25 disabled:cursor-not-allowed disabled:bg-surface-container disabled:text-muted"
          />
        );
      },
    },
    {
      key: "waterUsage",
      header: "Tiêu thụ (m³)",
      align: "right",
      cell: (row) => {
        const usage = computeUsage(row, drafts[row.roomId]).water;
        if (usage === null) return <span className="text-muted">—</span>;
        return (
          <span className={usage < 0 ? "font-semibold text-danger-text" : "whitespace-nowrap"}>
            {formatIndex(usage)}
          </span>
        );
      },
    },
    {
      key: "amount",
      header: "Tạm tính tiền",
      align: "right",
      cell: (row) => {
        if (!selectedProperty) return <span className="text-muted">—</span>;
        const usage = computeUsage(row, drafts[row.roomId]);
        if (usage.electricity === null || usage.water === null) return <span className="text-muted">—</span>;
        const amount =
          usage.electricity * Number(selectedProperty.electricityUnitPrice) +
          usage.water * Number(selectedProperty.waterUnitPrice);
        return <span className="whitespace-nowrap font-medium text-ink">{formatCurrency(Math.round(amount))}</span>;
      },
    },
    {
      key: "status",
      header: "Trạng thái",
      cell: (row) => {
        const dirty = drafts[row.roomId] !== undefined;
        return (
          <div className="flex flex-col gap-1">
            {row.locked ? (
              <Badge tone="info">Đã khóa (có hóa đơn)</Badge>
            ) : row.current ? (
              <Badge tone={dirty ? "warning" : "success"} dot>
                {dirty ? "Chưa lưu" : "Đã ghi"}
              </Badge>
            ) : (
              <Badge tone={dirty ? "warning" : "neutral"} dot>
                {dirty ? "Chưa lưu" : "Chưa nhập"}
              </Badge>
            )}
            {row.anomaly && <Badge tone="danger">Bất thường</Badge>}
            {!row.current && row.locked === false && dirty && !canCreate && (
              <Badge tone="warning">Cần gói hoạt động</Badge>
            )}
          </div>
        );
      },
    },
  ];

  const serviceColumns: Column<ServiceItem>[] = [
    {
      key: "name",
      header: "Dịch vụ",
      cell: (service) => (
        <div className="min-w-0">
          <p className="font-semibold text-ink">{service.name}</p>
          <p className="text-xs text-muted">
            {allProperties.rows.find((property) => property.id === service.propertyId)?.name ?? "—"}
          </p>
        </div>
      ),
    },
    {
      key: "unit",
      header: "Đơn vị tính",
      cell: (service) => <span className="whitespace-nowrap">{service.unit}</span>,
    },
    {
      key: "unitPrice",
      header: "Đơn giá",
      align: "right",
      cell: (service) => (
        <span className="whitespace-nowrap font-medium text-ink">{formatCurrency(service.unitPrice)}</span>
      ),
    },
    {
      key: "status",
      header: "Trạng thái",
      cell: (service) =>
        service.isActive ? (
          <Badge tone="success" dot>
            Đang sử dụng
          </Badge>
        ) : (
          <Badge tone="neutral" dot>
            Ngừng sử dụng
          </Badge>
        ),
    },
    {
      key: "actions",
      header: "Thao tác",
      align: "right",
      cell: (service) => (
        <RowActions>
          <ActionButton
            icon={<Icon name="edit" className="h-3.5 w-3.5" />}
            onClick={() => setServiceModal({ mode: "edit", service })}
          >
            Sửa
          </ActionButton>
          {service.isActive ? (
            <ActionButton
              tone="danger"
              onClick={() => {
                setServiceStatusError(null);
                setServiceStatusTarget({ service, next: "deactivate" });
              }}
            >
              Ngừng sử dụng
            </ActionButton>
          ) : (
            <ActionButton
              tone="primary"
              onClick={() => {
                setServiceStatusError(null);
                setServiceStatusTarget({ service, next: "activate" });
              }}
            >
              Kích hoạt lại
            </ActionButton>
          )}
        </RowActions>
      ),
    },
  ];

  const countValue = (list: { pagination: { total: number } | null; isLoading: boolean }) =>
    list.isLoading ? "…" : (list.pagination?.total ?? 0);

  return (
    <div className="space-y-6">
      <div>
        <PageHeader
          breadcrumb="Vận hành / Điện nước & Dịch vụ"
          title="Điện nước & dịch vụ"
          description="Chốt chỉ số điện nước theo kỳ và cấu hình bảng giá dịch vụ tính kèm tiền phòng."
          actions={
            canCreate && tab === "services" ? (
              <Button
                className="h-9 px-3.5 text-xs font-semibold"
                onClick={() => setServiceModal({ mode: "create", service: null })}
              >
                <Icon name="add" className="h-4 w-4" />
                Thêm dịch vụ
              </Button>
            ) : undefined
          }
        />
      </div>

      <Tabs
        items={[
          { id: "meters", label: "Chỉ số điện nước" },
          { id: "services", label: "Danh mục dịch vụ" },
        ]}
        active={tab}
        onChange={setTab}
      />

      {tab === "meters" && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <KpiCard
              label="Điện tiêu thụ kỳ"
              value={!selectedPropertyId ? "—" : sheetLoading ? "…" : `${formatIndex(usageSummary.electricity)} kWh`}
              hint="Tổng tiêu thụ toàn cơ sở"
            />
            <KpiCard
              label="Nước tiêu thụ kỳ"
              value={!selectedPropertyId ? "—" : sheetLoading ? "…" : `${formatIndex(usageSummary.water)} m³`}
              hint="Tổng tiêu thụ toàn cơ sở"
            />
            <KpiCard
              label="Phòng đã ghi"
              value={!selectedPropertyId ? "—" : sheetLoading ? "…" : `${enteredCount}/${sheetRows.length}`}
              hint="Phòng có chỉ số trong kỳ"
              tone={enteredCount === sheetRows.length && sheetRows.length > 0 ? "success" : "default"}
            />
          </div>

          <FilterBar>
            <div className="w-full sm:w-64">
              <Select
                aria-label="Chọn nhà trọ"
                value={selectedPropertyId}
                onChange={(event) => changeProperty(event.target.value)}
                disabled={activeProperties.length === 0}
              >
                <option value="">
                  {activeProperties.length === 0 ? "Chưa có nhà trọ hoạt động" : "Chọn nhà trọ"}
                </option>
                {activeProperties.map((property) => (
                  <option key={property.id} value={property.id}>
                    {property.name}
                  </option>
                ))}
              </Select>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="secondary"
                onClick={() => changeMonth(-1)}
              >
                <Icon name="chevron_left" className="h-4 w-4" />
                Tháng trước
              </Button>
              <span className="min-w-32 rounded-lg bg-surface-container px-3 py-2 text-center text-sm font-semibold text-ink">
                Kỳ {formatBillingMonth(billingMonth)}
              </span>
              <Button
                variant="secondary"
                disabled={nextMonthDisabled}
                title={nextMonthDisabled ? "Không được ghi chỉ số kỳ tương lai" : undefined}
                onClick={() => changeMonth(1)}
              >
                Tháng sau
                <Icon name="chevron_right" className="h-4 w-4" />
              </Button>
            </div>
            <div className="w-full sm:w-52">
              <Select
                aria-label="Lọc theo trạng thái nhập"
                value={entryFilter}
                onChange={(event) => setEntryFilter(event.target.value)}
              >
                <option value="">Tất cả phòng</option>
                <option value="entered">Đã nhập ({enteredCount})</option>
                <option value="missing">Chưa nhập ({sheetRows.length - enteredCount})</option>
              </Select>
            </div>
            {sheetRows.length > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="secondary" onClick={handleExportStyledExcel}>
                  Xuất Excel (.xlsx)
                </Button>
                {canCreate && (
                  <>
                    <Button variant="secondary" onClick={handleDownloadTemplateXlsx}>
                      Tải mẫu (.xlsx)
                    </Button>
                    <label className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-border bg-white px-3 text-sm font-medium text-ink hover:bg-surface-muted">
                      Nhập Excel (.xlsx/.csv)
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel"
                        className="hidden"
                        onChange={(e) => void handleImportExcel(e)}
                      />
                    </label>
                  </>
                )}
              </div>
            )}
          </FilterBar>

          {selectedProperty && (
            <Alert tone="info">
              Đơn giá hiện tại: điện {formatCurrency(selectedProperty.electricityUnitPrice)}/kWh và
              nước {formatCurrency(selectedProperty.waterUnitPrice)}/m³. Chỉ số mới phải lớn hơn chỉ
              số kỳ trước; nếu nhỏ hơn, hệ thống yêu cầu xác nhận trước khi lưu. Sửa đơn giá trong màn
              “Quản lý nhà trọ & phòng”.
            </Alert>
          )}

          {saveErrors.length > 0 && (
            <Alert tone="error">
              <p className="font-semibold">Một số dòng chưa được lưu:</p>
              <ul className="mt-1 list-inside list-disc space-y-0.5">
                {saveErrors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            </Alert>
          )}

          <DataTable
            columns={sheetColumns}
            rows={filteredSheetRows}
            rowKey={(row) => row.roomId}
            isLoading={sheetLoading}
            error={sheetError}
            onRetry={() => void reloadSheet()}
            loadingRows={5}
            emptyTitle={selectedPropertyId ? "Chưa có phòng nào trong kỳ này" : "Chọn nhà trọ để ghi chỉ số"}
            emptyDescription={
              selectedPropertyId
                ? "Chỉ các phòng đang có hợp đồng hiệu lực mới hiển thị trong bảng nhập chỉ số."
                : "Vui lòng chọn một nhà trọ ở thanh lọc phía trên để xem và ghi chỉ số điện nước."
            }
            emptyIcon={<Icon name="bolt" className="h-5 w-5" />}
            footer={
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex items-center gap-2">
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full ${
                      dirtyItems.length > 0 ? "bg-warning-soft text-warning-text" : "bg-success-soft text-success-text"
                    }`}
                  >
                    <Icon name={dirtyItems.length > 0 ? "edit" : "check"} className="h-3.5 w-3.5" />
                  </span>
                  <p>
                    {dirtyItems.length > 0 ? (
                      <>
                        <span className="font-semibold text-warning-text">{dirtyItems.length} phòng</span>{" "}
                        có thay đổi chưa lưu
                      </>
                    ) : (
                      "Không có thay đổi nào chưa lưu"
                    )}
                  </p>
                </div>
                <div className="flex items-center gap-2 sm:justify-end">
                  <Button variant="secondary" disabled={dirtyItems.length === 0 || saving} onClick={resetDrafts}>
                    Hủy bỏ
                  </Button>
                  <Button disabled={dirtyItems.length === 0} loading={saving} onClick={() => void handleSave()}>
                    <Icon name="check" className="h-4 w-4" />
                    Lưu chỉ số
                  </Button>
                </div>
              </div>
            }
          />
        </div>
      )}

      {tab === "services" && (
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <KpiCard
              label="Tổng số dịch vụ"
              value={countValue(totalServices)}
              hint="Trong danh mục"
            />
            <KpiCard
              label="Đang áp dụng"
              value={countValue(activeServices)}
              hint="Cộng vào hóa đơn hằng tháng"
              tone="success"
            />
            <KpiCard
              label="Ngừng sử dụng"
              value={countValue(inactiveServices)}
              hint="Không còn tính phí"
            />
          </div>

          <FilterBar>
            <SearchInput
              value={serviceSearch}
              onChange={(value) => {
                setServiceSearch(value);
                setServicePage(1);
              }}
              placeholder="Tìm theo tên dịch vụ..."
              className="sm:w-72"
            />
            <div className="w-full sm:w-56">
              <Select
                aria-label="Lọc theo nhà trọ"
                value={servicePropertyId}
                onChange={(event) => {
                  setServicePropertyId(event.target.value);
                  setServicePage(1);
                }}
              >
                <option value="">Tất cả nhà trọ</option>
                {allProperties.rows
                  .filter((property) => property.isActive)
                  .sort((a, b) => a.name.localeCompare(b.name, "vi", { numeric: true }))
                  .map((property) => (
                    <option key={property.id} value={property.id}>
                      {property.name}
                    </option>
                  ))}
              </Select>
            </div>
            <div className="w-full sm:w-52">
              <Select
                aria-label="Lọc trạng thái dịch vụ"
                value={serviceStatus}
                onChange={(event) => {
                  setServiceStatus(event.target.value);
                  setServicePage(1);
                }}
              >
                <option value="">Tất cả trạng thái</option>
                <option value="true">Đang sử dụng</option>
                <option value="false">Ngừng sử dụng</option>
              </Select>
            </div>
          </FilterBar>

          <Alert tone="info">
            Các dịch vụ đang sử dụng sẽ tự động được cộng vào phiếu thu hằng tháng của từng phòng khi
            lập hóa đơn. Đơn giá mới chỉ áp dụng cho hóa đơn lập sau.
          </Alert>

          <DataTable
            columns={serviceColumns}
            rows={servicesList.rows}
            rowKey={(service) => service.id}
            isLoading={servicesList.isLoading}
            error={servicesList.error}
            onRetry={() => void servicesList.mutate()}
            pagination={servicesList.pagination}
            onPageChange={setServicePage}
            emptyTitle="Chưa có dịch vụ nào"
            emptyDescription="Thêm dịch vụ (internet, giữ xe...) để tự động cộng vào phiếu thu hằng tháng."
            emptyIcon={<Icon name="receipt_long" className="h-5 w-5" />}
          />
        </div>
      )}

      {serviceModal && (
        <ServiceFormModal
          key={`${serviceModal.mode}-${serviceModal.service?.id ?? "new"}`}
          mode={serviceModal.mode}
          service={serviceModal.service}
          properties={allProperties.rows}
          open
          onClose={() => setServiceModal(null)}
          onSaved={async () => {
            await Promise.all([
              servicesList.mutate(),
              totalServices.mutate(),
              activeServices.mutate(),
              inactiveServices.mutate(),
            ]);
          }}
        />
      )}

      <ConfirmDialog
        open={serviceStatusTarget !== null}
        title={
          serviceStatusTarget?.next === "activate" ? "Kích hoạt lại dịch vụ" : "Ngừng sử dụng dịch vụ"
        }
        confirmLabel={
          serviceStatusTarget?.next === "activate" ? "Kích hoạt lại" : "Ngừng sử dụng"
        }
        tone={serviceStatusTarget?.next === "activate" ? "primary" : "danger"}
        loading={serviceStatusBusy}
        onCancel={() => setServiceStatusTarget(null)}
        onConfirm={() => void confirmServiceStatus()}
        message={
          <>
            {serviceStatusTarget?.next === "activate" ? (
              <p>
                Dịch vụ <span className="font-semibold">{serviceStatusTarget?.service.name}</span> sẽ
                được cộng lại vào phiếu thu từ kỳ lập hóa đơn tiếp theo.
              </p>
            ) : (
              <p>
                Dịch vụ <span className="font-semibold">{serviceStatusTarget?.service.name}</span> sẽ
                ngừng được cộng vào phiếu thu; hóa đơn đã chốt không bị ảnh hưởng.
              </p>
            )}
            {serviceStatusError && (
              <p className="mt-2 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-text">
                {serviceStatusError}
              </p>
            )}
          </>
        }
      />

      <ConfirmDialog
        open={pendingAnomaly.length > 0}
        title="Xác nhận chỉ số điện nước giảm"
        confirmLabel="Xác nhận lưu"
        loading={saving}
        onCancel={handleCancelAnomaly}
        onConfirm={() => void handleConfirmAnomaly()}
        message={
          <>
            <p>
              Chỉ số mới đang nhỏ hơn chỉ số kỳ trước tại{" "}
              <span className="font-semibold">{pendingAnomaly.length} phòng</span>.
            </p>
            <p className="mt-1 text-xs text-muted">
              Vui lòng kiểm tra lại để tránh nhập nhầm số. Nếu phòng vừa thay đồng hồ mới, bấm <strong>Xác nhận lưu</strong> để hệ thống tính tiền điện nước bắt đầu từ chỉ số mới này.
            </p>
            <ul className="mt-2 max-h-40 list-inside list-disc space-y-0.5 overflow-y-auto text-sm">
              {pendingAnomaly.map((item) => (
                <li key={item.row.roomId}>
                  Phòng {item.row.roomCode}: điện cũ{" "}
                  {item.row.previous?.electricityIndex ?? "—"}, nước cũ {item.row.previous?.waterIndex ?? "—"}
                </li>
              ))}
            </ul>
            {anomalyError && (
              <p className="mt-2 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger-text">
                {anomalyError}
              </p>
            )}
          </>
        }
      />
    </div>
  );
}
