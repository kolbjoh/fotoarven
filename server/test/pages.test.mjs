import assert from "node:assert/strict"
import test from "node:test"
import { readFile } from "node:fs/promises"

async function read(name) {
  return readFile(new URL(`../../${name}`, import.meta.url), "utf8")
}

test("forsiden beholder de lokale verktøyene og skiller dem fra opplasting", async () => {
  const html = await read("index.html")
  for (const id of ["farge", "negativ", "forbedre", "kart", "om"]) {
    assert.match(html, new RegExp(`id="tool-${id}"`))
  }
  assert.match(html, /function showTool/)
  assert.match(html, /function negativRender/)
  assert.match(html, /function forbedreAuto/)
  assert.match(html, /function kartInit/)
  assert.match(html, /Ingen opplasting/)
  assert.match(html, /lastes ikke opp/)
  assert.match(html, /priser\.html/)
  assert.match(html, /personvern\.html/)
})

test("personvernteksten er merket som utkast og sier hvem som eier filene", async () => {
  const html = await read("personvern.html")
  assert.match(html, /UTKAST TIL GJENNOMGANG/)
  assert.match(html, /MÅ GODKJENNES/)
  assert.match(html, /Kolbjørn Halle/)
  assert.match(html, /draft-for-review/)
  assert.match(html, /eier/)
  assert.match(html, /slett/)
  assert.match(html, /bildetekst/)
  assert.match(html, /zip/i)
  assert.match(html, /trene/)
  assert.match(html, /gratisverktøy/i)
  assert.match(html, /ingen ukentlig/i)
})

test("albumet kan laste ned original og resultat, og spør ikke etter kortnummer", async () => {
  const html = await read("album.html")
  const js = await read("assets/paid.js")
  const restore = await read("restaurer.html")
  assert.match(js, /Last ned original/)
  assert.match(js, /Last ned resultat/)
  assert.match(js, /Last ned albumet/)
  assert.match(js, /Kopier albumlenke/)
  assert.match(js, /Hvem er på bildet/)
  assert.match(js, /Testkvitteringer/)
  assert.match(js, /Dra i skillet/)
  assert.match(js, /Skru av fornyelse/)
  assert.match(js, /Slett hele albumet/)
  assert.match(html, /Familiealbum/)
  assert.match(restore, /Real-ESRGAN/)
  assert.match(restore, /GFPGAN/)
  assert.match(restore, /CodeFormer/)
  assert.match(restore, /DeOldify/)
  const joined = html + js + restore
  assert.match(html, /ingen kortnummer blir spurt om/)
  assert.doesNotMatch(joined, /<(input|textarea)[^>]{0,80}(kortnummer|cardnumber|cc-number)/i)
})
