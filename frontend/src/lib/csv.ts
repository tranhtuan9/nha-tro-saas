/**
 * Tạo và tải file CSV chuẩn UTF-8 BOM để Microsoft Excel mở tiếng Việt không lỗi font.
 */
export function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>
): void {
  const escapeCell = (value: string | number | null | undefined): string => {
    const str = value === null || value === undefined ? "" : String(value);
    if (/[",\r\n;]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [headers.map(escapeCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCell).join(","));
  }

  const bom = "\uFEFF";
  const blob = new Blob([bom + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

/**
 * Đọc nội dung CSV (tự nhận diện dấu phẩy ',' hoặc chấm phẩy ';' từ Excel).
 */
export function parseCsv(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "").trim();
  if (!text) return [];

  const firstLine = text.split(/\r?\n/)[0] ?? "";
  const delimiter = firstLine.includes(";") && !firstLine.includes(",") ? ";" : ",";

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentCell += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
    } else if (char === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = "";
    } else if (char === "\r" && next === "\n") {
      currentRow.push(currentCell.trim());
      rows.push(currentRow);
      currentRow = [];
      currentCell = "";
      i += 1;
    } else if (char === "\n" || char === "\r") {
      currentRow.push(currentCell.trim());
      rows.push(currentRow);
      currentRow = [];
      currentCell = "";
    } else {
      currentCell += char;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    rows.push(currentRow);
  }

  return rows.filter((row) => row.some((cell) => cell !== ""));
}

/**
 * Đọc cả file .xls (HTML table) lẫn .csv thành mảng 2 chiều.
 */
export function parseSpreadsheet(rawText: string): string[][] {
  if (/<table[\s>]/i.test(rawText) && typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(rawText, "text/html");
    const trs = Array.from(doc.querySelectorAll("table tr"));
    return trs
      .map((tr) =>
        Array.from(tr.querySelectorAll("th, td")).map((cell) =>
          (cell.textContent ?? "").replace(/\s+/g, " ").trim()
        )
      )
      .filter((row) => row.some((cell) => cell !== ""));
  }
  return parseCsv(rawText);
}

export interface ExcelColumn {
  header: string;
  align?: "left" | "center" | "right";
  format?: "text" | "currency";
  widthPx?: number;
}

function escapeXmlHtml(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Xuất file Excel (.xls) có tiêu đề, viền bảng, màu header, căn cột,
 * định dạng tiền tệ (#,##0) và giữ nguyên text (tránh Excel tự đổi 12/2026 -> Dec-26).
 */
export function downloadStyledExcel(input: {
  filename: string;
  title: string;
  subtitle?: string;
  columns: ExcelColumn[];
  rows: Array<Array<string | number | null | undefined>>;
  summaryRow?: Array<string | number | null | undefined>;
}): void {
  const { filename, title, subtitle, columns, rows, summaryRow } = input;
  const colSpan = columns.length;

  const colgroup = columns
    .map((col) => `<col style="width:${col.widthPx ?? 120}px" />`)
    .join("");

  const headerCells = columns
    .map(
      (col) =>
        `<th style="background:#1e40af;color:#ffffff;font-weight:700;padding:8px 10px;border:1px solid #cbd5e1;text-align:${col.align ?? "left"};white-space:nowrap;">${escapeXmlHtml(col.header)}</th>`
    )
    .join("");

  const bodyRows = rows
    .map((row, rowIdx) => {
      const bg = rowIdx % 2 === 1 ? "#f8fafc" : "#ffffff";
      const cells = row
        .map((cell, colIdx) => {
          const col = columns[colIdx];
          const align = col?.align ?? "left";
          const isCurrency = col?.format === "currency";
          const numFmt = isCurrency
            ? "mso-number-format:'\\#\\,\\#\\#0';"
            : "mso-number-format:'\\@';";
          const displayVal = isCurrency && cell !== "" && cell !== null && cell !== undefined
            ? Number(cell)
            : cell;
          return `<td style="background:${bg};padding:6px 10px;border:1px solid #cbd5e1;text-align:${align};${numFmt}">${escapeXmlHtml(displayVal)}</td>`;
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");

  const summaryHtml = summaryRow
    ? `<tr>${summaryRow
        .map((cell, colIdx) => {
          const col = columns[colIdx];
          const align = col?.align ?? "left";
          const isCurrency = col?.format === "currency" && cell !== "" && cell !== null && cell !== undefined;
          const numFmt = isCurrency ? "mso-number-format:'\\#\\,\\#\\#0';" : "";
          const displayVal = isCurrency ? Number(cell) : cell;
          return `<td style="background:#eff6ff;font-weight:700;color:#1e3a8a;padding:8px 10px;border:1px solid #93c5fd;text-align:${align};${numFmt}">${escapeXmlHtml(displayVal)}</td>`;
        })
        .join("")}</tr>`
    : "";

  const html = `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office"
      xmlns:x="urn:schemas-microsoft-com:office:excel"
      xmlns="http://www.w3.org/TR/REC-html40">
<head>
  <meta charset="UTF-8" />
  <!--[if gte mso 9]><xml>
    <x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet>
      <x:Name>BaoCao</x:Name>
      <x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions>
    </x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook>
  </xml><![endif]-->
  <style>
    body { font-family: Calibri, Arial, sans-serif; font-size: 11pt; }
    table { border-collapse: collapse; }
  </style>
</head>
<body>
  <table>
    <colgroup>${colgroup}</colgroup>
    <tr>
      <td colspan="${colSpan}" style="font-size:14pt;font-weight:700;color:#1e3a8a;padding:8px 10px;text-align:left;">
        ${escapeXmlHtml(title)}
      </td>
    </tr>
    ${
      subtitle
        ? `<tr><td colspan="${colSpan}" style="font-size:10pt;color:#475569;padding:2px 10px 10px 10px;text-align:left;">${escapeXmlHtml(subtitle)}</td></tr>`
        : ""
    }
    <tr>${headerCells}</tr>
    ${bodyRows}
    ${summaryHtml}
  </table>
</body>
</html>`;

  const blob = new Blob(["\uFEFF" + html], {
    type: "application/vnd.ms-excel;charset=utf-8;",
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.endsWith(".xls") ? filename : `${filename}.xls`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
