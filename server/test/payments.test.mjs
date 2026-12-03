import assert from "node:assert/strict"
import test from "node:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { AlbumStore } from "../src/store.mjs"
import {
  PaymentSafetyError,
  StripeMockProvider,
  VippsMockProvider,
  assertPaymentsAreMock,
  confirmCheckout,
  createProvider,
  startCheckout,
} from "../src/payments.mjs"

test("live Stripe og Vipps produksjon avvises før noen økt lages", () => {
  assert.throws(() => assertPaymentsAreMock({ STRIPE_SECRET_KEY: "sk_live_abc" }), PaymentSafetyError)
  assert.throws(() => assertPaymentsAreMock({ STRIPE_SECRET_KEY: "rk_live_abc" }), PaymentSafetyError)
  assert.throws(() => assertPaymentsAreMock({ VIPPS_ENV: "production" }), PaymentSafetyError)
  assert.throws(() => assertPaymentsAreMock({ FOTOARVEN_PAYMENTS: "live" }), PaymentSafetyError)
  assert.equal(assertPaymentsAreMock({ FOTOARVEN_PAYMENTS: "test", STRIPE_SECRET_KEY: "sk_test_unused" }), "test")
})

test("Stripe og Vipps er atskilte test-klasser og ringer ikke nettverket", async () => {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (...args) => {
    calls.push(args[0])
    throw new Error("nettverk skal ikke brukes")
  }
  try {
    const stripe = createProvider("stripe", { FOTOARVEN_PAYMENTS: "mock" })
    const vipps = createProvider("vipps", { FOTOARVEN_PAYMENTS: "mock" })
    assert.ok(stripe instanceof StripeMockProvider)
    assert.ok(vipps instanceof VippsMockProvider)
    const card = await stripe.createCheckout({ amountOre: 4900, currency: "NOK", planId: "pakke-5" })
    const phone = await vipps.createCheckout({ amountOre: 34900, currency: "NOK", planId: "familieaar" })
    assert.match(card.providerRef, /^cs_test_/)
    assert.match(phone.providerRef, /^vipps_test_/)
    assert.equal(card.mode, "test")
    assert.equal(phone.mode, "test")
    assert.equal(calls.length, 0)
    await assert.rejects(async () => createProvider("kontant", {}), /Ukjent betalingsmåte/)
  } finally {
    globalThis.fetch = original
  }
})

test("bekreftelse gir kreditter én gang, og familieår får ikke automatisk fornyelse", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-pay-"))
  try {
    const store = new AlbumStore(dir)
    const env = { FOTOARVEN_PAYMENTS: "mock" }
    const family = await store.createFamily("Halle")
    const pack = await startCheckout({ store, env, familyId: family.id, planId: "pakke-5", providerName: "stripe" })
    const paid = await confirmCheckout({ store, env, checkoutId: pack.id })
    assert.equal(paid.already, false)
    assert.equal(paid.family.credits, 5)
    const again = await confirmCheckout({ store, env, checkoutId: pack.id })
    assert.equal(again.already, true)
    assert.equal(again.family.credits, 5)

    const year = await startCheckout({ store, env, familyId: family.id, planId: "familieaar", providerName: "vipps" })
    const yearPaid = await confirmCheckout({ store, env, checkoutId: year.id })
    assert.equal(yearPaid.family.credits, 125)
    assert.equal(yearPaid.family.subscription.autoRenew, false)
    assert.equal(yearPaid.family.subscription.status, "aktiv")
    assert.equal(yearPaid.family.subscription.planId, "familieaar")
    const cancelled = await store.cancelRenewal(family.id)
    assert.equal(cancelled.family.subscription.autoRenew, false)
    assert.equal(cancelled.family.subscription.status, "avsluttes")
    assert.equal(cancelled.family.credits, 125)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("en live-nøkkel stopper kassen selv om noen har laget et album", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-live-"))
  try {
    const store = new AlbumStore(dir)
    const family = await store.createFamily("Test")
    await assert.rejects(
      () => startCheckout({
        store,
        env: { FOTOARVEN_PAYMENTS: "mock", STRIPE_SECRET_KEY: "sk_live_nope" },
        familyId: family.id,
        planId: "pakke-5",
        providerName: "stripe",
      }),
      PaymentSafetyError,
    )
    const fresh = await store.getFamily(family.id)
    assert.equal(fresh.credits, 0)
    assert.equal(fresh.payments.length, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
