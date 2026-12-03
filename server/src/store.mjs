import { randomBytes } from "node:crypto"
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises"
import path from "node:path"

function newId() {
  return randomBytes(12).toString("hex")
}

export function assertId(id) {
  if (!/^[a-f0-9]{24}$/.test(String(id || ""))) {
    const error = new Error("Ugyldig id")
    error.code = "BAD_ID"
    error.status = 400
    throw error
  }
}

async function readJson(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"))
  } catch (error) {
    if (error.code === "ENOENT") return fallback
    throw error
  }
}

async function writeJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2))
  await rename(tmp, file)
}

export function safeFilename(name) {
  const base = path.basename(String(name || "bilde.jpg")).replace(/[^\w.\- æøåÆØÅ]+/g, "_")
  return base.slice(0, 80) || "bilde.jpg"
}

export class AlbumStore {
  constructor(root) {
    this.root = root
    this._tail = Promise.resolve()
  }

  locked(fn) {
    const run = this._tail.then(fn, fn)
    this._tail = run.then(() => undefined, () => undefined)
    return run
  }

  familyDir(id) {
    assertId(id)
    return path.join(this.root, "families", id)
  }

  familyFile(id) {
    return path.join(this.familyDir(id), "family.json")
  }

  checkoutFile() {
    return path.join(this.root, "checkouts.json")
  }

  async readFamily(id) {
    return readJson(this.familyFile(id), null)
  }

  async getFamily(id) {
    const family = await this.readFamily(id)
    if (!family) return null
    return this.withExpiredSubscription(family)
  }

  withExpiredSubscription(family) {
    const sub = family.subscription
    if (sub && sub.status !== "avsluttet" && sub.periodEnd && Date.parse(sub.periodEnd) < Date.now()) {
      sub.status = "avsluttet"
      sub.autoRenew = false
    }
    return family
  }

  async writeFamily(family) {
    await writeJson(this.familyFile(family.id), family)
    return family
  }

  async createFamily(name) {
    const trimmed = String(name || "").trim()
    if (trimmed.length < 2 || trimmed.length > 80) {
      const error = new Error("Gi albumet et navn på 2 til 80 tegn")
      error.status = 400
      error.code = "BAD_NAME"
      throw error
    }
    const family = {
      id: newId(),
      name: trimmed,
      createdAt: new Date().toISOString(),
      credits: 0,
      subscription: null,
      payments: [],
      photos: [],
    }
    await this.writeFamily(family)
    return family
  }

  async deleteFamily(id) {
    const family = await this.getFamily(id)
    if (!family) return false
    await rm(this.familyDir(id), { recursive: true, force: true })
    const all = await readJson(this.checkoutFile(), {})
    for (const [key, session] of Object.entries(all)) {
      if (session.familyId === id) delete all[key]
    }
    await writeJson(this.checkoutFile(), all)
    return true
  }

  async saveCheckout(session) {
    const all = await readJson(this.checkoutFile(), {})
    all[session.id] = session
    await writeJson(this.checkoutFile(), all)
    return session
  }

  async writeCheckout(session) {
    return this.saveCheckout(session)
  }

  async getCheckout(id) {
    assertId(id)
    const all = await readJson(this.checkoutFile(), {})
    return all[id] || null
  }

  /** Caller must hold locked(). */
  async grantPlan(session) {
    const { getPlan } = await import("./pricing.mjs")
    const plan = getPlan(session.planId)
    const family = await this.readFamily(session.familyId)
    if (!family) {
      const error = new Error("Fant ikke familiealbumet")
      error.status = 404
      throw error
    }
    if (family.payments.some((payment) => payment.checkoutId === session.id)) {
      return family
    }
    family.credits += plan.photos
    family.payments.push({
      checkoutId: session.id,
      planId: plan.id,
      planName: plan.name,
      amountOre: plan.priceOre,
      currency: "NOK",
      provider: session.provider,
      providerRef: session.providerRef,
      mode: "test",
      at: session.paidAt,
    })
    if (plan.kind === "yearly") {
      const now = new Date()
      const currentEnd = family.subscription?.periodEnd ? new Date(family.subscription.periodEnd) : null
      const base = currentEnd && currentEnd > now ? currentEnd : now
      const end = new Date(base)
      end.setFullYear(end.getFullYear() + 1)
      family.subscription = {
        planId: plan.id,
        status: "aktiv",
        autoRenew: false,
        periodStart: (family.subscription?.periodStart && currentEnd && currentEnd > now
          ? new Date(family.subscription.periodStart)
          : now
        ).toISOString(),
        periodEnd: end.toISOString(),
        provider: session.provider,
        providerRef: session.providerRef,
      }
    }
    await this.writeFamily(family)
    return family
  }

  async setAutoRenew(id, on) {
    return this.locked(async () => {
      const family = await this.readFamily(id)
      if (!family?.subscription) {
        const error = new Error("Ingen familieår å endre")
        error.status = 409
        error.code = "NO_SUBSCRIPTION"
        throw error
      }
      family.subscription.autoRenew = Boolean(on)
      if (on) {
        if (family.subscription.status === "avsluttes") family.subscription.status = "aktiv"
      } else if (family.subscription.status === "aktiv") {
        family.subscription.status = "avsluttes"
      }
      await this.writeFamily(family)
      return family
    })
  }

  async cancelRenewal(id) {
    return this.locked(async () => {
      const family = await this.readFamily(id)
      if (!family?.subscription) {
        const error = new Error("Ingen familieår å avslutte. Bildepakker er engangskjøp og har ingen fornyelse.")
        error.status = 409
        error.code = "NO_SUBSCRIPTION"
        throw error
      }
      const already = family.subscription.autoRenew === false && family.subscription.status !== "aktiv"
      family.subscription.autoRenew = false
      if (family.subscription.status === "aktiv") family.subscription.status = "avsluttes"
      await this.writeFamily(family)
      return { family, already }
    })
  }

  async tryConsume(id) {
    return this.locked(async () => {
      const family = await this.readFamily(id)
      if (!family) {
        const error = new Error("Fant ikke familiealbumet")
        error.status = 404
        error.code = "NOT_FOUND"
        throw error
      }
      if (family.credits < 1) {
        const error = new Error("Ingen restaureringer igjen. Kjøp en pakke eller et familieår.")
        error.status = 402
        error.code = "NO_CREDITS"
        throw error
      }
      family.credits -= 1
      await this.writeFamily(family)
      return family
    })
  }

  async refund(id) {
    return this.locked(async () => {
      const family = await this.readFamily(id)
      if (!family) return null
      family.credits += 1
      await this.writeFamily(family)
      return family
    })
  }

  photoDir(familyId, photoId) {
    assertId(photoId)
    return path.join(this.familyDir(familyId), "photos", photoId)
  }

  async addPhoto(familyId, { filename, bytes, mime }) {
    const family = await this.getFamily(familyId)
    if (!family) {
      const error = new Error("Fant ikke familiealbumet")
      error.status = 404
      error.code = "NOT_FOUND"
      throw error
    }
    const photo = {
      id: newId(),
      filename: safeFilename(filename),
      mime,
      bytes: bytes.length,
      createdAt: new Date().toISOString(),
      status: "lagret",
      resultMime: null,
      resultBytes: null,
      backend: null,
      steps: [],
      width: null,
      height: null,
      error: null,
    }
    const dir = this.photoDir(familyId, photo.id)
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, "original"), bytes)
    family.photos.push(photo)
    await this.writeFamily(family)
    return { family, photo }
  }

  async getPhoto(familyId, photoId) {
    const family = await this.getFamily(familyId)
    if (!family) return null
    const photo = family.photos.find((item) => item.id === photoId) || null
    return photo ? { family, photo } : null
  }

  async readOriginal(familyId, photoId) {
    return readFile(path.join(this.photoDir(familyId, photoId), "original"))
  }

  async readResult(familyId, photoId) {
    return readFile(path.join(this.photoDir(familyId, photoId), "result"))
  }

  async saveResult(familyId, photoId, { bytes, mime, meta }) {
    return this.locked(async () => {
      const family = await this.readFamily(familyId)
      const photo = family?.photos.find((item) => item.id === photoId)
      if (!photo) {
        const error = new Error("Fant ikke bildet")
        error.status = 404
        throw error
      }
      await writeFile(path.join(this.photoDir(familyId, photoId), "result"), bytes)
      photo.status = "ferdig"
      photo.resultMime = mime
      photo.resultBytes = bytes.length
      photo.backend = meta.backend
      photo.steps = meta.steps
      photo.width = meta.width || null
      photo.height = meta.height || null
      photo.error = null
      photo.updatedAt = new Date().toISOString()
      await this.writeFamily(family)
      return { family, photo }
    })
  }

  async deletePhoto(familyId, photoId) {
    return this.locked(async () => {
      const family = await this.readFamily(familyId)
      if (!family) return null
      const index = family.photos.findIndex((item) => item.id === photoId)
      if (index < 0) return null
      family.photos.splice(index, 1)
      await this.writeFamily(family)
      await rm(this.photoDir(familyId, photoId), { recursive: true, force: true })
      return family
    })
  }
}
