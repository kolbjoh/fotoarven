/** Foreslåtte priser. Hele kroner, norske, ingen ukesintervall. */

export const USD_TO_NOK_ESTIMATE = 10.5
export const WEEKLY_EXAMPLE_USD = 9.99
export const PRICE_NOTE =
  "Foreslåtte priser til godkjenning før lansering. De er ikke en kampanje, og de sammenlignes ikke med ett navngitt produkt."

export const PLANS = [
  {
    id: "pakke-5",
    kind: "pack",
    name: "Liten pakke",
    photos: 5,
    priceOre: 4900,
    interval: null,
    blurb: "Til noen få portretter du vil ta vare på.",
  },
  {
    id: "pakke-15",
    kind: "pack",
    name: "Familiepakke",
    photos: 15,
    priceOre: 12900,
    interval: null,
    blurb: "En skoeske av gangen.",
  },
  {
    id: "pakke-40",
    kind: "pack",
    name: "Slektspakke",
    photos: 40,
    priceOre: 24900,
    interval: null,
    blurb: "Når flere generasjoner skal samles.",
  },
  {
    id: "familieaar",
    kind: "yearly",
    name: "Familieår",
    photos: 120,
    priceOre: 34900,
    interval: "year",
    blurb: "Ett beløp for året. Fornyelse er av til du selv skrur den på.",
  },
]

export function assertCatalogIsSafe(plans = PLANS) {
  const allowed = new Set([null, "year"])
  for (const plan of plans) {
    if (!allowed.has(plan.interval)) {
      throw new Error(`Prisplanen «${plan.id}» har intervall «${plan.interval}». Bare engangskjøp eller år er tillatt.`)
    }
    if (plan.priceOre <= 0 || !Number.isInteger(plan.priceOre)) {
      throw new Error(`Ugyldig pris på ${plan.id}`)
    }
    if (plan.currency && plan.currency !== "NOK") {
      throw new Error("Prisene skal være i norske kroner")
    }
  }
}

export function formatNok(ore) {
  const kroner = ore / 100
  const whole = Number.isInteger(kroner)
  const text = whole ? String(kroner) : kroner.toFixed(2).replace(".", ",")
  return `${text} kr`
}

export function perPhotoLabel(plan) {
  const kroner = plan.priceOre / plan.photos / 100
  const rounded = Math.round(kroner * 10) / 10
  const text = Number.isInteger(rounded) ? String(rounded) : String(rounded).replace(".", ",")
  return `ca. ${text} kr per bilde`
}

/** Illustrasjon av hva et ukentlig trekk på 9,99 USD blir i året. Ikke et tilbud. */
export function weeklyExampleYearlyNok(usd = WEEKLY_EXAMPLE_USD, rate = USD_TO_NOK_ESTIMATE) {
  return Math.round(usd * 52 * rate)
}

export function getPlan(id) {
  const plan = PLANS.find((item) => item.id === id)
  if (!plan) {
    const error = new Error("Ukjent prisplan")
    error.code = "BAD_PLAN"
    throw error
  }
  return plan
}

export function publicPricing() {
  assertCatalogIsSafe()
  return {
    currency: "NOK",
    proposal: true,
    note: PRICE_NOTE,
    plans: PLANS.map((plan) => ({
      ...plan,
      priceLabel: formatNok(plan.priceOre),
      perPhotoLabel: perPhotoLabel(plan),
      renewal: plan.kind === "yearly" ? "av-som-standard" : "ingen",
    })),
    weeklyExample: {
      weeklyUsd: WEEKLY_EXAMPLE_USD,
      weeks: 52,
      usdToNok: USD_TO_NOK_ESTIMATE,
      yearlyNok: weeklyExampleYearlyNok(),
      asOf: "2026-12",
      note: "Illustrasjon av prisformen, ikke omtale av en navngitt tjeneste. Kursanslag 1 USD = 10,50 NOK i desember 2026.",
    },
  }
}

assertCatalogIsSafe()
