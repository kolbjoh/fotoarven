import { randomBytes } from "node:crypto"
import { getPlan } from "./pricing.mjs"

/**
 * Betalingsabstraksjon.
 *
 * Stripe og Vipps finnes som egne test-klasser. Ingen av dem ringer
 * leverandørens API. Live-nøkler og produksjonsmiljø avvises før en
 * økt i det hele tatt opprettes. Kortnummer skal aldri sendes hit.
 */

export class PaymentSafetyError extends Error {
  constructor(message) {
    super(message)
    this.code = "LIVE_PAYMENTS_BLOCKED"
    this.status = 403
  }
}

export function assertPaymentsAreMock(env = process.env) {
  const mode = String(env.FOTOARVEN_PAYMENTS || "mock").toLowerCase()
  if (mode !== "mock" && mode !== "test") {
    throw new PaymentSafetyError("Bare test/mock er tillatt. Live-betaling er ikke koblet til.")
  }
  const stripe = String(env.STRIPE_SECRET_KEY || env.STRIPE_SECRET || "")
  if (/^(sk|rk)_live_/.test(stripe)) {
    throw new PaymentSafetyError("Stripe live-nøkkel er avvist. Ingen betaling er forsøkt.")
  }
  const vipps = String(env.VIPPS_ENV || env.VIPPS_ENVIRONMENT || "test").toLowerCase()
  if (vipps === "production" || vipps === "live" || vipps === "prod") {
    throw new PaymentSafetyError("Vipps produksjon er avvist. Ingen betaling er forsøkt.")
  }
  return mode
}

export class StripeMockProvider {
  id = "stripe"
  label = "Kort via Stripe"
  mode = "test"

  async createCheckout(order) {
    return {
      provider: this.id,
      label: this.label,
      mode: this.mode,
      providerRef: `cs_test_${randomBytes(8).toString("hex")}`,
      amountOre: order.amountOre,
      currency: order.currency,
    }
  }

  async confirm(session) {
    return { ref: session.providerRef, provider: this.id, mode: this.mode }
  }
}

export class VippsMockProvider {
  id = "vipps"
  label = "Vipps"
  mode = "test"

  async createCheckout(order) {
    return {
      provider: this.id,
      label: this.label,
      mode: this.mode,
      providerRef: `vipps_test_${randomBytes(8).toString("hex")}`,
      amountOre: order.amountOre,
      currency: order.currency,
    }
  }

  async confirm(session) {
    return { ref: session.providerRef, provider: this.id, mode: this.mode }
  }
}

const PROVIDERS = {
  stripe: StripeMockProvider,
  vipps: VippsMockProvider,
}

export function createProvider(name, env = process.env) {
  assertPaymentsAreMock(env)
  const Ctor = PROVIDERS[name]
  if (!Ctor) {
    const error = new Error("Ukjent betalingsmåte. Bruk vipps eller stripe.")
    error.code = "BAD_PROVIDER"
    error.status = 400
    throw error
  }
  return new Ctor()
}

export function listProviders() {
  return ["vipps", "stripe"].map((name) => {
    const provider = new PROVIDERS[name]()
    return { id: provider.id, label: provider.label, mode: provider.mode }
  })
}

function newId() {
  return randomBytes(12).toString("hex")
}

export async function startCheckout({ store, env, familyId, planId, providerName }) {
  assertPaymentsAreMock(env)
  const plan = getPlan(planId)
  const provider = createProvider(providerName, env)
  const created = await provider.createCheckout({
    amountOre: plan.priceOre,
    currency: "NOK",
    planId: plan.id,
  })
  const session = {
    id: newId(),
    familyId,
    planId: plan.id,
    amountOre: plan.priceOre,
    currency: "NOK",
    status: "venter",
    createdAt: new Date().toISOString(),
    paidAt: null,
    ...created,
  }
  return store.locked(async () => {
    const family = await store.readFamily(familyId)
    if (!family) {
      const error = new Error("Fant ikke familiealbumet")
      error.status = 404
      error.code = "NOT_FOUND"
      throw error
    }
    await store.writeCheckout(session)
    return session
  })
}

export async function confirmCheckout({ store, env, checkoutId }) {
  return store.locked(async () => {
    assertPaymentsAreMock(env)
    const session = await store.getCheckout(checkoutId)
    if (!session) {
      const error = new Error("Fant ikke betalingen")
      error.status = 404
      error.code = "NOT_FOUND"
      throw error
    }
    if (session.status === "betalt") {
      const family = await store.grantPlan(session)
      return { session, family, already: true }
    }
    const provider = createProvider(session.provider, env)
    const paid = await provider.confirm(session)
    session.paidAt = new Date().toISOString()
    session.confirmRef = paid.ref
    const family = await store.grantPlan(session)
    session.status = "betalt"
    await store.writeCheckout(session)
    return { session, family, already: false }
  })
}
