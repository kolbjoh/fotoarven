import assert from "node:assert/strict"
import test from "node:test"
import { readFile } from "node:fs/promises"
import {
  PLANS,
  formatNok,
  perPhotoLabel,
  publicPricing,
  weeklyExampleYearlyNok,
  WEEKLY_EXAMPLE_USD,
  USD_TO_NOK_ESTIMATE,
} from "../src/pricing.mjs"

test("katalogene er norske engangskjøp eller ett år", () => {
  assert.equal(publicPricing().currency, "NOK")
  for (const plan of PLANS) {
    assert.ok(plan.interval === null || plan.interval === "year")
    assert.equal(plan.priceOre % 100, 0)
    assert.match(formatNok(plan.priceOre), / kr$/)
    assert.match(perPhotoLabel(plan), /per bilde/)
  }
  assert.equal(PLANS.some((plan) => plan.kind === "pack"), true)
  assert.equal(PLANS.some((plan) => plan.kind === "yearly"), true)
  assert.equal(PLANS.find((plan) => plan.id === "familieaar").interval, "year")
})

test("familieår koster en brøkdel av et ukentlig trekk", () => {
  const yearly = PLANS.find((plan) => plan.id === "familieaar")
  const illustration = weeklyExampleYearlyNok()
  assert.equal(illustration, Math.round(WEEKLY_EXAMPLE_USD * 52 * USD_TO_NOK_ESTIMATE))
  assert.ok(illustration > (yearly.priceOre / 100) * 10)
  const pricing = publicPricing()
  assert.equal(pricing.weeklyExample.yearlyNok, illustration)
  assert.match(pricing.weeklyExample.note, /ikke omtale av en navngitt tjeneste/)
  assert.equal(pricing.proposal, true)
})

test("prissiden sier ifra om ukestrekk, fornyelse og at prisene er et forslag", async () => {
  const html = await readFile(new URL("../../priser.html", import.meta.url), "utf8")
  assert.match(html, /Ingen ukentlig trekk/)
  assert.match(html, /Fornyelse er av/)
  assert.match(html, /Skru av fornyelse/)
  assert.match(html, /Foreslåtte priser/)
  assert.match(html, /Familien eier filene/)
  assert.doesNotMatch(html, /per uke/)
})
