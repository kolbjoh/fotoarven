const FAMILY_KEY = "fotoarven.familieId"

export function rememberFamily(id) {
  if (id) localStorage.setItem(FAMILY_KEY, id)
  else localStorage.removeItem(FAMILY_KEY)
}

export function savedFamilyId() {
  const fromQuery = new URLSearchParams(location.search).get("familie")
  if (fromQuery && /^[a-f0-9]{24}$/.test(fromQuery)) {
    rememberFamily(fromQuery)
    return fromQuery
  }
  return localStorage.getItem(FAMILY_KEY) || ""
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]))
}

async function api(pathname, options = {}) {
  const response = await fetch(pathname, {
    method: options.method || "GET",
    headers: options.body ? { "content-type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const text = await response.text()
  let data = null
  if (text) {
    try {
      data = JSON.parse(text)
    } catch {
      const error = new Error("Tjenesten svarte med noe som ikke var JSON")
      error.code = "BAD_RESPONSE"
      throw error
    }
  }
  if (!response.ok) {
    const error = new Error(data?.error || "Noe gikk galt")
    error.code = data?.code
    throw error
  }
  return data
}

function kroner(amount) {
  return `${new Intl.NumberFormat("nb-NO").format(amount)} kr`
}

function when(iso) {
  if (!iso) return ""
  return new Intl.DateTimeFormat("nb-NO", { dateStyle: "long" }).format(new Date(iso))
}

function creditText(family) {
  const balance = family.balance || { total: family.credits, packs: 0, yearly: 0, nextExpiry: null }
  let text = `${balance.total} restaureringer igjen`
  if (balance.packs && balance.yearly) {
    text += `: ${balance.packs} fra pakker uten utløp, og ${balance.yearly} fra familieår`
  } else if (balance.yearly) {
    text += ", fra familieår og gyldige ut perioden"
  } else if (balance.packs) {
    text += ", fra pakker som ikke går ut på dato"
  }
  if (balance.nextExpiry) text += `. Neste utløp ${when(balance.nextExpiry)}`
  return `${text}.`
}

function stepFields() {
  return `
    <div class="steps restore-steps">
      <label><input type="checkbox" value="scratch" checked> Riper og flak</label>
      <label><input type="checkbox" value="face" checked> Ansikt</label>
      <label><input type="checkbox" value="upscale" checked> Oppskalering</label>
      <label><input type="checkbox" value="colorize" checked> Fargelegging</label>
    </div>
    <details style="margin-top:12px">
      <summary>Avansert: velg backend</summary>
      <div class="steps" style="margin-top:8px">
        <label><input type="radio" name="backend" value="classical" checked> Klassisk pipeline, med DeOldify hvis modellfilen finnes</label>
        <label><input type="radio" name="backend" value="open"> Lokale åpne modeller (Real-ESRGAN, GFPGAN/CodeFormer)</label>
      </div>
    </details>`
}

function selectedSteps(root) {
  return [...root.querySelectorAll(".restore-steps input[type=checkbox]:checked")].map((box) => box.value)
}

let compareResizeBound = false

function bindCompareResize() {
  if (compareResizeBound) return
  compareResizeBound = true
  window.addEventListener("resize", () => {
    for (const box of document.querySelectorAll("[data-compare]")) box._apply?.()
  })
}

export async function mountPrices(root) {
  root.innerHTML = `<p class="status">Henter priser …</p>`
  try {
    const pricing = await api("/api/pricing")
    root.innerHTML = pricing.plans.map((plan) => `
      <article class="card plan ${plan.kind === "yearly" ? "year" : ""}">
        <h3>${esc(plan.name)}</h3>
        <div class="price">${esc(plan.priceLabel)}</div>
        <div class="per">${plan.kind === "yearly" ? "per år · " : ""}${esc(plan.perPhotoLabel)}</div>
        <p>${esc(plan.blurb)} ${plan.photos} restaureringer${plan.kind === "yearly" ? ", gyldige i perioden." : ". De går ikke ut på dato av seg selv."}</p>
        <a class="btn" href="album.html?kjop=${esc(plan.id)}">Velg ${esc(plan.name)}</a>
      </article>
    `).join("")
    const example = document.getElementById("uke-eksempel")
    if (example) {
      example.textContent = `Et trekk på ${pricing.weeklyExample.weeklyUsd.toString().replace(".", ",")} amerikanske dollar hver uke i ${pricing.weeklyExample.weeks} uker blir ${kroner(pricing.weeklyExample.yearlyNok)} med kursanslaget ${pricing.weeklyExample.usdToNok.toString().replace(".", ",")} kroner per dollar (${pricing.weeklyExample.asOf}).`
    }
  } catch (error) {
    root.innerHTML = `<p class="status error">${esc(error.message)}</p>`
  }
}

export function mountCompare(root, beforeUrl, afterUrl) {
  bindCompareResize()
  root.innerHTML = `
    <p class="note">Dra i skillet, eller bruk piltastene.</p>
    <div class="compare" data-compare tabindex="0" role="slider" aria-label="Sammenlign før og etter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="50">
      <img class="after" alt="Etter restaurering" draggable="false" src="${esc(afterUrl)}">
      <div class="top"><img class="before" alt="Originalbilde" draggable="false" src="${esc(beforeUrl)}"></div>
      <div class="handle"></div>
      <div class="tag-abs l">Før</div>
      <div class="tag-abs r">Etter</div>
    </div>`
  const box = root.querySelector("[data-compare]")
  const top = box.querySelector(".top")
  const before = box.querySelector(".before")
  const handle = box.querySelector(".handle")
  let fraction = 0.5
  const apply = () => {
    const clamped = Math.max(0.02, Math.min(0.98, fraction))
    fraction = clamped
    const width = box.clientWidth || 1
    top.style.width = `${clamped * 100}%`
    before.style.setProperty("--full", `${width}px`)
    before.style.width = `${width}px`
    handle.style.left = `calc(${clamped * 100}% - 1px)`
    box.setAttribute("aria-valuenow", String(Math.round(clamped * 100)))
  }
  box._apply = apply
  let drag = false
  const move = (clientX) => {
    const rect = box.getBoundingClientRect()
    if (!rect.width) return
    fraction = (clientX - rect.left) / rect.width
    apply()
  }
  box.addEventListener("pointerdown", (event) => {
    if (event.target.closest && event.button !== undefined && event.button > 0) return
    event.preventDefault()
    drag = true
    try { box.setPointerCapture(event.pointerId) } catch { /* eldre nettlesere */ }
    move(event.clientX)
  })
  box.addEventListener("pointermove", (event) => { if (drag) move(event.clientX) })
  box.addEventListener("pointerup", () => { drag = false })
  box.addEventListener("pointercancel", () => { drag = false })
  box.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft") fraction -= 0.05
    else if (event.key === "ArrowRight") fraction += 0.05
    else if (event.key === "Home") fraction = 0.02
    else if (event.key === "End") fraction = 0.98
    else return
    event.preventDefault()
    apply()
  })
  before.addEventListener("load", apply)
  apply()
}

const STEP_LABELS = {
  scratch: "Riper og flak",
  face: "Ansikt",
  upscale: "Oppskalering",
  colorize: "Fargelegging",
}

const BACKEND_LABELS = {
  classical: "klassisk",
  open: "åpne modeller",
  mock: "test",
}

function stepList(steps) {
  if (!steps?.length) return ""
  return `<ul class="steps-done">${steps.map((step) => `<li><b>${esc(STEP_LABELS[step.step] || step.step)}</b> · ${step.applied === false ? "ikke kjørt" : "kjørt"}${step.model ? ` · ${esc(step.model)}` : ""}${step.note ? ` · ${esc(step.note)}` : ""}</li>`).join("")}</ul>`
}

function orientationNote(photo) {
  if (!photo?.orientationCorrected) return ""
  return `<p class="note">Resultatet er snudd etter EXIF, så det vises rett vei. Originalfilen er urørt.</p>`
}

async function filePayload(file) {
  const dataBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1] || "")
    reader.onerror = () => reject(reader.error || new Error("Kunne ikke lese filen"))
    reader.readAsDataURL(file)
  })
  return { filename: file.name, dataBase64 }
}

export async function mountRestore(root) {
  const familyId = savedFamilyId()
  root.innerHTML = `
    <div class="card">
      <h2>Last opp ett eller flere bilder</h2>
      <p class="lead">Bildene sendes til Fotoarven, til forskjell fra gratisverktøyene. Originalen og resultatet blir liggende i albumet til du sletter dem. Én kjøring bruker én restaurering. Har du færre restaureringer enn bilder, stopper køen når saldoen er tom.</p>
      <p class="status" id="restore-status" aria-live="polite"></p>
      <div class="row" style="margin-bottom:12px">
        <button class="btn secondary small" type="button" data-sample="samples/bjornson-gruppe.jpg" data-name="bjornson-gruppe.jpg">Prøv Bjørnson-gruppen</button>
        <button class="btn secondary small" type="button" data-sample="samples/paus-familie.jpg" data-name="paus-familie.jpg">Prøv Paus-familien</button>
      </div>
      <div class="drop" id="restore-drop" tabindex="0" role="button">Slipp JPEG, PNG eller WebP her, eller <b>klikk for å velge</b>. Flere filer går i kø.</div>
      <input id="restore-file" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden>
      <div style="margin-top:14px">${stepFields()}</div>
      <div class="row" style="margin-top:14px">
        <button class="btn" id="restore-run" type="button" disabled>Restaurer og legg i albumet</button>
        <a class="btn secondary" href="album.html${familyId ? `?familie=${encodeURIComponent(familyId)}` : ""}">Til albumet</a>
      </div>
      <div id="restore-preview"></div>
      <div id="restore-result"></div>
    </div>`

  const status = root.querySelector("#restore-status")
  const run = root.querySelector("#restore-run")
  let pending = []
  let credits = 0
  let previewUrl = ""

  const refreshCredits = async () => {
    if (!familyId) {
      status.textContent = "Opprett et familiealbum og kjøp en pakke før du restaurerer."
      return
    }
    try {
      const data = await api(`/api/families/${familyId}`)
      credits = data.family.credits
      status.textContent = `${data.family.name}: ${creditText(data.family)}`
      run.disabled = !(pending.length && credits > 0)
    } catch (error) {
      status.classList.add("error")
      status.textContent = error.message
    }
  }

  const arm = (files) => {
    pending = [...files].filter(Boolean)
    if (previewUrl) URL.revokeObjectURL(previewUrl)
    previewUrl = pending[0] ? URL.createObjectURL(pending[0]) : ""
    run.disabled = !(pending.length && credits > 0)
    const preview = root.querySelector("#restore-preview")
    preview.innerHTML = previewUrl
      ? `<img alt="Valgt original" src="${previewUrl}" style="max-width:100%;margin-top:14px;border-radius:10px">`
      : ""
    status.classList.remove("error")
    const names = pending.map((file) => file.name).join(", ")
    status.textContent = familyId
      ? `${pending.length} ${pending.length === 1 ? "bilde" : "bilder"} klart: ${names}. ${credits} restaureringer igjen.`
      : "Bildet er valgt, men du trenger et album med restaureringer igjen."
  }

  const input = root.querySelector("#restore-file")
  const drop = root.querySelector("#restore-drop")
  drop.onclick = () => input.click()
  drop.onkeydown = (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault()
      input.click()
    }
  }
  drop.ondragover = (event) => { event.preventDefault(); drop.classList.add("over") }
  drop.ondragleave = () => drop.classList.remove("over")
  drop.ondrop = (event) => {
    event.preventDefault()
    drop.classList.remove("over")
    if (event.dataTransfer.files.length) arm(event.dataTransfer.files)
  }
  input.onchange = () => { if (input.files.length) arm(input.files) }

  for (const button of root.querySelectorAll("[data-sample]")) {
    button.onclick = async () => {
      status.classList.remove("error")
      status.textContent = "Henter eksempelbildet …"
      try {
        const response = await fetch(button.dataset.sample)
        if (!response.ok) throw new Error("Eksempelbildet kunne ikke hentes")
        const blob = await response.blob()
        arm([new File([blob], button.dataset.name, { type: blob.type || "image/jpeg" })])
      } catch (error) {
        status.classList.add("error")
        status.textContent = error.message
      }
    }
  }

  run.onclick = async () => {
    if (!pending.length || !familyId || run.dataset.busy === "1") return
    const steps = selectedSteps(root)
    if (!steps.length) {
      status.classList.add("error")
      status.textContent = "Velg minst ett steg."
      return
    }
    const backend = root.querySelector("input[name=backend]:checked").value
    const files = pending.slice()
    run.dataset.busy = "1"
    run.disabled = true
    status.classList.remove("error")
    let done = 0
    let last = null
    try {
      for (const file of files) {
        if (credits < 1) {
          status.classList.add("error")
          status.textContent = done
            ? `${done} av ${files.length} er restaurert. Ingen restaureringer igjen til resten.`
            : "Ingen restaureringer igjen. Kjøp en pakke eller et familieår."
          break
        }
        status.textContent = `Restaurerer ${done + 1} av ${files.length}: ${file.name}`
        const payload = await filePayload(file)
        const uploaded = await api(`/api/families/${familyId}/photos`, { method: "POST", body: payload })
        const restored = await api(`/api/families/${familyId}/photos/${uploaded.photo.id}/restore`, {
          method: "POST",
          body: { steps, backend },
        })
        credits = restored.family.credits
        done += 1
        last = { uploaded, restored }
      }
      if (last) {
        const result = root.querySelector("#restore-result")
        result.innerHTML = `<h3 style="margin-top:16px">Før og etter</h3><div id="cmp"></div>${orientationNote(last.restored.photo)}${stepList(last.restored.photo.steps)}
          <div class="row" style="margin-top:10px">
            <a class="btn secondary" href="${last.uploaded.photo.originalUrl}?download=1">Last ned original</a>
            <a class="btn secondary" href="${last.restored.photo.resultUrl}?download=1">Last ned resultat</a>
            <a class="btn secondary" href="album.html?familie=${encodeURIComponent(familyId)}&bilde=${encodeURIComponent(last.restored.photo.id)}">Åpne i albumet</a>
          </div>`
        mountCompare(result.querySelector("#cmp"), last.uploaded.photo.originalUrl, last.restored.photo.resultUrl)
      }
      if (done === files.length) {
        status.classList.remove("error")
        status.textContent = `Ferdig. ${done} ${done === 1 ? "bilde" : "bilder"} ligger i albumet. ${credits} restaureringer igjen.`
      }
    } catch (error) {
      status.classList.add("error")
      status.textContent = done
        ? `${error.message} ${done} ${done === 1 ? "bilde ble" : "bilder ble"} lagt i albumet. Du kan prøve igjen derfra uten å laste opp på nytt.`
        : `${error.message} Bildet ligger i albumet hvis opplastingen rakk å bli ferdig, og du kan kjøre restaureringen derfra.`
    } finally {
      run.dataset.busy = "0"
      run.disabled = !(pending.length && credits > 0)
    }
  }

  await refreshCredits()
}

function subscriptionBlock(family) {
  const sub = family.subscription
  if (!sub) {
    return `<p>Ingen familieår. Bildepakker er engangskjøp og har ingen fornyelse å skru av.</p>`
  }
  if (sub.status === "avsluttet") {
    return `<p><b>Familieår</b> utløp ${esc(when(sub.periodEnd))}. Ubrukte årskreditter er falt bort. Pakkekreditter blir stående. <a href="priser.html">Se priser</a></p>`
  }
  const renew = sub.autoRenew
    ? "Fornyelse er på. I denne testversjonen sendes likevel ingen trekk."
    : "Fornyelse er av. Du blir ikke trukket når perioden er slutt."
  return `
    <p><b>Familieår</b> til ${esc(when(sub.periodEnd))}. Status: ${esc(sub.status)}. ${renew}</p>
    <div class="row" style="margin-top:8px">
      <button class="btn" type="button" id="cancel-renew">Skru av fornyelse</button>
      ${sub.autoRenew ? "" : `<button class="btn secondary" type="button" id="enable-renew">Skru på fornyelse</button>`}
    </div>`
}

function paymentTable(family) {
  if (!family.payments?.length) return `<p class="note">Ingen testkvitteringer ennå.</p>`
  return `
    <h3 class="section-title">Testkvitteringer</h3>
    <p class="note">Ingenting er trukket fra et kort eller fra Vipps. Referansene er fra testkassen.</p>
    <div class="table-wrap"><table>
      <thead><tr><th>Dato</th><th>Plan</th><th>Beløp</th><th>Måte</th><th>Referanse</th></tr></thead>
      <tbody>
        ${family.payments.map((payment) => `<tr>
          <td>${esc(when(payment.at))}</td>
          <td>${esc(payment.planName)}</td>
          <td>${esc(kroner((payment.amountOre || 0) / 100))}</td>
          <td>${esc(payment.provider)} · ${esc(payment.mode)}</td>
          <td class="mono">${esc(payment.providerRef)}</td>
        </tr>`).join("")}
      </tbody>
    </table></div>`
}

export async function mountAlbum(root) {
  let familyId = savedFamilyId()
  let flash = ""

  const paint = async () => {
    const params = new URLSearchParams(location.search)
    const wantedPlan = params.get("kjop")
    if (!familyId) {
      root.innerHTML = `
        <div class="card">
          <h2>Opprett familiealbum</h2>
          <p class="lead">Albumet er familiens. Lenken er tilgangen i denne versjonen – det er ikke en ferdig innlogging, og det står i personvernutkastet.</p>
          <form id="create-family" class="stack">
            <label for="family-name">Navn på albumet</label>
            <div class="row">
              <input id="family-name" type="text" name="name" required minlength="2" maxlength="80" placeholder="For eksempel Halle-familien" autocomplete="off">
              <button class="btn" type="submit">Opprett album</button>
            </div>
          </form>
          <p class="status" id="album-status" aria-live="polite">${esc(flash)}</p>
        </div>`
      root.querySelector("#create-family").onsubmit = async (event) => {
        event.preventDefault()
        const status = root.querySelector("#album-status")
        status.classList.remove("error")
        try {
          const data = await api("/api/families", { method: "POST", body: { name: event.target.name.value } })
          rememberFamily(data.family.id)
          familyId = data.family.id
          const next = new URL(location.href)
          next.searchParams.set("familie", familyId)
          history.replaceState(null, "", next)
          flash = ""
          await paint()
        } catch (error) {
          status.classList.add("error")
          status.textContent = error.message
        }
      }
      return
    }

    let family
    try {
      family = (await api(`/api/families/${familyId}`)).family
    } catch (error) {
      if (error.code === "NOT_FOUND" || error.code === "BAD_ID") {
        rememberFamily("")
        familyId = ""
        flash = "Fant ikke albumet på denne lenken. Opprett et nytt, eller åpne lenken du fikk."
        await paint()
        return
      }
      root.innerHTML = `<p class="status error">${esc(error.message)}</p>`
      return
    }

    const albumLink = `${location.origin}${location.pathname}?familie=${family.id}`
    root.innerHTML = `
      <div class="card">
        <h2>${esc(family.name)}</h2>
        <p class="lead">${esc(creditText(family))} Originaler og resultater kan lastes ned. Filene tilhører familien.</p>
        ${subscriptionBlock(family)}
        <label for="album-link">Albumlenke. Den som har lenken, kan åpne albumet.</label>
        <div class="row" style="margin-top:6px">
          <input id="album-link" type="text" readonly value="${esc(albumLink)}">
          <button class="btn secondary" type="button" id="copy-link">Kopier albumlenke</button>
        </div>
        <div id="checkout"></div>
        <div class="row" style="margin-top:12px">
          <a class="btn secondary" href="priser.html">Se priser</a>
          <a class="btn secondary" href="restaurer.html?familie=${esc(family.id)}">Restaurer et bilde</a>
          <a class="btn secondary" href="/api/families/${esc(family.id)}/archive">Last ned albumet</a>
          <button class="btn danger" type="button" id="delete-family">Slett hele albumet</button>
        </div>
        ${paymentTable(family)}
        <p class="status" id="album-status" aria-live="polite">${esc(flash)}</p>
      </div>
      <div class="card">
        <h2>Bilder</h2>
        <div id="photos">${family.photos.length ? "" : `<p class="note">Ingen bilder ennå. <a href="restaurer.html?familie=${esc(family.id)}">Gå til restaurering</a>. Du kan legge flere i kø.</p>`}</div>
        <div id="detail"></div>
      </div>`

    const setStatus = (message, isError) => {
      const node = root.querySelector("#album-status")
      if (!node) return
      node.classList.toggle("error", Boolean(isError))
      node.textContent = message
    }

    root.querySelector("#copy-link").onclick = async () => {
      const input = root.querySelector("#album-link")
      input.focus()
      input.select()
      try {
        await navigator.clipboard.writeText(input.value)
        setStatus("Albumlenken er kopiert.", false)
      } catch {
        setStatus("Lenken er merket. Kopier den med tastaturet.", false)
      }
    }

    const photos = root.querySelector("#photos")
    const openDetail = (photo) => {
      const detail = root.querySelector("#detail")
      const compare = photo.resultUrl
        ? `<h3 class="section-title">${esc(photo.filename)}</h3><div id="cmp"></div>${orientationNote(photo)}${stepList(photo.steps)}`
        : `<h3 class="section-title">${esc(photo.filename)}</h3><p class="note">Bildet er ikke restaurert ennå.</p><img alt="${esc(photo.caption || photo.filename)}" src="${esc(photo.originalUrl)}" style="max-width:100%;border-radius:10px">`
      detail.innerHTML = `
        ${compare}
        <form id="caption-form" class="stack">
          <label for="caption">Hvem er på bildet?</label>
          <div class="row">
            <input id="caption" name="caption" type="text" maxlength="280" value="${esc(photo.caption || "")}" placeholder="For eksempel bestemor, ca. 1920">
            <button class="btn secondary" type="submit">Lagre bildetekst</button>
          </div>
        </form>
        <form id="again-form" class="stack">
          ${stepFields()}
          <div class="row">
            <button class="btn" type="submit">${photo.resultUrl ? "Restaurer på nytt" : "Restaurer dette bildet"}</button>
          </div>
          <p class="note">Én kjøring bruker én restaurering. Originalen blir liggende urørt.</p>
        </form>`
      if (photo.resultUrl) mountCompare(detail.querySelector("#cmp"), photo.originalUrl, photo.resultUrl)
      detail.querySelector("#caption-form").onsubmit = async (event) => {
        event.preventDefault()
        try {
          await api(`/api/families/${family.id}/photos/${photo.id}/caption`, {
            method: "POST",
            body: { caption: event.target.caption.value },
          })
          flash = event.target.caption.value.trim()
            ? "Bildeteksten er lagret."
            : "Bildeteksten er fjernet."
          const next = new URL(location.href)
          next.searchParams.set("bilde", photo.id)
          history.replaceState(null, "", next)
          await paint()
        } catch (error) {
          setStatus(error.message, true)
        }
      }
      detail.querySelector("#again-form").onsubmit = async (event) => {
        event.preventDefault()
        const steps = selectedSteps(event.target)
        if (!steps.length) {
          setStatus("Velg minst ett steg.", true)
          return
        }
        const button = event.target.querySelector("button")
        button.disabled = true
        setStatus("Restaurerer …", false)
        try {
          const data = await api(`/api/families/${family.id}/photos/${photo.id}/restore`, {
            method: "POST",
            body: { steps, backend: event.target.querySelector("input[name=backend]:checked").value },
          })
          flash = `Restaurert. ${creditText(data.family)}`
          const next = new URL(location.href)
          next.searchParams.set("bilde", photo.id)
          history.replaceState(null, "", next)
          await paint()
        } catch (error) {
          button.disabled = false
          setStatus(error.message, true)
        }
      }
    }

    for (const photo of family.photos) {
      const row = document.createElement("div")
      row.className = "photo"
      const thumb = photo.resultUrl || photo.originalUrl
      row.innerHTML = `
        <img alt="${esc(photo.caption || photo.filename)}" src="${esc(thumb)}" loading="lazy">
        <div>
          <b>${esc(photo.filename)}</b>
          ${photo.caption ? `<div>${esc(photo.caption)}</div>` : ""}
          <div class="note">${esc(photo.status)}${photo.backend ? ` · ${esc(BACKEND_LABELS[photo.backend] || photo.backend)}` : ""}</div>
          <div class="row" style="margin-top:6px">
            <button class="btn secondary small" type="button" data-open>${photo.resultUrl ? "Sammenlign" : "Vis originalen"}</button>
            <button class="btn small" type="button" data-restore>${photo.resultUrl ? "Restaurer på nytt" : "Restaurer"}</button>
            <a class="btn secondary small" href="${esc(photo.originalUrl)}?download=1">Last ned original</a>
            ${photo.resultUrl ? `<a class="btn secondary small" href="${esc(photo.resultUrl)}?download=1">Last ned resultat</a>` : ""}
            <button class="btn danger small" type="button" data-delete>Slett bildet</button>
          </div>
        </div>`
      row.querySelector("[data-open]").onclick = () => openDetail(photo)
      row.querySelector("[data-restore]").onclick = () => openDetail(photo)
      row.querySelector("[data-delete]").onclick = async () => {
        if (!confirm("Slette dette bildet, både original og resultat?")) return
        try {
          await api(`/api/families/${family.id}/photos/${photo.id}`, { method: "DELETE" })
          flash = "Bildet er slettet."
          if (params.get("bilde") === photo.id) {
            const next = new URL(location.href)
            next.searchParams.delete("bilde")
            history.replaceState(null, "", next)
          }
          await paint()
        } catch (error) {
          setStatus(error.message, true)
        }
      }
      photos.appendChild(row)
    }

    const openPhoto = params.get("bilde")
    if (openPhoto) {
      const photo = family.photos.find((item) => item.id === openPhoto)
      if (photo) openDetail(photo)
    }

    root.querySelector("#delete-family").onclick = async () => {
      if (!confirm("Slette hele albumet og alle filer? Dette kan ikke angres.")) return
      try {
        await api(`/api/families/${family.id}`, { method: "DELETE" })
        rememberFamily("")
        familyId = ""
        location.href = "album.html"
      } catch (error) {
        setStatus(error.message, true)
      }
    }
    root.querySelector("#cancel-renew")?.addEventListener("click", async () => {
      try {
        const data = await api(`/api/families/${family.id}/subscription/cancel`, { method: "POST" })
        flash = data.message
        await paint()
      } catch (error) {
        setStatus(error.message, true)
      }
    })
    root.querySelector("#enable-renew")?.addEventListener("click", async () => {
      try {
        const data = await api(`/api/families/${family.id}/subscription/renewal`, { method: "POST", body: { on: true } })
        flash = data.message
        await paint()
      } catch (error) {
        setStatus(error.message, true)
      }
    })

    if (wantedPlan) {
      await mountCheckout(root.querySelector("#checkout"), family, wantedPlan, async (message) => {
        flash = message
        const next = new URL(location.href)
        next.searchParams.delete("kjop")
        history.replaceState(null, "", next)
        await paint()
      })
    }
  }

  await paint()
}

async function mountCheckout(root, family, planId, onDone) {
  const pricing = await api("/api/pricing")
  const plan = pricing.plans.find((item) => item.id === planId)
  if (!plan) return
  root.innerHTML = `
    <div class="card" style="margin-top:14px;background:#fffaf1">
      <h3>Testkasse · ${esc(plan.name)} · ${esc(plan.priceLabel)}</h3>
      <p class="note">Ingen kort blir belastet. Vipps og Stripe kontaktes ikke. Bekreft for å simulere en vellykket testbetaling. ${plan.kind === "yearly" ? "Ubrukte årskreditter faller bort når perioden er slutt." : "Pakkekredittene går ikke ut på dato."}</p>
      <div class="row" style="margin-top:10px">
        <button class="btn" type="button" data-provider="vipps">Betal med Vipps (test)</button>
        <button class="btn secondary" type="button" data-provider="stripe">Betal med kort via Stripe (test)</button>
      </div>
      <div id="receipt"></div>
    </div>`
  const buttons = [...root.querySelectorAll("[data-provider]")]
  for (const button of buttons) {
    button.onclick = async () => {
      if (button.dataset.busy === "1") return
      for (const item of buttons) {
        item.disabled = true
        item.dataset.busy = "1"
      }
      try {
        const started = await api(`/api/families/${family.id}/checkout`, {
          method: "POST",
          body: { planId, provider: button.dataset.provider },
        })
        const paid = await api(`/api/checkout/${started.checkout.id}/confirm`, { method: "POST" })
        await onDone(`Testbetaling gjennomført. Referanse ${paid.checkout.providerRef}. ${plan.priceLabel} er ikke trukket fra noe kort. ${creditText(paid.family)}`)
      } catch (error) {
        for (const item of buttons) {
          item.disabled = false
          item.dataset.busy = "0"
        }
        root.insertAdjacentHTML("beforeend", `<p class="status error">${esc(error.message)}</p>`)
      }
    }
  }
}
