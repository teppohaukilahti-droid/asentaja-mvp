// Tililappu täytetään oikeaan pohjaan. Vapaan urakan raha katosi ennen summasta,
// koska hinta jäi pohjan hinnastohaun varaan (#N/A). Nämä testit vartioivat sitä.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ExcelJS from 'exceljs'
import { exportTililappuHeikkinen } from '../tililappuExport'

const pohja = readFileSync(resolve(process.cwd(), 'public/tililappu-pohja.xlsx'))

beforeEach(() => {
  vi.stubGlobal('fetch', async () => new Response(new Uint8Array(pohja)))
})

const kirjaus = (o: Record<string, unknown>) => ({
  entry_type: 'urakka', amount: null, hours: null, unit_price: null, description: null,
  entry_date: '2026-12-28', hour_category: null, worksite_id: 'w1', tes_codes: null,
  worksites: { name: 'Valo', client_company: 'Kivi Oy' }, ...o,
})
const vapaa = (nimi: string, amount: number, unit_price: number | null, muut = {}) =>
  kirjaus({ entry_type: 'vapaa-urakka', description: nimi, amount, unit_price, ...muut })

async function tee(kirjaukset: unknown[]) {
  const lappu = await exportTililappuHeikkinen(
    kirjaukset as never, { nimi: 'Testi Asentaja', henkilonumero: '1', tuntipalkka: 20 }, '2026-12-21', '2027-01-03')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await lappu.blob.arrayBuffer())
  return { lappu, wb }
}

/** Oikean puolen rivit, joilla on määrä: rivi, nimi, yksikkö, hinta (kaava = hinnastohaku). */
function oikeaPuoli(ws: ExcelJS.Worksheet) {
  const ulos = []
  for (let r = 10; r <= 21; r++) {
    const maara = ws.getCell(`H${r}`).value
    if (maara === null) continue
    const m = ws.getCell(`M${r}`)
    ulos.push({ r, maara, nimi: ws.getCell(`J${r}`).value, yks: ws.getCell(`I${r}`).value, hinta: m.formula ? 'KAAVA' : m.value })
  }
  return ulos
}

describe('tililappu: vapaat urakat', () => {
  it('hinta kirjoitetaan riville, jolla ei ole hinnastohakua', async () => {
    const { lappu, wb } = await tee([vapaa('Listojen irrotus (jm)', 12, 9)])
    expect(oikeaPuoli(wb.getWorksheet('Taul1')!)).toEqual([{ r: 16, maara: 12, nimi: 'Listojen irrotus', yks: 'jm', hinta: 9 }])
    expect(lappu.varoitukset).toEqual([])
  })

  it('kaikki 12 riviä saavat oman hintansa, eikä yhdellekään jää hinnastohakua', async () => {
    const { lappu, wb } = await tee(Array.from({ length: 12 }, (_, i) => vapaa(`Työ ${i + 1} (kpl)`, 1, 10 + i)))
    const rivit = oikeaPuoli(wb.getWorksheet('Taul1')!)
    expect(rivit).toHaveLength(12)
    expect(rivit.reduce((s, x) => s + Number(x.hinta), 0)).toBe(186)
    expect(lappu.varoitukset).toEqual([])
  })

  it('kolmastoista vapaa urakka ei mahdu: siitä varoitetaan summan kanssa', async () => {
    const { lappu } = await tee(Array.from({ length: 13 }, (_, i) => vapaa(`Työ ${i + 1} (kpl)`, 2, 54)))
    expect(lappu.varoitukset).toHaveLength(1)
    expect(lappu.varoitukset[0]).toContain('Työ 13')
    expect(lappu.varoitukset[0]).toContain('108,00')
  })

  it('hinnaton vapaa urakka (laskimesta viety) varoittaa', async () => {
    const { lappu } = await tee([vapaa('Laskin: Yleinen', 30, null)])
    expect(lappu.varoitukset).toEqual(['Valo: Laskin: Yleinen on lapulla ilman hintaa.'])
  })
})

describe('tililappu: muu sisältö ei muuttunut', () => {
  it('hinnaston koodi menee vasemmalle ja pohjan kaava hinnoittelee sen', async () => {
    const { wb } = await tee([kirjaus({ amount: 50, unit_price: 5, tes_codes: { code: '101', description: 'x', unit: 'jm' } })])
    const ws = wb.getWorksheet('Taul1')!
    expect(ws.getCell('A10').value).toBe(50)
    expect(ws.getCell('C10').value).toBe('101. maton JL-taivutus')
    expect(ws.getCell('F10').formula).toContain('VLOOKUP')
    expect(oikeaPuoli(ws)).toEqual([])
  })

  it('käyttämättömien rivien hinnastohaut säilyvät', async () => {
    const { wb } = await tee([vapaa('Listojen irrotus (jm)', 12, 9)])
    const ws = wb.getWorksheet('Taul1')!
    for (let r = 10; r <= 15; r++) expect(ws.getCell(`M${r}`).formula, `M${r}`).toContain('VLOOKUP')
  })

  it('yhdestoista työmaa ei mahdu: siitä varoitetaan', async () => {
    const { lappu } = await tee(Array.from({ length: 11 }, (_, i) =>
      vapaa('Työ (kpl)', 1, 100, { worksite_id: `w${i}`, worksites: { name: `Maa ${i + 1}`, client_company: null } })))
    expect(lappu.varoitukset).toHaveLength(1)
    expect(lappu.varoitukset[0]).toContain('Maa 11')
  })
})
