import { formatBillingMonth, formatCurrency, formatDate } from "./format";
import type { InvoiceDetail } from "./types";

const STATUS_TEXT: Record<string, string> = {
  UNPAID: "Chưa thanh toán",
  OVERDUE: "Quá hạn",
  PAID: "Đã thanh toán",
  CANCELLED: "Đã hủy",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * In hoặc lưu PDF phiếu hóa đơn bằng iframe ẩn (không bị trình duyệt chặn popup, giữ chuẩn tiếng Việt).
 */
export function printInvoicePdf(detail: InvoiceDetail): void {
  const elecUnit = Number(detail.electricityUnitPrice);
  const waterUnit = Number(detail.waterUnitPrice);
  const elecUsage = elecUnit > 0 ? Math.round(Number(detail.electricityAmount) / elecUnit) : 0;
  const waterUsage = waterUnit > 0 ? Math.round(Number(detail.waterAmount) / waterUnit) : 0;

  const lineRows = [
    `<tr>
      <td>Tiền thuê phòng</td>
      <td style="text-align:right">1 tháng</td>
      <td style="text-align:right">${escapeHtml(formatCurrency(detail.rentAmount))}</td>
    </tr>`,
    `<tr>
      <td>Tiền điện${elecUsage > 0 ? ` (${elecUsage} kWh × ${Number(detail.electricityUnitPrice).toLocaleString("vi-VN")} đ)` : ""}</td>
      <td style="text-align:right">${elecUsage > 0 ? `${elecUsage} kWh` : "—"}</td>
      <td style="text-align:right">${escapeHtml(formatCurrency(detail.electricityAmount))}</td>
    </tr>`,
    `<tr>
      <td>Tiền nước${waterUsage > 0 ? ` (${waterUsage} m³ × ${Number(detail.waterUnitPrice).toLocaleString("vi-VN")} đ)` : ""}</td>
      <td style="text-align:right">${waterUsage > 0 ? `${waterUsage} m³` : "—"}</td>
      <td style="text-align:right">${escapeHtml(formatCurrency(detail.waterAmount))}</td>
    </tr>`,
    ...detail.lineItems.map(
      (item) => `<tr>
        <td>${escapeHtml(item.serviceName)} (${Number(item.unitPrice).toLocaleString("vi-VN")} đ/${escapeHtml(item.unit)})</td>
        <td style="text-align:right">${escapeHtml(item.quantity)} ${escapeHtml(item.unit)}</td>
        <td style="text-align:right">${escapeHtml(formatCurrency(item.amount))}</td>
      </tr>`
    ),
  ].join("");

  const html = `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>Hóa đơn ${escapeHtml(detail.room.roomCode)} - ${escapeHtml(formatBillingMonth(detail.billingMonth))}</title>
  <style>
    body { font-family: Arial, Helvetica, sans-serif; color: #0f172a; margin: 28px; font-size: 13px; line-height: 1.5; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #1e293b; padding-bottom: 12px; margin-bottom: 16px; }
    .title { font-size: 20px; font-weight: 700; margin: 0; color: #1d4ed8; }
    .meta { display: grid; grid-template-columns: 1fr 1fr; gap: 6px 24px; margin-bottom: 18px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; }
    th, td { border: 1px solid #cbd5e1; padding: 8px 10px; }
    th { background: #f1f5f9; text-align: left; font-size: 12px; text-transform: uppercase; }
    .total { font-size: 15px; font-weight: 700; background: #eff6ff; }
    .footer { margin-top: 28px; display: flex; justify-content: space-between; font-size: 12px; color: #475569; }
    @page { size: A4; margin: 0; }
    @media print { body { margin: 0; padding: 18mm; } }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <p class="title">PHIẾU BÁO TIỀN PHÒNG</p>
      <div>Cơ sở: <strong>${escapeHtml(detail.room.propertyName)}</strong></div>
    </div>
    <div style="text-align:right">
      <div>Kỳ: <strong>${escapeHtml(formatBillingMonth(detail.billingMonth))}</strong></div>
      <div>Trạng thái: <strong>${escapeHtml(STATUS_TEXT[detail.status] ?? detail.status)}</strong></div>
    </div>
  </div>

  <div class="meta">
    <div>Phòng: <strong>${escapeHtml(detail.room.roomCode)}</strong></div>
    <div>Ngày lập: <strong>${escapeHtml(formatDate(detail.issueDate))}</strong></div>
    <div>Khách thuê: <strong>${escapeHtml(detail.renter.fullName)}</strong></div>
    <div>Hạn thanh toán: <strong>${escapeHtml(formatDate(detail.dueDate))}</strong></div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Khoản mục</th>
        <th style="text-align:right">Số lượng</th>
        <th style="text-align:right">Thành tiền</th>
      </tr>
    </thead>
    <tbody>
      ${lineRows}
      <tr class="total">
        <td colspan="2" style="text-align:right">TỔNG CỘNG THANH TOÁN</td>
        <td style="text-align:right">${escapeHtml(formatCurrency(detail.totalAmount))}</td>
      </tr>
    </tbody>
  </table>

  <div class="footer">
    <div>Cảm ơn quý khách đã thanh toán đúng hạn.</div>
    <div>Xuất từ Hệ thống Quản lý Nhà trọ SaaS</div>
  </div>
</body>
</html>`;

  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.right = "0";
  iframe.style.bottom = "0";
  iframe.style.width = "0";
  iframe.style.height = "0";
  iframe.style.border = "0";
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument || iframe.contentWindow?.document;
  if (!doc) {
    document.body.removeChild(iframe);
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (iframe.parentNode) document.body.removeChild(iframe);
    }, 1000);
  }, 150);
}
