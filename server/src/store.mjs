import { randomBytes } from "node:crypto"
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises"
import path from "node:path"
import { getPlan } from "./pricing.mjs"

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

function fail(message, status, code) {
  const error = new Error(message)
  error.status = status
  error.code = code
  return error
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
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`
  await writeFile(tmp, JSON.stringify(value, null, 2))
  await rename(tmp, file)
}

export function safeFilename(name) {
  const base = path.basename(String(name || "bilde.jpg")).replace(/[^\w.\- æøåÆØÅ]+/g, "_")
  return base.slice(0, 80) || "bilde.jpg"
}

export function cleanCaption(value) {
  const text = String(value ?? "").replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim()
  if (text.length > 280) throw fail("Bildeteksten kan ha maks 280 tegn", 400, "BAD_CAPTION")
  return text
}

export function balanceOf(family, now = Date.now()) {
  let packs = 0
  let yearly = 0
  let nextExpiry = null
  for (const lot of family.creditLots || []) {
    if (!lot || lot.remaining <= 0) continue
    if (lot.expiresAt && Date.parse(lot.expiresAt) <= now) continue
    if (lot.source === "yearly") yearly += lot.remaining
    else packs += lot.remaining
    if (lot.expiresAt && (nextExpiry === null || Date.parse(lot.expiresAt) < Date.parse(nextExpiry))) {
      nextExpiry = lot.expiresAt
    }
  }
  return { total: packs + yearly, packs, yearly, nextExpiry }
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

  /** Leser, utløper årskreditter og lagrer hvis noe endret seg. Kalleren må holde locked(). */
  async _readReady(id) {
    const family = await this.readFamily(id)
    if (!family) return null
    if (this._prepare(family)) await this.writeFamily(family)
    return family
  }

  async getFamily(id) {
    return this.locked(() => this._readReady(id))
  }

  /**
   * Pakkekreditter utløper ikke. Familieår-kreditter faller bort når perioden er slutt.
   * Eldre album uten creditLots beholder saldoen som en pakke.
   */
  _prepare(family, now = Date.now()) {
    let changed = false
    if (!Array.isArray(family.creditLots)) {
      const legacy = Number.isFinite(family.credits) ? Math.max(0, Math.floor(family.credits)) : 0
      family.creditLots = legacy > 0 ? [{
        id: "legacy",
        source: "pack",
        planId: null,
        remaining: legacy,
        expiresAt: null,
        checkoutId: null,
        at: family.createdAt || new Date(now).toISOString(),
      }] : []
      changed = true
    }
    if (!Array.isArray(family.holds)) {
      family.holds = []
      changed = true
    }
    for (const lot of family.creditLots) {
      if (lot.remaining > 0 && lot.expiresAt && Date.parse(lot.expiresAt) <= now) {
        lot.remaining = 0
        lot.expiredAt = new Date(now).toISOString()
        changed = true
      }
    }
    const total = balanceOf(family, now).total
    if (family.credits !== total) {
      family.credits = total
      changed = true
    }
    const sub = family.subscription
    if (sub && sub.status !== "avsluttet" && sub.periodEnd && Date.parse(sub.periodEnd) <= now) {
      sub.status = "avsluttet"
      sub.autoRenew = false
      changed = true
    }
    return changed
  }

  _nextLot(family) {
    const open = (family.creditLots || []).filter((lot) => lot.remaining > 0)
    open.sort((a, b) => {
      const ae = a.expiresAt ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY
      const be = b.expiresAt ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY
      if (ae !== be) return ae - be
      return String(a.at || "").localeCompare(String(b.at || ""))
    })
    return open[0] || null
  }

  async writeFamily(family) {
    await writeJson(this.familyFile(family.id), family)
    return family
  }

  async createFamily(name) {
    const trimmed = String(name || "").trim()
    if (trimmed.length < 2 || trimmed.length > 80) {
      throw fail("Gi albumet et navn på 2 til 80 tegn", 400, "BAD_NAME")
    }
    const family = {
      id: newId(),
      name: trimmed,
      createdAt: new Date().toISOString(),
      credits: 0,
      creditLots: [],
      holds: [],
      subscription: null,
      payments: [],
      photos: [],
    }
    await this.writeFamily(family)
    return family
  }

  async deleteFamily(id) {
    return this.locked(async () => {
      const family = await this.readFamily(id)
      if (!family) return false
      await rm(this.familyDir(id), { recursive: true, force: true })
      const all = await readJson(this.checkoutFile(), {})
      let changed = false
      for (const [key, session] of Object.entries(all)) {
        if (session.familyId === id) {
          delete all[key]
          changed = true
        }
      }
      if (changed) await writeJson(this.checkoutFile(), all)
      return true
    })
  }

  async saveCheckout(session) {
    return this.locked(() => this.writeCheckout(session))
  }

  /** Kalleren må holde locked(). */
  async writeCheckout(session) {
    assertId(session.id)
    const all = await readJson(this.checkoutFile(), {})
    all[session.id] = session
    await writeJson(this.checkoutFile(), all)
    return session
  }

  async getCheckout(id) {
    assertId(id)
    const all = await readJson(this.checkoutFile(), {})
    return all[id] || null
  }

  /** Kalleren må holde locked(). Kreditter gis én gang per kasse-id. */
  async grantPlan(session) {
    const plan = getPlan(session.planId)
    const family = await this._readReady(session.familyId)
    if (!family) throw fail("Fant ikke familiealbumet", 404, "NOT_FOUND")
    if (family.payments.some((payment) => payment.checkoutId === session.id)) return family
    const now = new Date()
    const lot = {
      id: session.id,
      source: plan.kind === "yearly" ? "yearly" : "pack",
      planId: plan.id,
      remaining: plan.photos,
      expiresAt: null,
      checkoutId: session.id,
      at: session.paidAt || now.toISOString(),
    }
    family.creditLots.push(lot)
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
      const currentEnd = family.subscription?.periodEnd ? new Date(family.subscription.periodEnd) : null
      const stillActive = Boolean(
        family.subscription
        && family.subscription.status !== "avsluttet"
        && currentEnd
        && currentEnd > now,
      )
      const base = stillActive ? currentEnd : now
      const end = new Date(base.getTime())
      end.setFullYear(end.getFullYear() + 1)
      const keepRenew = Boolean(stillActive && family.subscription.autoRenew)
      family.subscription = {
        planId: plan.id,
        status: "aktiv",
        autoRenew: keepRenew,
        periodStart: (stillActive && family.subscription.periodStart
          ? new Date(family.subscription.periodStart)
          : now
        ).toISOString(),
        periodEnd: end.toISOString(),
        provider: session.provider,
        providerRef: session.providerRef,
      }
      for (const item of family.creditLots) {
        if (item.source === "yearly" && item.remaining > 0) item.expiresAt = end.toISOString()
      }
    }
    this._prepare(family, now.getTime())
    await this.writeFamily(family)
    return family
  }

  async setAutoRenew(id, on) {
    return this.locked(async () => {
      const family = await this._readReady(id)
      if (!family?.subscription) {
        throw fail("Ingen familieår å endre. Bildepakker er engangskjøp og har ingen fornyelse.", 409, "NO_SUBSCRIPTION")
      }
      if (family.subscription.status === "avsluttet") {
        throw fail("Familieåret er utløpt. Kjøp et nytt år hvis du vil fortsette.", 409, "SUBSCRIPTION_ENDED")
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
      const family = await this._readReady(id)
      if (!family?.subscription) {
        throw fail("Ingen familieår å avslutte. Bildepakker er engangskjøp og har ingen fornyelse.", 409, "NO_SUBSCRIPTION")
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
      const family = await this._readReady(id)
      if (!family) throw fail("Fant ikke familiealbumet", 404, "NOT_FOUND")
      const lot = this._nextLot(family)
      if (!lot) throw fail("Ingen restaureringer igjen. Kjøp en pakke eller et familieår.", 402, "NO_CREDITS")
      lot.remaining -= 1
      const holdId = newId()
      family.holds.push({ id: holdId, lotId: lot.id, at: new Date().toISOString() })
      this._prepare(family)
      await this.writeFamily(family)
      return { family, holdId }
    })
  }

  async refund(id, holdId) {
    return this.locked(async () => {
      const family = await this._readReady(id)
      if (!family) return null
      const index = family.holds.findIndex((hold) => hold.id === holdId)
      if (index < 0) return family
      const [hold] = family.holds.splice(index, 1)
      const lot = family.creditLots.find((item) => item.id === hold.lotId)
      if (lot) lot.remaining += 1
      this._prepare(family)
      await this.writeFamily(family)
      return family
    })
  }

  photoDir(familyId, photoId) {
    assertId(photoId)
    return path.join(this.familyDir(familyId), "photos", photoId)
  }

  async addPhoto(familyId, { filename, bytes, mime }) {
    return this.locked(async () => {
      const family = await this._readReady(familyId)
      if (!family) throw fail("Fant ikke familiealbumet", 404, "NOT_FOUND")
      const photo = {
        id: newId(),
        filename: safeFilename(filename),
        caption: "",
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
        orientationCorrected: false,
        error: null,
      }
      const dir = this.photoDir(familyId, photo.id)
      await mkdir(dir, { recursive: true })
      await writeFile(path.join(dir, "original"), bytes)
      family.photos.push(photo)
      await this.writeFamily(family)
      return { family, photo }
    })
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

  async saveResult(familyId, photoId, { bytes, mime, meta }, { holdId } = {}) {
    return this.locked(async () => {
      const family = await this._readReady(familyId)
      const photo = family?.photos.find((item) => item.id === photoId)
      if (!photo) throw fail("Fant ikke bildet", 404, "NOT_FOUND")
      await writeFile(path.join(this.photoDir(familyId, photoId), "result"), bytes)
      if (holdId) {
        const index = family.holds.findIndex((hold) => hold.id === holdId)
        if (index >= 0) family.holds.splice(index, 1)
      }
      photo.status = "ferdig"
      photo.resultMime = mime
      photo.resultBytes = bytes.length
      photo.backend = meta.backend
      photo.steps = meta.steps
      photo.width = meta.width || null
      photo.height = meta.height || null
      photo.orientationCorrected = Boolean(meta.orientationCorrected)
      photo.error = null
      photo.updatedAt = new Date().toISOString()
      this._prepare(family)
      await this.writeFamily(family)
      return { family, photo }
    })
  }

  async setCaption(familyId, photoId, caption) {
    const text = cleanCaption(caption)
    assertId(photoId)
    return this.locked(async () => {
      const family = await this._readReady(familyId)
      if (!family) return null
      const photo = family.photos.find((item) => item.id === photoId)
      if (!photo) return null
      photo.caption = text
      photo.updatedAt = new Date().toISOString()
      await this.writeFamily(family)
      return { family, photo }
    })
  }

  async deletePhoto(familyId, photoId) {
    return this.locked(async () => {
      const family = await this._readReady(familyId)
      if (!family) return null
      assertId(photoId)
      const index = family.photos.findIndex((item) => item.id === photoId)
      if (index < 0) return null
      family.photos.splice(index, 1)
      await this.writeFamily(family)
      await rm(this.photoDir(familyId, photoId), { recursive: true, force: true })
      return family
    })
  }
}
