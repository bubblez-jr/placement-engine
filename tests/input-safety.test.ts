import { describe, expect, it } from 'vitest'
import { parsePropertiesCsv, parseSuppliersCsv, propertiesToCsv, suppliersToCsv } from '../src/data/csv'
import { seedProperties, SUPPLIERS } from '../src/data/properties'
import { csvField, encodingProblem, splitCsvLine, unguardCell } from '../src/engine/csvLine'
import { parseLhaCsv } from '../src/engine/subsidyTable'

// D.1 input handling: files a spreadsheet opens cannot carry a formula, files
// in the wrong encoding are refused rather than garbled, and an export still
// imports unchanged.

const NOW = '2026-12-04T10:00:00.000Z'

describe('spreadsheet formula injection', () => {
  it('text starting with =, +, -, @, a tab or a carriage return is written as text; numbers stay numbers', () => {
    for (const bad of ['=HYPERLINK("http://evil.example","x")', '+1+1', '-2+3', '@SUM(A1)', '\tcmd', '\r=1'])
      expect(csvField(bad).replace(/^"/, ''), bad).toMatch(/^'/)
    expect(csvField(-0.1234)).toBe('-0.1234')
    expect(csvField('Flat 2, 10 High Street')).toBe('"Flat 2, 10 High Street"')
    expect(csvField('He said "no"')).toBe('"He said ""no"""')
    expect(csvField(null)).toBe('')
  })

  it('a property export with a hostile label imports back exactly as it was', () => {
    const [p] = seedProperties('2026-12-04', NOW)
    const hostile = { ...p, label: '=HYPERLINK("http://evil.example","Click")', address: '-1 Minus Road, London (synthetic)' }
    const text = propertiesToCsv([hostile])
    const row = text.split('\n')[1]
    expect(row).not.toMatch(/(^|,)"?=/)
    expect(row).toContain(`"'=HYPERLINK(""http://evil.example"",""Click"")"`)
    const back = parsePropertiesCsv(text, NOW, 'Test')
    expect(back.errors).toEqual([])
    expect(back.properties[0].label).toBe(hostile.label)
    expect(back.properties[0].address).toBe(hostile.address)
    expect(back.properties[0].location.lng).toBe(p.location.lng)
  })

  it('suppliers too', () => {
    const text = suppliersToCsv([{ ...SUPPLIERS[0], name: '@cmd|"/c calc"!A0' }])
    expect(text.split('\n')[1]).toContain(`'@cmd`)
    expect(parseSuppliersCsv(text).suppliers[0].name).toBe('@cmd|"/c calc"!A0')
  })

  it('an apostrophe is only taken off where this product put it', () => {
    expect(unguardCell("'=1")).toBe('=1')
    expect(unguardCell("O'Brien")).toBe("O'Brien")
    expect(unguardCell("'quoted'")).toBe("'quoted'")
    expect(splitCsvLine(`a,"'=b",'c'`)).toEqual(['a', '=b', "'c'"])
  })
})

describe('odd encodings', () => {
  // A spreadsheet saved as Windows-1252 and read as UTF-8: "Café" becomes "Caf�".
  const garbled = 'Caf�'
  it('a file not saved as UTF-8 is refused, with what to do, for properties, suppliers and the subsidy table', () => {
    const [p] = seedProperties('2026-12-04', NOW)
    const props = propertiesToCsv([{ ...p, label: garbled }])
    expect(parsePropertiesCsv(props, NOW, 'Test').errors[0]).toMatch(/not saved as UTF-8/)
    expect(parseSuppliersCsv(`id,name,approved\nS1,${garbled},yes`).errors[0]).toMatch(/CSV UTF-8/)
    expect(parseLhaCsv(`brma,1_bed,2_bed,3_bed,4_bed\n${garbled},1,2,3,4`).errors[0]).toMatch(/not saved as UTF-8/)
    expect(encodingProblem('Café, naïve, Łódź')).toBeNull()
  })

  it('a UTF-16 file, a spreadsheet saved as .xlsx and a PDF are not taken for CSV', () => {
    expect(parsePropertiesCsv('﻿i\u0000d\u0000', NOW, 'Test').errors[0]).toMatch(/does not look like a CSV file/)
    expect(parsePropertiesCsv('PK\u0003\u0004 workbook', NOW, 'Test').errors[0]).toMatch(/does not look like a CSV file/)
    expect(parseSuppliersCsv('%PDF-1.7').errors[0]).toMatch(/does not look like a CSV file/)
  })

  it('a file far too large is refused before it is read row by row', () => {
    expect(parsePropertiesCsv('x'.repeat(3_000_001), NOW, 'Test').errors[0]).toMatch(/too large/)
    expect(parseSuppliersCsv('x'.repeat(200_001)).errors[0]).toMatch(/too large/)
  })
})
