import assert from "node:assert/strict"
import test from "node:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { confirmCheckout, startCheckout } from "../src/payments.mjs"
import { AlbumStore } from "../src/store.mjs"

async function withStore(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-credits-"))
  try {
    await fn(new AlbumStore(dir), dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function buy(store, familyId, planId) {
  const env = { FOTOARVEN_PAYMENTS: "mock" }
  const session = await startCheckout({
    store,
    env,
    familyId,
    planId,
    providerName: planId === "familieaar" ? "vipps" : "stripe",
  })
  return confirmCheckout({ store, env, checkoutId: session.id })
}

test("årskreditter brukes først og feilet kjøring legges tilbake i samme pott", async () => {
  await withStore(async (store) => {
    const family = await store.createFamily("Halle")
    await buy(store, family.id, "pakke-5")
    await buy(store, family.id, "familieaar")
    const consumed = await store.tryConsume(family.id)
    const mid = await store.getFamily(family.id)
    assert.equal(mid.creditLots.find((lot) => lot.source === "pack").remaining, 5)
    assert.equal(mid.creditLots.find((lot) => lot.source === "yearly").remaining, 119)
    assert.equal(mid.credits, 124)
    assert.equal(mid.holds.length, 1)
    await store.refund(family.id, consumed.holdId)
    await store.refund(family.id, consumed.holdId)
    const back = await store.getFamily(family.id)
    assert.equal(back.creditLots.find((lot) => lot.source === "yearly").remaining, 120)
    assert.equal(back.creditLots.find((lot) => lot.source === "pack").remaining, 5)
    assert.equal(back.credits, 125)
    assert.equal(back.holds.length, 0)
  })
})

test("familieår utløper, pakkekreditter blir stående, og fornyelse kan ikke skrus på", async () => {
  await withStore(async (store, dir) => {
    const family = await store.createFamily("Halle")
    await buy(store, family.id, "pakke-5")
    const year = await buy(store, family.id, "familieaar")
    assert.equal(year.family.credits, 125)
    assert.equal(year.family.subscription.autoRenew, false)
    const file = path.join(dir, "families", family.id, "family.json")
    const raw = JSON.parse(await readFile(file, "utf8"))
    const past = new Date(Date.now() - 60_000).toISOString()
    raw.subscription.periodEnd = past
    for (const lot of raw.creditLots) {
      if (lot.source === "yearly") lot.expiresAt = past
    }
    await writeFile(file, JSON.stringify(raw))
    const fresh = await store.getFamily(family.id)
    assert.equal(fresh.credits, 5)
    assert.equal(fresh.subscription.status, "avsluttet")
    assert.equal(fresh.subscription.autoRenew, false)
    const persisted = JSON.parse(await readFile(file, "utf8"))
    assert.equal(persisted.credits, 5)
    assert.equal(persisted.subscription.status, "avsluttet")
    await assert.rejects(() => store.setAutoRenew(family.id, true), (error) => error.code === "SUBSCRIPTION_ENDED")
    const cancelled = await store.cancelRenewal(family.id)
    assert.equal(cancelled.already, true)
    assert.equal(cancelled.family.credits, 5)
  })
})

test("et nytt familieår forlenger perioden og samler årskredittene", async () => {
  await withStore(async (store) => {
    const family = await store.createFamily("Halle")
    const first = await buy(store, family.id, "familieaar")
    const second = await buy(store, family.id, "familieaar")
    const firstEnd = Date.parse(first.family.subscription.periodEnd)
    const secondEnd = Date.parse(second.family.subscription.periodEnd)
    assert.ok(secondEnd > firstEnd + 300 * 24 * 60 * 60 * 1000)
    assert.equal(second.family.credits, 240)
    assert.equal(second.family.subscription.autoRenew, false)
    assert.equal(second.family.subscription.status, "aktiv")
    const yearly = second.family.creditLots.filter((lot) => lot.source === "yearly" && lot.remaining > 0)
    assert.equal(yearly.length, 2)
    assert.ok(yearly.every((lot) => lot.expiresAt === second.family.subscription.periodEnd))
  })
})

test("gammel saldo uten potter blir en pakke som ikke utløper", async () => {
  await withStore(async (store) => {
    const family = await store.createFamily("Gammel")
    family.credits = 4
    delete family.creditLots
    await store.writeFamily(family)
    const loaded = await store.getFamily(family.id)
    assert.equal(loaded.credits, 4)
    assert.equal(loaded.creditLots[0].source, "pack")
    assert.equal(loaded.creditLots[0].remaining, 4)
    assert.equal(loaded.creditLots[0].expiresAt, null)
    await assert.rejects(() => store.cancelRenewal(family.id), (error) => error.code === "NO_SUBSCRIPTION")
  })
})
