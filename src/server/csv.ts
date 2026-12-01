import { parse } from 'csv-parse/sync';
import { UserError } from './normalize.ts';
import { msg } from '../shared/i18n/core.ts';

export const MAX_ROWS = 5000;
const FORMULA = /^[=+\-@\t\r]/;

/** Spreadsheets run cells that start like a formula; a leading apostrophe stops that. */
export const neutralize = (value: string): string => (FORMULA.test(value) ? `'${value}` : value);
const restore = (value: string): string => (value.startsWith("'") && FORMULA.test(value.slice(1)) ? value.slice(1) : value);

export interface Table {
  headers: string[];
  /** `line` is the row number as a spreadsheet shows it (the header is row 1). */
  rows: Array<{ line: number; values: string[] }>;
}

export function readCsv(text: string): Table {
  let records: string[][];
  try {
    records = parse(text, { bom: true, relax_column_count: true, skip_empty_lines: false }) as string[][];
  } catch (error) {
    throw new UserError(msg('The CSV file could not be read: {message}', { message: (error as Error).message }));
  }
  const headers = (records.shift() ?? []).map((h) => h.trim());
  if (!headers.some(Boolean)) throw new UserError(msg('The first row of the CSV must name the columns.'));
  const rows = records
    .map((values, i) => ({ line: i + 2, values: values.map((v) => restore(v.trim())) }))
    .filter((r) => r.values.some(Boolean));
  if (rows.length > MAX_ROWS) throw new UserError(msg('A file can have at most {MAX_ROWS} rows.', { MAX_ROWS: MAX_ROWS }));
  return { headers, rows };
}

export function writeCsv(rows: string[][]): string {
  const cell = (v: string) => {
    const safe = neutralize(v);
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
