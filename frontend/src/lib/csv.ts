import { downloadStyledXlsx, readXlsxRows, type ExcelColumn } from "./xlsx";

export type { ExcelColumn };
export { downloadStyledXlsx as downloadStyledExcel };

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
 * Đọc cả file .xlsx (OOXML), .xls (HTML table) và .csv thành mảng 2 chiều.
 */
export async function parseSpreadsheetFile(file: File): Promise<string[][]> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    return readXlsxRows(await file.arrayBuffer());
  }
  const rawText = await file.text();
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
