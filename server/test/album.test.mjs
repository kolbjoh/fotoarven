import assert from "node:assert/strict"
import test from "node:test"
import { access, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { startServer } from "../src/server.mjs"
import { encodePng } from "../src/png.mjs"

async function withServer(env, fn) {
  const dataDir = await mkdtemp(path.join(tmpdir(), "fotoarven-http-"))
  const started = await startServer({ dataDir, env, allowMock: true, port: 0 })
  try {
    await fn(started, dataDir)
  } finally {
    await new Promise((resolve) => started.server.close(resolve))
    await rm(dataDir, { recursive: true, force: true })
  }
}

async function api(base, pathname, { method = "GET", body } = {}) {
  const response = await fetch(base + pathname, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let data = null
  if (text) data = JSON.parse(text)
  return { status: response.status, data }
}

async function apiBytes(base, pathname) {
  const response = await fetch(base + pathname)
  return { status: response.status, bytes: Buffer.from(await response.arrayBuffer()), type: response.headers.get("content-type") }
}

test("albumet lagrer original og resultat, og sletting fjerner filene", async () => {
  await withServer({ FOTOARVEN_PAYMENTS: "mock" }, async ({ url }, dataDir) => {
    const created = await api(url, "/api/families", { method: "POST", body: { name: "Familien Halle" } })
    assert.equal(created.status, 201)
    const familyId = created.data.family.id
    const checkout = await api(url, `/api/families/${familyId}/checkout`, {
      method: "POST",
      body: { planId: "pakke-5", provider: "vipps" },
    })
    assert.equal(checkout.status, 201)
    assert.match(checkout.data.checkout.providerRef, /^vipps_test_/)
    const paid = await api(url, `/api/checkout/${checkout.data.checkout.id}/confirm`, { method: "POST" })
    assert.equal(paid.status, 200)
    assert.equal(paid.data.family.credits, 5)

    const png = encodePng(4, 4, Buffer.alloc(4 * 4 * 3, 80))
    const uploaded = await api(url, `/api/families/${familyId}/photos`, {
      method: "POST",
      body: { filename: "bestefar.png", dataBase64: png.toString("base64") },
    })
    assert.equal(uploaded.status, 201)
    const photoId = uploaded.data.photo.id
    const original = await apiBytes(url, `/api/families/${familyId}/photos/${photoId}/original?download=1`)
    assert.equal(original.status, 200)
    assert.deepEqual(original.bytes, png)
    assert.match(original.type, /png/)

    const restored = await api(url, `/api/families/${familyId}/photos/${photoId}/restore`, {
      method: "POST",
      body: { backend: "mock", steps: ["scratch", "face", "upscale", "colorize"] },
    })
    assert.equal(restored.status, 200)
    assert.equal(restored.data.family.credits, 4)
    assert.equal(restored.data.photo.status, "ferdig")
    const result = await apiBytes(url, restored.data.photo.resultUrl)
    assert.equal(result.status, 200)
    assert.ok(result.bytes.length > 20)
    assert.notDeepEqual(result.bytes, png)

    const removed = await api(url, `/api/families/${familyId}/photos/${photoId}`, { method: "DELETE" })
    assert.equal(removed.status, 200)
    await assert.rejects(access(path.join(dataDir, "families", familyId, "photos", photoId)))
    const gone = await apiBytes(url, `/api/families/${familyId}/photos/${photoId}/original`)
    assert.equal(gone.status, 404)

    const wiped = await api(url, `/api/families/${familyId}`, { method: "DELETE" })
    assert.equal(wiped.data.deleted, true)
    await assert.rejects(access(path.join(dataDir, "families", familyId)))
  })
})

test("mislykket restaurering gir kreditten tilbake, og live-nøkkel stopper kassen", async () => {
  await withServer({ FOTOARVEN_PAYMENTS: "mock" }, async ({ url }) => {
    const created = await api(url, "/api/families", { method: "POST", body: { name: "Prøve" } })
    const familyId = created.data.family.id
    const checkout = await api(url, `/api/families/${familyId}/checkout`, {
      method: "POST",
      body: { planId: "pakke-5", provider: "stripe" },
    })
    await api(url, `/api/checkout/${checkout.data.checkout.id}/confirm`, { method: "POST" })
    const png = encodePng(2, 2, Buffer.alloc(12, 10))
    const uploaded = await api(url, `/api/families/${familyId}/photos`, {
      method: "POST",
      body: { filename: "a.png", dataBase64: png.toString("base64") },
    })
    const failed = await api(url, `/api/families/${familyId}/photos/${uploaded.data.photo.id}/restore`, {
      method: "POST",
      body: { backend: "open", steps: ["upscale"] },
    })
    assert.equal(failed.status, 422)
    assert.equal(failed.data.code, "MODEL_NOT_INSTALLED")
    const after = await api(url, `/api/families/${familyId}`)
    assert.equal(after.data.family.credits, 5)

    const blocked = await api(url, `/api/families/${familyId}/photos/${uploaded.data.photo.id}/restore`, {
      method: "POST",
      body: { backend: "mock", steps: ["upscale"] },
    })
    assert.equal(blocked.status, 200)
  })

  await withServer({ FOTOARVEN_PAYMENTS: "mock", STRIPE_SECRET_KEY: "sk_live_no" }, async ({ url }) => {
    const health = await api(url, "/api/health")
    assert.equal(health.status, 200)
    assert.equal(health.data.livePaymentsBlocked, true)
    const created = await api(url, "/api/families", { method: "POST", body: { name: "Sperret" } })
    const checkout = await api(url, `/api/families/${created.data.family.id}/checkout`, {
      method: "POST",
      body: { planId: "familieaar", provider: "stripe" },
    })
    assert.equal(checkout.status, 403)
    assert.equal(checkout.data.code, "LIVE_PAYMENTS_BLOCKED")
  })
})

test("gratisverktøyet serveres fortsatt, og interne mapper gjør det ikke", async () => {
  await withServer({}, async ({ url }) => {
    const home = await fetch(url + "/")
    const html = await home.text()
    assert.equal(home.status, 200)
    assert.match(html, /id="tool-farge"/)
    assert.match(html, /id="tool-negativ"/)
    assert.match(html, /id="tool-forbedre"/)
    assert.match(html, /id="tool-kart"/)
    const hidden = await fetch(url + "/server/src/payments.mjs")
    assert.equal(hidden.status, 404)
    const escape = await fetch(url + "/../package.json")
    assert.equal(escape.status, 404)
  })
})
