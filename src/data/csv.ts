import type { ComplianceItem, Property, Supplier, UnitType } from '../engine/types'
import { splitCsvLine as splitLine } from '../engine/csvLine'
import { MAX_UNITS, unitsOf } from '../engine/occupancy'
import { isRealDate } from '../engine/validate'

// CSV import for the council's own stock or an export from its booking
// platform. One row per property description, keyed on its id; `units` says
// how many identical rooms or flats it stands for (blank means one).
// Certificates are given as expiry dates; a blank date means "no record".

export const CSV_COLUMNS = [
  'id',
  'uprn',
  'label',
  'address',
  'postcode',
  'lat',
  'lng',
  'district',
  'brma',
  'in_london',
  'supplier_id',
  'unit_type',
  'bedrooms',
  'max_occupants',
  'units',
  'floor',
  'lift',
  'step_free',
  'wheelchair',
  'adapted_bathroom',
  'reserved_accessible',
  'pets_allowed',
  'has_gas',
  'is_hmo',
  'grade',
  'nightly',
  'household_weekly',
  'available_from',
  'available_until',
  'gas_expires',
  'eicr_expires',
  'epc_band',
  'inspected',
] as const

export const REQUIRED_COLUMNS = ['id', 'label', 'lat', 'lng', 'district', 'brma', 'bedrooms', 'nightly', 'available_from'] as const

/** The largest file the import reads: far more than any council's list, small enough to check in the browser. */
export const MAX_IMPORT_ROWS = 5000
export const MAX_IMPORT_CHARS = 2_000_000

const UNIT_TYPES: UnitType[] = ['self_contained_nightly', 'psl', 'council_hostel', 'annex_shared', 'bnb']

const YES = /^(y|yes|true|1)$/i
const NO = /^(n|no|false|0)$/i

export interface CsvResult {
  properties: Property[]
  /** Problems that stop the import, each with its row number */
  errors: string[]
  /** Things to check that do not stop it (a certificate already expired) */
  warnings: string[]
}

/**
 * Read a property list. Every row is checked and every problem reported with
 * its row number; the caller refuses the whole file if there is any error, so
 * a half-read file never replaces the inventory. Pure: who confirmed and when
 * are passed in.
 */
export function parsePropertiesCsv(text: string, nowIso: string, confirmedBy: string): CsvResult {
  const none = (msg: string): CsvResult => ({ properties: [], errors: [msg], warnings: [] })
  if (text.length > MAX_IMPORT_CHARS)
    return none(
      `The file is too large (${Math.round(text.length / 1000)} KB). Import at most ${MAX_IMPORT_ROWS} properties, about ${MAX_IMPORT_CHARS / 1_000_000} MB, at a time.`,
    )
  if (/[\u0000-\u0008\u000E-\u001F]/.test(text) || text.startsWith('PK') || text.startsWith('%PDF'))
    return none('This does not look like a CSV file. Save the spreadsheet as CSV (comma separated values) and try again.')
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0)
  if (lines.length < 2) return none('The file needs a header row and at least one property.')
  if (lines.length - 1 > MAX_IMPORT_ROWS) return none(`The file has ${lines.length - 1} rows. Import at most ${MAX_IMPORT_ROWS} properties at a time.`)
  const header = splitLine(lines[0].replace(/^\uFEFF/, '')).map(h => h.toLowerCase())
  if (header.length < 2) return none('This does not look like a CSV file: the header row has no commas. Save the spreadsheet as CSV (comma separated values).')
  const missing = REQUIRED_COLUMNS.filter(c => !header.includes(c))
  if (missing.length) return none(`Missing columns: ${missing.join(', ')}.`)
  const dupCols = header.filter((h, i) => h && header.indexOf(h) !== i)
  if (dupCols.length) return none(`Columns that appear twice: ${[...new Set(dupCols)].join(', ')}.`)
  const unknown = header.filter(h => h && !(CSV_COLUMNS as readonly string[]).includes(h))

  const properties: Property[] = []
  const errors: string[] = []
  const warnings: string[] = unknown.length ? [`Columns not used: ${unknown.join(', ')}.`] : []
  const firstRowOf = new Map<string, number>()
  const today = nowIso.slice(0, 10)
  lines.slice(1).forEach((line, idx) => {
    const cells = splitLine(line)
    const get = (c: string) => (header.includes(c) ? (cells[header.indexOf(c)] ?? '') : '')
    const rowNo = idx + 2
    const problems: string[] = []
    const num = (c: string, label: string, ok: (n: number) => boolean, rule: string, required = false): number | undefined => {
      const v = get(c)
      if (v === '') {
        if (required) problems.push(`${label} is blank`)
        return undefined
      }
      const n = Number(v)
      if (!Number.isFinite(n) || !ok(n)) {
        problems.push(`${label} must be ${rule} (it says "${v}")`)
        return undefined
      }
      return n
    }
    const bool = (c: string, label: string, dflt: boolean): boolean => {
      const v = get(c)
      if (v === '') return dflt
      if (YES.test(v)) return true
      if (NO.test(v)) return false
      problems.push(`${label} must be yes or no (it says "${v}")`)
      return dflt
    }
    const date = (c: string, label: string, required = false): string | undefined => {
      const v = get(c)
      if (v === '') {
        if (required) problems.push(`${label} is blank`)
        return undefined
      }
      if (!isRealDate(v)) {
        problems.push(`${label} must be a real date as YYYY-MM-DD (it says "${v}")`)
        return undefined
      }
      return v
    }
    const whole = (n: number) => Number.isInteger(n)
    const id = get('id')
    if (!id) problems.push('id is blank')
    else if (firstRowOf.has(id)) problems.push(`id ${id} is already used in row ${firstRowOf.get(id)}`)
    else firstRowOf.set(id, rowNo)
    if (!get('label')) problems.push('label is blank')
    if (!get('district')) problems.push('district is blank')
    if (!get('brma')) problems.push('brma is blank')
    const lat = num('lat', 'lat', n => Math.abs(n) <= 90, 'a latitude between -90 and 90', true)
    const lng = num('lng', 'lng', n => Math.abs(n) <= 180, 'a longitude between -180 and 180', true)
    const bedrooms = num('bedrooms', 'bedrooms', n => whole(n) && n >= 0 && n <= 10, 'a whole number from 0 to 10', true)
    const maxOcc = num('max_occupants', 'max_occupants', n => whole(n) && n >= 1 && n <= 30, 'a whole number from 1 to 30')
    const units = num('units', 'units', n => whole(n) && n >= 1 && n <= MAX_UNITS, `a whole number from 1 to ${MAX_UNITS}`)
    const floor = num('floor', 'floor', n => whole(n) && n >= -2 && n <= 100, 'a whole number from -2 to 100')
    const nightly = num('nightly', 'nightly charge', n => n > 0 && n <= 2000, 'more than £0 and at most £2,000', true)
    const weekly = num('household_weekly', 'household_weekly', n => n >= 0 && n <= 2000, 'from £0 to £2,000')
    const unitType = (get('unit_type') || 'self_contained_nightly') as UnitType
    if (!UNIT_TYPES.includes(unitType)) problems.push(`unit_type must be one of ${UNIT_TYPES.join(', ')} (it says "${get('unit_type')}")`)
    const from = date('available_from', 'available_from', true)
    const until = date('available_until', 'available_until')
    if (from && until && until <= from) problems.push('available_until must be after available_from')
    const gas = date('gas_expires', 'gas_expires')
    const eicr = date('eicr_expires', 'eicr_expires')
    const epc = get('epc_band').toUpperCase()
    if (epc && !/^[A-G]$/.test(epc)) problems.push(`epc_band must be a letter from A to G (it says "${get('epc_band')}")`)
    const grade = get('grade').toUpperCase()
    if (grade && !['A', 'B', 'C'].includes(grade)) problems.push(`grade must be A, B or C, or blank (it says "${get('grade')}")`)
    const isHmo = bool('is_hmo', 'is_hmo', false)
    const flags = {
      inLondon: bool('in_london', 'in_london', true),
      lift: bool('lift', 'lift', false),
      stepFree: bool('step_free', 'step_free', false),
      wheelchair: bool('wheelchair', 'wheelchair', false),
      adapted: bool('adapted_bathroom', 'adapted_bathroom', false),
      reserved: bool('reserved_accessible', 'reserved_accessible', false),
      pets: bool('pets_allowed', 'pets_allowed', false),
      gas: bool('has_gas', 'has_gas', unitType !== 'bnb'),
      inspected: bool('inspected', 'inspected', false),
    }
    if (problems.length) {
      errors.push(`Row ${rowNo}${id ? ` (${id})` : ''}: ${problems.join('; ')}.`)
      return
    }
    if (gas && gas < today)
      warnings.push(`Row ${rowNo} (${id}): the gas safety certificate expired on ${gas}. The property is ruled out of searches until it is renewed.`)
    if (eicr && eicr < today)
      warnings.push(`Row ${rowNo} (${id}): the electrical certificate expired on ${eicr}. The property is ruled out of searches until it is renewed.`)
    const compliance: ComplianceItem[] = []
    if (gas) compliance.push({ type: 'gas_safety', expires: gas, evidenceRef: `GS-${id}` })
    if (eicr) compliance.push({ type: 'eicr', expires: eicr, evidenceRef: `EICR-${id}` })
    if (epc) compliance.push({ type: 'epc', rating: epc, evidenceRef: `EPC-${id}` })
    compliance.push({ type: 'smoke_co_alarms', evidenceRef: `ALM-${id}` })
    if (isHmo || unitType === 'bnb' || unitType === 'annex_shared') compliance.push({ type: 'fire_risk', evidenceRef: `FRA-${id}` })
    if (isHmo) compliance.push({ type: 'hmo_licence', evidenceRef: `HMO-${id}` })
    if (flags.inspected) compliance.push({ type: 'inspection', evidenceRef: `INSP-${id}` })
    properties.push({
      id,
      uprn: get('uprn') || id,
      label: get('label'),
      address: get('address') || get('label'),
      postcode: get('postcode'),
      location: { lat: lat!, lng: lng! },
      district: get('district'),
      brma: get('brma'),
      inLondon: flags.inLondon,
      supplierId: get('supplier_id') || 'SUP-NL',
      unitType,
      selfContained: unitType !== 'bnb' && unitType !== 'annex_shared',
      bedrooms: bedrooms!,
      maxOccupants: maxOcc ?? Math.max(1, bedrooms! * 2),
      ...(units !== undefined && units !== 1 ? { units } : {}),
      floor: floor ?? 0,
      lift: flags.lift,
      stepFree: flags.stepFree,
      wheelchairAccessible: flags.wheelchair,
      adaptedBathroom: flags.adapted,
      ...(flags.reserved ? { reservedForAccessNeeds: true } : {}),
      petsAllowed: flags.pets,
      hasGas: flags.gas,
      isHmo,
      inspectionGrade: grade === 'A' || grade === 'B' || grade === 'C' ? grade : undefined,
      nightlyCharge: nightly!,
      householdChargeWeekly: weekly ?? 0,
      availableFrom: from!,
      availableUntil: until,
      availabilityConfirmedAt: nowIso,
      availabilityConfirmedBy: confirmedBy,
      compliance,
    })
  })
  return { properties, errors, warnings }
}

export function propertiesToCsv(props: Property[]): string {
  const esc = (v: unknown) => {
    const s = v === undefined || v === null ? '' : String(v)
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  const exp = (p: Property, t: string) => p.compliance.find(c => c.type === t)?.expires ?? ''
  const rows = props.map(p =>
    [
      p.id,
      p.uprn,
      p.label,
      p.address,
      p.postcode,
      p.location.lat,
      p.location.lng,
      p.district,
      p.brma,
      p.inLondon ? 'yes' : 'no',
      p.supplierId,
      p.unitType,
      p.bedrooms,
      p.maxOccupants,
      unitsOf(p),
      p.floor,
      p.lift ? 'yes' : 'no',
      p.stepFree ? 'yes' : 'no',
      p.wheelchairAccessible ? 'yes' : 'no',
      p.adaptedBathroom ? 'yes' : 'no',
      p.reservedForAccessNeeds ? 'yes' : 'no',
      p.petsAllowed ? 'yes' : 'no',
      p.hasGas ? 'yes' : 'no',
      p.isHmo ? 'yes' : 'no',
      p.inspectionGrade ?? '',
      p.nightlyCharge,
      p.householdChargeWeekly,
      p.availableFrom,
      p.availableUntil ?? '',
      exp(p, 'gas_safety'),
      exp(p, 'eicr'),
      p.compliance.find(c => c.type === 'epc')?.rating ?? '',
      p.compliance.some(c => c.type === 'inspection') ? 'yes' : 'no',
    ]
      .map(esc)
      .join(','),
  )
  return [CSV_COLUMNS.join(','), ...rows].join('\n')
}

// ---------- Suppliers ----------

export const SUPPLIER_COLUMNS = ['id', 'name', 'approved'] as const
export const MAX_SUPPLIER_ROWS = 500

export interface SupplierCsvResult {
  suppliers: Supplier[]
  errors: string[]
  warnings: string[]
}

/**
 * Read a supplier list: id, name, approved (yes/no: on the council's DPS or
 * framework). Every row is checked; the caller refuses the whole file on any
 * error. Pure.
 */
export function parseSuppliersCsv(text: string): SupplierCsvResult {
  const none = (msg: string): SupplierCsvResult => ({ suppliers: [], errors: [msg], warnings: [] })
  if (text.length > 200_000)
    return none(`The file is too large (${Math.round(text.length / 1000)} KB). Import at most ${MAX_SUPPLIER_ROWS} suppliers at a time.`)
  if (/[\u0000-\u0008\u000E-\u001F]/.test(text) || text.startsWith('PK') || text.startsWith('%PDF'))
    return none('This does not look like a CSV file. Save the spreadsheet as CSV (comma separated values) and try again.')
  const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0)
  if (lines.length < 2) return none('The file needs a header row and at least one supplier.')
  if (lines.length - 1 > MAX_SUPPLIER_ROWS) return none(`The file has ${lines.length - 1} rows. Import at most ${MAX_SUPPLIER_ROWS} suppliers at a time.`)
  const header = splitLine(lines[0].replace(/^﻿/, '')).map(h => h.toLowerCase())
  const missing = SUPPLIER_COLUMNS.filter(c => !header.includes(c))
  if (missing.length) return none(`Missing columns: ${missing.join(', ')}.`)
  const suppliers: Supplier[] = []
  const errors: string[] = []
  const unknown = header.filter(h => h && !(SUPPLIER_COLUMNS as readonly string[]).includes(h))
  const warnings: string[] = unknown.length ? [`Columns not used: ${unknown.join(', ')}.`] : []
  const seen = new Map<string, number>()
  lines.slice(1).forEach((line, idx) => {
    const cells = splitLine(line)
    const get = (c: string) => (cells[header.indexOf(c)] ?? '').trim()
    const rowNo = idx + 2
    const problems: string[] = []
    const id = get('id')
    const name = get('name')
    const approved = get('approved').toLowerCase()
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(id)) problems.push(`id must be letters, digits, dots, dashes or underscores, at most 40 (it says "${id}")`)
    else if (seen.has(id)) problems.push(`id ${id} is also on row ${seen.get(id)}`)
    if (name.length < 2 || name.length > 200) problems.push('name must be 2 to 200 characters')
    if (!['yes', 'no'].includes(approved)) problems.push(`approved must be yes or no (it says "${get('approved')}")`)
    if (id) seen.set(id, seen.get(id) ?? rowNo)
    if (problems.length) errors.push(`Row ${rowNo}${id ? ` (${id})` : ''}: ${problems.join('; ')}.`)
    else suppliers.push({ id, name, approved: approved === 'yes' })
  })
  return { suppliers, errors, warnings }
}

export function suppliersToCsv(suppliers: Supplier[]): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s)
  return [SUPPLIER_COLUMNS.join(','), ...suppliers.map(s => [q(s.id), q(s.name), s.approved ? 'yes' : 'no'].join(','))].join('\n')
}
