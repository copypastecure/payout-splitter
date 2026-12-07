/**
 * Minimal, dependency-free RFC-4180 CSV parser and serializer.
 * Handles UTF-8 BOM, CRLF/LF line endings, quoted fields, commas in quotes,
 * and escaped double quotes ("").
 */

export interface ParsedCsvTable {
  headers: string[];
  rows: Record<string, string>[];
}

export function parseCsvMatrix(raw: string): string[][] {
  const input = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (input[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Filter trailing blank lines
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

export function parseCsvTable(raw: string): ParsedCsvTable {
  const matrix = parseCsvMatrix(raw);
  if (matrix.length === 0) {
    return { headers: [], rows: [] };
  }

  const headers = matrix[0].map((h) => h.trim());
  const rows: Record<string, string>[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const line = matrix[i];
    const obj: Record<string, string> = {};
    for (let j = 0; j < headers.length; j++) {
      obj[headers[j]] = (line[j] ?? '').trim();
    }
    rows.push(obj);
  }

  return { headers, rows };
}

export function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function stringifyCsv(headers: string[], rows: string[][]): string {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((r) => r.map(escapeCsvCell).join(',')),
  ];
  return lines.join('\n');
}
