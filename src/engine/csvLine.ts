// One CSV line into trimmed cells: commas, double quotes and doubled quotes inside quotes.
export function splitCsvLine(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"'
        i++
      } else if (ch === '"') q = false
      else cur += ch
    } else if (ch === '"') q = true
    else if (ch === ',') {
      out.push(cur)
      cur = ''
    } else cur += ch
  }
  out.push(cur)
  return out.map(s => unguardCell(s.trim()))
}

/** A text value a spreadsheet would read as a formula (or a command) if a cell starts with it. */
const FORMULA_START = /^[=+\-@\t\r]/

/**
 * One value as a CSV cell for a file a spreadsheet may open. Text that a
 * spreadsheet would run as a formula (starting =, +, -, @, a tab or a carriage
 * return) is written with a leading apostrophe, so it shows as text; numbers
 * are written as they are (a negative longitude stays a number). Quoted when
 * it holds a comma, a quote or a line break.
 */
export function csvField(v: unknown): string {
  const s = v === undefined || v === null ? '' : String(v)
  const safe = typeof v === 'string' && FORMULA_START.test(s) ? `'${s}` : s
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

/** Reading back a file this product wrote: the apostrophe csvField added is taken off again, so an export imports unchanged. */
export function unguardCell(cell: string): string {
  return cell.length > 1 && cell[0] === "'" && FORMULA_START.test(cell.slice(1)) ? cell.slice(1) : cell
}

/**
 * Text that did not decode as UTF-8 (a file saved in another encoding, read
 * as UTF-8, shows U+FFFD where the characters were): refused rather than
 * imported with names quietly garbled. Null if the text is fine.
 */
export function encodingProblem(text: string): string | null {
  return text.includes('\uFFFD')
    ? 'Some characters in this file could not be read: it is not saved as UTF-8. In the spreadsheet, save it as "CSV UTF-8 (comma delimited)" and try again.'
    : null
}
