export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (char === '"' && next === '"') {
        value += '"';
        i += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        value += char;
      }
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ",") {
      row.push(value.trim());
      value = "";
      continue;
    }
    if (char === "\n") {
      row.push(value.trim());
      rows.push(row);
      row = [];
      value = "";
      continue;
    }
    if (char === "\r") continue;
    value += char;
  }

  row.push(value.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

export function toCsv(rows: Array<Record<string, string | number | null | undefined>>) {
  if (rows.length === 0) return "";
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(
      headers
        .map((header) => {
          const raw = row[header] == null ? "" : String(row[header]);
          const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(raw) ? `'${raw}` : raw;
          const escaped = safe.replaceAll('"', '""');
          return `"${escaped}"`;
        })
        .join(","),
    );
  }
  return lines.join("\n");
}

export function downloadHrmsCsv(filename: string, rows: Array<Record<string, string | number | null>>) {
  const safeRows = rows.map(row => Object.fromEntries(Object.entries(row).map(([key, value]) => [
    key,
    typeof value === "string" && /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value,
  ])));
  const url = URL.createObjectURL(new Blob([toCsv(safeRows)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
