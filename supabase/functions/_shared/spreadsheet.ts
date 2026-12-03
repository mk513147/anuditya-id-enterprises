/**
 * Server-side check that a school spreadsheet really is the kind of file its extension names. The file is never opened
 * or evaluated (spreadsheets stay untrusted and are reviewed by the administrator); this only refuses renamed files,
 * other formats (images, HTML, executables, archives that are not workbooks) and macro-enabled workbooks.
 */
export type SpreadsheetExt = 'xlsx' | 'xls' | 'csv'
export const SPREADSHEET_MAX_BYTES = 10 * 1024 * 1024
export const SPREADSHEET_MIME: Record<SpreadsheetExt, string> = {
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  csv: 'text/csv',
}

const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v)
const includes = (hay: Uint8Array, needle: string) => {
  const n = new TextEncoder().encode(needle)
  outer: for (let i = 0; i + n.length <= hay.length; i++) {
    for (let j = 0; j < n.length; j++) if (hay[i + j] !== n[j]) continue outer
    return true
  }
  return false
}

export function extensionOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

export function checkSpreadsheet(name: string, b: Uint8Array): { ok: true; ext: SpreadsheetExt } | { ok: false; message: string } {
  const ext = extensionOf(name)
  if (ext !== 'xlsx' && ext !== 'xls' && ext !== 'csv') return { ok: false, message: 'Unsupported file type.' }
  if (b.length === 0) return { ok: false, message: 'This file is empty. Please choose another file.' }
  if (b.length > SPREADSHEET_MAX_BYTES) return { ok: false, message: 'File is too large. Maximum size is 10 MB.' }
  if (ext === 'xlsx') {
    // An Office Open XML workbook: a ZIP package with a content-types part and a workbook part, and no VBA project.
    if (!startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || !includes(b, '[Content_Types].xml') || !includes(b, 'xl/workbook')) {
      return { ok: false, message: 'This file is not a real .xlsx workbook. Please save it from Excel as .xlsx or .csv and try again.' }
    }
    if (includes(b, 'vbaProject.bin')) return { ok: false, message: 'Workbooks with macros are not accepted. Please save it as a plain .xlsx or .csv file.' }
  }
  if (ext === 'xls' && !startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])) {
    return { ok: false, message: 'This file is not a real .xls workbook. Please save it from Excel as .xlsx or .csv and try again.' }
  }
  if (ext === 'csv') {
    if (b.includes(0)) return { ok: false, message: 'This .csv file contains binary data. Please export it again as a plain CSV file.' }
    const head = new TextDecoder('utf-8', { fatal: false }).decode(b.subarray(0, 1024)).trimStart().toLowerCase()
    if (head.startsWith('<') || head.startsWith('%pdf') || head.startsWith('mz')) return { ok: false, message: 'This file is not a CSV file. Please export it again as a plain CSV file.' }
  }
  return { ok: true, ext }
}
