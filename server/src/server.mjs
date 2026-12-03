import http from "node:http"
import { access, readFile, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { publicPricing } from "./pricing.mjs"
import { AlbumStore, assertId, balanceOf, safeFilename } from "./store.mjs"
import { zipStore } from "./zip.mjs"
import { assertPaymentsAreMock, confirmCheckout, createProvider, listProviders, startCheckout } from "./payments.mjs"
import { STEP_ORDER, normalizeSteps, runPipeline } from "./pipeline.mjs"
import { createMockBackend } from "./backends/mock.mjs"
import { createClassicalBackend } from "./backends/classical.mjs"
import { OPEN_MODELS, createOpenBackend } from "./backends/open-models.mjs"
import { sniffImage } from "./png.mjs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const BLOCKED = new Set(["server", "data", "models", "node_modules", "scripts", ".git"])
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".md": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
}

const MAX_JSON = 12 * 1024 * 1024
const MAX_IMAGE = 8 * 1024 * 1024

function deoldifyPath(env) {
  return env.FOTOARVEN_DEOLDIFY_ONNX || path.join(ROOT, "models", "deoldify.quant.onnx")
}

async function fileExists(file) {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

export function resolveBackend(name, { allowMock, env, deoldify }) {
  if (name === "mock") {
    if (!allowMock) {
      const error = new Error("Mock-backend er bare for tester")
      error.status = 400
      error.code = "BAD_BACKEND"
      throw error
    }
    return createMockBackend()
  }
  if (name === "classical") return createClassicalBackend({ deoldify })
  if (name === "open") return createOpenBackend({ env })
  const error = new Error("Ukjent backend. Bruk classical eller open.")
  error.status = 400
  error.code = "BAD_BACKEND"
  throw error
}

function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body))
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  })
  res.end(payload)
}

function sendError(res, error) {
  const status = error.status || (error.code === "LIVE_PAYMENTS_BLOCKED" ? 403 : 500)
  sendJson(res, status, { error: error.message || "Uventet feil", code: error.code || "ERROR" })
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const fail = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > MAX_JSON) {
        fail(Object.assign(new Error("Forespørselen er for stor"), { status: 413, code: "TOO_LARGE" }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    })
    req.on("error", fail)
  })
}

async function readJsonBody(req) {
  const raw = await readBody(req)
  if (!raw.length) return {}
  try {
    return JSON.parse(raw.toString("utf8"))
  } catch {
    throw Object.assign(new Error("Ugyldig JSON"), { status: 400, code: "BAD_JSON" })
  }
}

function contentDisposition(filename, download) {
  const ascii = String(filename || "bilde").replace(/[^\w.\-]+/g, "_") || "bilde"
  const kind = download ? "attachment" : "inline"
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename || ascii)}`
}

export function createApp({ dataDir, env = process.env, allowMock = false } = {}) {
  const store = new AlbumStore(dataDir)
  const app = {
    store,
    env,
    allowMock,
    async handle(req, res) {
      const url = new URL(req.url || "/", "http://127.0.0.1")
      try {
        if (url.pathname.startsWith("/api/")) {
          await handleApi(app, req, res, url)
          return
        }
        await handleStatic(res, url.pathname)
      } catch (error) {
        if (!res.headersSent) sendError(res, error)
      }
    },
  }
  return app
}

async function handleApi(app, req, res, url) {
  const { store, env, allowMock } = app
  const parts = url.pathname.split("/").filter(Boolean)
  const method = req.method || "GET"

  if (method === "GET" && url.pathname === "/api/health") {
    const weights = deoldifyPath(env)
    let checkoutAllowed = true
    try {
      assertPaymentsAreMock(env)
    } catch {
      checkoutAllowed = false
    }
    sendJson(res, 200, {
      ok: true,
      payments: checkoutAllowed ? "mock" : "blocked",
      livePaymentsBlocked: true,
      checkoutAllowed,
      steps: STEP_ORDER,
      providers: listProviders(),
      deoldifyFile: await fileExists(weights),
      openModels: Object.fromEntries(Object.entries(OPEN_MODELS).map(([step, spec]) => [step, Boolean(env[spec.env])])),
    })
    return
  }

  if (method === "GET" && url.pathname === "/api/pricing") {
    let payments = "mock"
    try {
      assertPaymentsAreMock(env)
    } catch {
      payments = "blocked"
    }
    sendJson(res, 200, { ...publicPricing(), providers: listProviders(), payments })
    return
  }

  if (method === "POST" && url.pathname === "/api/families") {
    const body = await readJsonBody(req)
    const family = await store.createFamily(body.name)
    sendJson(res, 201, { family: publicFamily(family) })
    return
  }

  if (parts[0] === "api" && parts[1] === "checkout" && parts[3] === "confirm" && method === "POST") {
    const result = await confirmCheckout({ store, env, checkoutId: parts[2] })
    sendJson(res, 200, {
      already: result.already,
      checkout: publicCheckout(result.session),
      family: publicFamily(result.family),
    })
    return
  }

  if (parts[0] === "api" && parts[1] === "families" && parts[2]) {
    const familyId = parts[2]
    assertId(familyId)

    if (parts.length === 3 && method === "GET") {
      const family = await store.getFamily(familyId)
      if (!family) return sendJson(res, 404, { error: "Fant ikke familiealbumet", code: "NOT_FOUND" })
      sendJson(res, 200, { family: publicFamily(family) })
      return
    }
    if (parts.length === 3 && method === "DELETE") {
      const deleted = await store.deleteFamily(familyId)
      if (!deleted) return sendJson(res, 404, { error: "Fant ikke familiealbumet", code: "NOT_FOUND" })
      sendJson(res, 200, { deleted: true })
      return
    }
    if (parts[3] === "checkout" && method === "POST") {
      const body = await readJsonBody(req)
      const session = await startCheckout({
        store,
        env,
        familyId,
        planId: body.planId,
        providerName: body.provider,
      })
      sendJson(res, 201, { checkout: publicCheckout(session) })
      return
    }
    if (parts[3] === "subscription" && parts[4] === "cancel" && method === "POST") {
      const result = await store.cancelRenewal(familyId)
      sendJson(res, 200, {
        already: result.already,
        family: publicFamily(result.family),
        message: result.already
          ? "Fornyelse var allerede av. Ingenting trekkes."
          : "Fornyelse er skrudd av. Pakkekreditter blir stående. Kreditter fra familieåret blir stående ut perioden.",
      })
      return
    }
    if (parts[3] === "subscription" && parts[4] === "renewal" && method === "POST") {
      const body = await readJsonBody(req)
      const family = await store.setAutoRenew(familyId, Boolean(body.on))
      sendJson(res, 200, {
        family: publicFamily(family),
        message: body.on
          ? "Fornyelse er på. I denne testversjonen sendes likevel ingen trekk til Vipps eller Stripe."
          : "Fornyelse er av.",
      })
      return
    }
    if (parts[3] === "archive" && method === "GET" && parts.length === 4) {
      await sendArchive(store, res, familyId)
      return
    }
    if (parts[3] === "photos" && parts[5] === "caption" && method === "POST" && parts.length === 6) {
      const body = await readJsonBody(req)
      const saved = await store.setCaption(familyId, parts[4], body.caption)
      if (!saved) return sendJson(res, 404, { error: "Fant ikke bildet", code: "NOT_FOUND" })
      sendJson(res, 200, { photo: publicPhoto(familyId, saved.photo), family: publicFamily(saved.family) })
      return
    }
    if (parts[3] === "photos" && parts.length === 4 && method === "POST") {
      const body = await readJsonBody(req)
      const photo = await addPhotoFromBody(store, familyId, body)
      sendJson(res, 201, { photo: publicPhoto(familyId, photo.photo), family: publicFamily(photo.family) })
      return
    }
    if (parts[3] === "photos" && parts[4] && parts.length === 5 && method === "DELETE") {
      const family = await store.deletePhoto(familyId, parts[4])
      if (!family) return sendJson(res, 404, { error: "Fant ikke bildet", code: "NOT_FOUND" })
      sendJson(res, 200, { deleted: true, family: publicFamily(family) })
      return
    }
    if (parts[3] === "photos" && parts[5] === "restore" && method === "POST") {
      const body = await readJsonBody(req)
      const restored = await restorePhoto(app, familyId, parts[4], body)
      sendJson(res, 200, restored)
      return
    }
    if (parts[3] === "photos" && (parts[5] === "original" || parts[5] === "result") && method === "GET") {
      await sendPhotoFile(store, res, url, familyId, parts[4], parts[5])
      return
    }
  }

  sendJson(res, 404, { error: "Ukjent API-sti", code: "NOT_FOUND" })
}

async function addPhotoFromBody(store, familyId, body) {
  const encoded = String(body.dataBase64 || "")
  if (!encoded || encoded.length > 12_000_000) {
    throw Object.assign(new Error("Bildet mangler eller er for stort"), { status: 413, code: "TOO_LARGE" })
  }
  const bytes = Buffer.from(encoded, "base64")
  if (!bytes.length || bytes.length > MAX_IMAGE) {
    throw Object.assign(new Error("Bildet er for stort"), { status: 413, code: "TOO_LARGE" })
  }
  const mime = sniffImage(bytes)
  if (!mime) {
    throw Object.assign(new Error("Bare JPEG, PNG og WebP"), { status: 400, code: "BAD_IMAGE" })
  }
  return store.addPhoto(familyId, { filename: safeFilename(body.filename), bytes, mime })
}

async function restorePhoto(app, familyId, photoId, body) {
  const found = await app.store.getPhoto(familyId, photoId)
  if (!found) throw Object.assign(new Error("Fant ikke bildet"), { status: 404, code: "NOT_FOUND" })
  const steps = normalizeSteps(body.steps || STEP_ORDER)
  const backendName = body.backend || "classical"
  const weights = deoldifyPath(app.env)
  const deoldify = (await fileExists(weights)) ? weights : ""
  const backend = resolveBackend(backendName, { allowMock: app.allowMock, env: app.env, deoldify })
  const consumed = await app.store.tryConsume(familyId)
  try {
    const original = await app.store.readOriginal(familyId, photoId)
    const result = await runPipeline(
      { bytes: original, mime: found.photo.mime },
      { backend, steps },
    )
    const saved = await app.store.saveResult(familyId, photoId, result, { holdId: consumed.holdId })
    return { photo: publicPhoto(familyId, saved.photo), family: publicFamily(saved.family) }
  } catch (error) {
    try {
      await app.store.refund(familyId, consumed.holdId)
    } catch (refundError) {
      error.refundError = refundError.message
    }
    throw error
  }
}

async function sendPhotoFile(store, res, url, familyId, photoId, kind) {
  const found = await store.getPhoto(familyId, photoId)
  if (!found) return sendJson(res, 404, { error: "Fant ikke bildet", code: "NOT_FOUND" })
  if (kind === "result" && found.photo.status !== "ferdig") {
    return sendJson(res, 404, { error: "Bildet er ikke restaurert ennå", code: "NO_RESULT" })
  }
  const bytes = kind === "original"
    ? await store.readOriginal(familyId, photoId)
    : await store.readResult(familyId, photoId)
  const mime = kind === "original" ? found.photo.mime : found.photo.resultMime
  const filename = kind === "original" ? found.photo.filename : resultDownloadName(found.photo)
  const download = url.searchParams.get("download") === "1"
  res.writeHead(200, {
    "content-type": mime || "application/octet-stream",
    "content-length": bytes.length,
    "cache-control": "private, no-store",
    "content-disposition": contentDisposition(filename, download),
    "x-content-type-options": "nosniff",
  })
  res.end(bytes)
}

function publicFamily(family) {
  const balance = balanceOf(family)
  return {
    id: family.id,
    name: family.name,
    createdAt: family.createdAt,
    credits: balance.total,
    balance,
    lots: (family.creditLots || []).filter((lot) => lot.remaining > 0).map((lot) => ({
      source: lot.source,
      planId: lot.planId,
      remaining: lot.remaining,
      expiresAt: lot.expiresAt || null,
    })),
    subscription: family.subscription,
    payments: family.payments,
    photos: family.photos.map((photo) => publicPhoto(family.id, photo)),
  }
}

function resultDownloadName(photo) {
  const ext = photo.resultMime === "image/png" ? ".png" : photo.resultMime === "image/webp" ? ".webp" : ".jpg"
  const stem = safeFilename(photo.filename).replace(/\.(jpe?g|png|webp)$/i, "") || "bilde"
  return `restaurert-${stem}${ext}`
}

const MAX_ARCHIVE = 80 * 1024 * 1024

async function sendArchive(store, res, familyId) {
  const family = await store.getFamily(familyId)
  if (!family) return sendJson(res, 404, { error: "Fant ikke familiealbumet", code: "NOT_FOUND" })
  const files = [{
    name: "lesmeg.txt",
    data: Buffer.from([
      `Fotoarven-album: ${family.name}`,
      "Originalfilene er lagret uendret.",
      "Resultatene ligger i mappen restaurert/.",
      "Dette er en lokal kopi. Testmodus, ingen ekte betaling.",
      "",
    ].join("\n"), "utf8"),
  }]
  let total = files[0].data.length
  for (const photo of family.photos) {
    const original = await store.readOriginal(familyId, photo.id)
    total += original.length
    if (total > MAX_ARCHIVE) {
      return sendJson(res, 413, {
        error: "Albumet er for stort til én zip. Last ned bildene enkeltvis.",
        code: "TOO_LARGE",
      })
    }
    files.push({
      name: `original/${photo.id.slice(0, 8)}-${safeFilename(photo.filename)}`,
      data: original,
    })
    if (photo.status !== "ferdig") continue
    let result
    try {
      result = await store.readResult(familyId, photo.id)
    } catch (error) {
      if (error.code === "ENOENT") continue
      throw error
    }
    total += result.length
    if (total > MAX_ARCHIVE) {
      return sendJson(res, 413, {
        error: "Albumet er for stort til én zip. Last ned bildene enkeltvis.",
        code: "TOO_LARGE",
      })
    }
    files.push({
      name: `restaurert/${photo.id.slice(0, 8)}-${resultDownloadName(photo)}`,
      data: result,
    })
  }
  const zip = zipStore(files)
  res.writeHead(200, {
    "content-type": "application/zip",
    "content-length": zip.length,
    "cache-control": "private, no-store",
    "content-disposition": contentDisposition(`${safeFilename(family.name)}.zip`, true),
    "x-content-type-options": "nosniff",
  })
  res.end(zip)
}

function publicPhoto(familyId, photo) {
  return {
    ...photo,
    originalUrl: `/api/families/${familyId}/photos/${photo.id}/original`,
    resultUrl: photo.status === "ferdig" ? `/api/families/${familyId}/photos/${photo.id}/result` : null,
  }
}

function publicCheckout(session) {
  return {
    id: session.id,
    familyId: session.familyId,
    planId: session.planId,
    amountOre: session.amountOre,
    currency: session.currency,
    provider: session.provider,
    label: session.label,
    mode: session.mode,
    status: session.status,
    providerRef: session.providerRef,
    createdAt: session.createdAt,
    paidAt: session.paidAt,
  }
}

async function handleStatic(res, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return sendJson(res, 404, { error: "Fant ikke siden", code: "NOT_FOUND" })
  }
  const rel = decoded.replace(/^\/+/, "")
  const requested = rel === "" ? "index.html" : rel
  if (requested.includes("\0") || requested.split("/").some((part) => part === "" || part === "." || part === ".." || part.startsWith("."))) {
    return sendJson(res, 404, { error: "Fant ikke siden", code: "NOT_FOUND" })
  }
  if (BLOCKED.has(requested.split("/")[0])) {
    return sendJson(res, 404, { error: "Fant ikke siden", code: "NOT_FOUND" })
  }
  const abs = path.resolve(ROOT, requested)
  if (abs !== path.join(ROOT, requested)) {
    return sendJson(res, 404, { error: "Fant ikke siden", code: "NOT_FOUND" })
  }
  const ext = path.extname(abs).toLowerCase()
  if (!TYPES[ext]) return sendJson(res, 404, { error: "Fant ikke siden", code: "NOT_FOUND" })
  try {
    const info = await stat(abs)
    if (!info.isFile()) throw new Error("not a file")
    const body = await readFile(abs)
    res.writeHead(200, {
      "content-type": TYPES[ext],
      "content-length": body.length,
      "x-content-type-options": "nosniff",
    })
    res.end(body)
  } catch {
    sendJson(res, 404, { error: "Fant ikke siden", code: "NOT_FOUND" })
  }
}

export function startServer({ port = 0, host = "127.0.0.1", dataDir, env = process.env, allowMock = false } = {}) {
  const app = createApp({ dataDir, env, allowMock })
  const server = http.createServer((req, res) => {
    app.handle(req, res).catch((error) => {
      console.error(error)
      if (!res.headersSent) sendError(res, error)
    })
  })
  return new Promise((resolve) => {
    server.listen(port, host, () => {
      const address = server.address()
      resolve({
        server,
        app,
        port: address.port,
        url: `http://${host}:${address.port}`,
      })
    })
  })
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4173)
  const dataDir = process.env.FOTOARVEN_DATA_DIR
    ? path.resolve(process.env.FOTOARVEN_DATA_DIR)
    : path.join(ROOT, "data")
  startServer({ port, dataDir, env: process.env, allowMock: process.env.FOTOARVEN_ALLOW_MOCK === "1" }).then(({ url }) => {
    console.log(`Fotoarven kjører på ${url}`)
    console.log("Betaling er låst til test/mock. Ingen ekte nøkler brukes.")
  })
}
