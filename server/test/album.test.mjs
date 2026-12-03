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
    assert.equal(health.data.checkoutAllowed, false)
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
    const broken = await fetch(url + "/%E0%A4%A")
    assert.equal(broken.status, 404)
    const data = await fetch(url + "/data/families")
    assert.equal(data.status, 404)
  })
})

test("flere opplastinger og kasser samtidig mister ingen rader", async () => {
  await withServer({ FOTOARVEN_PAYMENTS: "mock" }, async ({ url }) => {
    const created = await api(url, "/api/families", { method: "POST", body: { name: "Kø" } })
    const familyId = created.data.family.id
    const sessions = await Promise.all(Array.from({ length: 6 }, () => api(url, `/api/families/${familyId}/checkout`, {
      method: "POST",
      body: { planId: "pakke-5", provider: "vipps" },
    })))
    assert.equal(sessions.every((item) => item.status === 201), true)
    assert.equal(new Set(sessions.map((item) => item.data.checkout.id)).size, 6)
    const paid = await Promise.all(sessions.map((item) => api(url, `/api/checkout/${item.data.checkout.id}/confirm`, { method: "POST" })))
    assert.equal(paid.every((item) => item.status === 200), true)
    const png = encodePng(2, 2, Buffer.alloc(12, 30))
    const uploads = await Promise.all(Array.from({ length: 8 }, (_, index) => api(url, `/api/families/${familyId}/photos`, {
      method: "POST",
      body: { filename: `bilde-${index}.png`, dataBase64: png.toString("base64") },
    })))
    assert.equal(uploads.every((item) => item.status === 201), true)
    const after = await api(url, `/api/families/${familyId}`)
    assert.equal(after.data.family.credits, 30)
    assert.equal(after.data.family.balance.packs, 30)
    assert.equal(after.data.family.balance.yearly, 0)
    assert.equal(after.data.family.photos.length, 8)
    assert.equal(after.data.family.payments.length, 6)
  })
})

test("bildetekst, zip og avvist fil", async () => {
  await withServer({ FOTOARVEN_PAYMENTS: "mock" }, async ({ url }) => {
    const created = await api(url, "/api/families", { method: "POST", body: { name: "Arkiv" } })
    const familyId = created.data.family.id
    const png = encodePng(3, 3, Buffer.alloc(27, 70))
    const uploaded = await api(url, `/api/families/${familyId}/photos`, {
      method: "POST",
      body: { filename: "bestemor.png", dataBase64: png.toString("base64") },
    })
    const photoId = uploaded.data.photo.id
    const noted = await api(url, `/api/families/${familyId}/photos/${photoId}/caption`, {
      method: "POST",
      body: { caption: "Bestemor, ca. 1920" },
    })
    assert.equal(noted.status, 200)
    assert.equal(noted.data.photo.caption, "Bestemor, ca. 1920")
    const tooLong = await api(url, `/api/families/${familyId}/photos/${photoId}/caption`, {
      method: "POST",
      body: { caption: "æ".repeat(281) },
    })
    assert.equal(tooLong.status, 400)
    assert.equal(tooLong.data.code, "BAD_CAPTION")
    const cleared = await api(url, `/api/families/${familyId}/photos/${photoId}/caption`, {
      method: "POST",
      body: { caption: "  " },
    })
    assert.equal(cleared.data.photo.caption, "")

    const bad = await api(url, `/api/families/${familyId}/photos`, {
      method: "POST",
      body: { filename: "notat.txt", dataBase64: Buffer.from("ikke et bilde").toString("base64") },
    })
    assert.equal(bad.status, 400)
    assert.equal(bad.data.code, "BAD_IMAGE")

    const dry = await api(url, `/api/families/${familyId}/photos/${photoId}/restore`, {
      method: "POST",
      body: { backend: "mock", steps: ["face"] },
    })
    assert.equal(dry.status, 402)
    assert.equal(dry.data.code, "NO_CREDITS")

    const checkout = await api(url, `/api/families/${familyId}/checkout`, {
      method: "POST",
      body: { planId: "pakke-5", provider: "stripe" },
    })
    await api(url, `/api/checkout/${checkout.data.checkout.id}/confirm`, { method: "POST" })
    const restored = await api(url, `/api/families/${familyId}/photos/${photoId}/restore`, {
      method: "POST",
      body: { backend: "mock", steps: ["scratch", "colorize"] },
    })
    assert.equal(restored.status, 200)
    assert.equal(restored.data.family.credits, 4)
    const result = await fetch(`${url}${restored.data.photo.resultUrl}?download=1`)
    assert.match(result.headers.get("content-disposition") || "", /restaurert-bestemor\.png/)

    const archive = await fetch(`${url}/api/families/${familyId}/archive`)
    assert.equal(archive.status, 200)
    assert.match(archive.headers.get("content-type") || "", /zip/)
    const zip = Buffer.from(await archive.arrayBuffer())
    assert.equal(zip.readUInt32LE(0), 0x04034b50)
    assert.ok(zip.includes(png))
    assert.match(zip.toString("utf8"), /Originalfilene er lagret uendret/)
    const gone = await api(url, `/api/families/${familyId}`, { method: "DELETE" })
    assert.equal(gone.data.deleted, true)
    const missing = await fetch(`${url}/api/families/${familyId}/archive`)
    assert.equal(missing.status, 404)
  })
})
