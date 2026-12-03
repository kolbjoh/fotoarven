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
  const data = text ? JSON.parse(text) : null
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
  root.innerHTML = `
    <div class="compare" data-compare>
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
  const set = (fraction) => {
    const clamped = Math.max(0.02, Math.min(0.98, fraction))
    const width = box.clientWidth || 1
    top.style.width = `${clamped * 100}%`
    before.style.setProperty("--full", `${width}px`)
    before.style.width = `${width}px`
    handle.style.left = `calc(${clamped * 100}% - 1px)`
  }
  let drag = false
  let touched = false
  const move = (clientX) => {
    const rect = box.getBoundingClientRect()
    set((clientX - rect.left) / rect.width)
  }
  box.addEventListener("pointerdown", (event) => {
    event.preventDefault()
    touched = true
    drag = true
    try { box.setPointerCapture(event.pointerId) } catch { /* eldre nettlesere */ }
    move(event.clientX)
  })
  window.addEventListener("pointermove", (event) => { if (drag) move(event.clientX) })
  window.addEventListener("pointerup", () => { drag = false })
  before.addEventListener("load", () => { if (!touched) set(0.5) })
  set(0.5)
}

function stepList(steps) {
  if (!steps?.length) return ""
  return `<ul class="note">${steps.map((step) => `<li><b>${esc(step.step)}</b> · ${step.applied === false ? "ikke kjørt" : "kjørt"}${step.model ? ` · ${esc(step.model)}` : ""}${step.note ? ` · ${esc(step.note)}` : ""}</li>`).join("")}</ul>`
}

async function filePayload(file) {
  const dataBase64 = await new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(",")[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
  return { filename: file.name, dataBase64 }
}

export async function mountRestore(root) {
  const familyId = savedFamilyId()
  root.innerHTML = `
    <div class="card">
      <h2>Last opp ett bilde</h2>
      <p class="lead">Bildet sendes til Fotoarven, til forskjell fra gratisverktøyene. Originalen og resultatet blir liggende i albumet til du sletter dem. Én kjøring bruker én restaurering.</p>
      <p class="status" id="restore-status"></p>
      <div class="row" style="margin-bottom:12px">
        <button class="btn secondary small" type="button" data-sample="samples/bjornson-gruppe.jpg" data-name="bjornson-gruppe.jpg">Prøv Bjørnson-gruppen</button>
        <button class="btn secondary small" type="button" data-sample="samples/paus-familie.jpg" data-name="paus-familie.jpg">Prøv Paus-familien</button>
      </div>
      <div class="drop" id="restore-drop">Slipp et bilde her, eller <b>klikk for å velge</b></div>
      <input id="restore-file" type="file" accept="image/jpeg,image/png,image/webp" hidden>
      <div class="steps" style="margin-top:14px">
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
      </details>
      <div class="row" style="margin-top:14px">
        <button class="btn" id="restore-run" type="button" disabled>Restaurer og legg i albumet</button>
        <a class="btn secondary" href="album.html">Til albumet</a>
      </div>
      <div id="restore-preview"></div>
      <div id="restore-result"></div>
    </div>`

  const status = root.querySelector("#restore-status")
  const run = root.querySelector("#restore-run")
  let pending = null
  let credits = 0

  const refreshCredits = async () => {
    if (!familyId) {
      status.textContent = "Opprett et familiealbum og kjøp en pakke før du restaurerer."
      return
    }
    try {
      const data = await api(`/api/families/${familyId}`)
      credits = data.family.credits
      status.textContent = `${data.family.name}: ${credits} restaureringer igjen.`
      run.disabled = !(pending && credits > 0)
    } catch (error) {
      status.textContent = error.message
    }
  }

  const arm = (file) => {
    pending = file
    run.disabled = !(file && credits > 0)
    const url = URL.createObjectURL(file)
    root.querySelector("#restore-preview").innerHTML = `<img alt="Valgt original" src="${url}" style="max-width:100%;margin-top:14px;border-radius:10px">`
    status.textContent = familyId
      ? `${file.name} er klar. ${credits} restaureringer igjen.`
      : "Bildet er valgt, men du trenger et album med restaureringer igjen."
  }

  const input = root.querySelector("#restore-file")
  const drop = root.querySelector("#restore-drop")
  drop.onclick = () => input.click()
  drop.ondragover = (event) => { event.preventDefault(); drop.classList.add("over") }
  drop.ondragleave = () => drop.classList.remove("over")
  drop.ondrop = (event) => {
    event.preventDefault()
    drop.classList.remove("over")
    if (event.dataTransfer.files[0]) arm(event.dataTransfer.files[0])
  }
  input.onchange = () => { if (input.files[0]) arm(input.files[0]) }

  for (const button of root.querySelectorAll("[data-sample]")) {
    button.onclick = async () => {
      status.textContent = "Henter eksempelbildet …"
      const response = await fetch(button.dataset.sample)
      const blob = await response.blob()
      arm(new File([blob], button.dataset.name, { type: blob.type || "image/jpeg" }))
    }
  }

  run.onclick = async () => {
    if (!pending || !familyId) return
    run.disabled = true
    status.textContent = "Restaurerer … dette kan ta et lite øyeblikk."
    try {
      const payload = await filePayload(pending)
      const uploaded = await api(`/api/families/${familyId}/photos`, { method: "POST", body: payload })
      const steps = [...root.querySelectorAll(".steps input[type=checkbox]:checked")].map((box) => box.value)
      const backend = root.querySelector("input[name=backend]:checked").value
      const restored = await api(`/api/families/${familyId}/photos/${uploaded.photo.id}/restore`, {
        method: "POST",
        body: { steps, backend },
      })
      credits = restored.family.credits
      const result = root.querySelector("#restore-result")
      result.innerHTML = `<h3 style="margin-top:16px">Før og etter</h3><div id="cmp"></div>${stepList(restored.photo.steps)}
        <div class="row" style="margin-top:10px">
          <a class="btn secondary" href="${uploaded.photo.originalUrl}?download=1">Last ned original</a>
          <a class="btn secondary" href="${restored.photo.resultUrl}?download=1">Last ned resultat</a>
        </div>`
      mountCompare(result.querySelector("#cmp"), uploaded.photo.originalUrl, restored.photo.resultUrl)
      status.textContent = `Ferdig. ${credits} restaureringer igjen. Bildet ligger i albumet.`
    } catch (error) {
      status.textContent = error.message
      status.classList.add("error")
    } finally {
      run.disabled = !(pending && credits > 0)
    }
  }

  await refreshCredits()
}

function subscriptionBlock(family) {
  const sub = family.subscription
  if (!sub) {
    return `<p>Ingen familieår. Bildepakker er engangskjøp og har ingen fornyelse å skru av.</p>`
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

export async function mountAlbum(root) {
  const params = new URLSearchParams(location.search)
  let familyId = savedFamilyId()
  let wantedPlan = params.get("kjop")
  let flash = ""

  const paint = async () => {
    if (!familyId) {
      root.innerHTML = `
        <div class="card">
          <h2>Opprett familiealbum</h2>
          <p class="lead">Albumet er familiens. Lenken er tilgangen i denne versjonen – det er ikke en ferdig innlogging, og det står i personvernutkastet.</p>
          <form id="create-family" class="row">
            <input type="text" name="name" required minlength="2" maxlength="80" placeholder="For eksempel Halle-familien" aria-label="Navn på albumet">
            <button class="btn" type="submit">Opprett album</button>
          </form>
          <p class="status" id="album-status"></p>
        </div>`
      root.querySelector("#create-family").onsubmit = async (event) => {
        event.preventDefault()
        try {
          const data = await api("/api/families", { method: "POST", body: { name: event.target.name.value } })
          rememberFamily(data.family.id)
          familyId = data.family.id
          const next = new URL(location.href)
          next.searchParams.set("familie", familyId)
          history.replaceState(null, "", next)
          await paint()
        } catch (error) {
          root.querySelector("#album-status").textContent = error.message
        }
      }
      return
    }

    let family
    try {
      family = (await api(`/api/families/${familyId}`)).family
    } catch (error) {
      rememberFamily("")
      familyId = ""
      root.innerHTML = `<p class="status error">${esc(error.message)}</p>`
      return
    }

    root.innerHTML = `
      <div class="card">
        <h2>${esc(family.name)}</h2>
        <p class="lead">${family.credits} restaureringer igjen. Originaler og resultater kan lastes ned. Filene tilhører familien.</p>
        ${subscriptionBlock(family)}
        <div id="checkout"></div>
        <div class="row" style="margin-top:12px">
          <a class="btn secondary" href="priser.html">Se priser</a>
          <a class="btn secondary" href="restaurer.html?familie=${esc(family.id)}">Restaurer et bilde</a>
          <button class="btn danger" type="button" id="delete-family">Slett hele albumet</button>
        </div>
        <p class="status" id="album-status">${esc(flash)}</p>
      </div>
      <div class="card">
        <h2>Bilder</h2>
        <div id="photos">${family.photos.length ? "" : `<p class="note">Ingen bilder ennå.</p>`}</div>
        <div id="detail"></div>
      </div>`

    const photos = root.querySelector("#photos")
    for (const photo of family.photos) {
      const row = document.createElement("div")
      row.className = "photo"
      const thumb = photo.resultUrl || photo.originalUrl
      row.innerHTML = `
        <img alt="" src="${esc(thumb)}">
        <div>
          <b>${esc(photo.filename)}</b>
          <div class="note">${esc(photo.status)}${photo.backend ? ` · ${esc(photo.backend)}` : ""}</div>
          <div class="row" style="margin-top:6px">
            <button class="btn secondary small" type="button" data-open>Sammenlign</button>
            <a class="btn secondary small" href="${esc(photo.originalUrl)}?download=1">Last ned original</a>
            ${photo.resultUrl ? `<a class="btn secondary small" href="${esc(photo.resultUrl)}?download=1">Last ned resultat</a>` : ""}
            <button class="btn danger small" type="button" data-delete>Slett bildet</button>
          </div>
        </div>`
      row.querySelector("[data-open]").onclick = () => {
        const detail = root.querySelector("#detail")
        if (!photo.resultUrl) {
          detail.innerHTML = `<p class="note">Bildet er ikke restaurert ennå.</p><img alt="Original" src="${esc(photo.originalUrl)}" style="max-width:100%">`
          return
        }
        detail.innerHTML = `<h3 style="margin-top:8px">${esc(photo.filename)}</h3><div id="cmp"></div>${stepList(photo.steps)}`
        mountCompare(detail.querySelector("#cmp"), photo.originalUrl, photo.resultUrl)
      }
      row.querySelector("[data-delete]").onclick = async () => {
        if (!confirm("Slette dette bildet, både original og resultat?")) return
        await api(`/api/families/${family.id}/photos/${photo.id}`, { method: "DELETE" })
        await paint()
      }
      photos.appendChild(row)
    }

    const openPhoto = params.get("bilde")
    if (openPhoto) {
      const button = [...photos.querySelectorAll("[data-open]")][family.photos.findIndex((photo) => photo.id === openPhoto)]
      button?.click()
    }

    root.querySelector("#delete-family").onclick = async () => {
      if (!confirm("Slette hele albumet og alle filer? Dette kan ikke angres.")) return
      await api(`/api/families/${family.id}`, { method: "DELETE" })
      rememberFamily("")
      familyId = ""
      location.href = "album.html"
    }
    root.querySelector("#cancel-renew")?.addEventListener("click", async () => {
      const data = await api(`/api/families/${family.id}/subscription/cancel`, { method: "POST" })
      flash = data.message
      await paint()
    })
    root.querySelector("#enable-renew")?.addEventListener("click", async () => {
      const data = await api(`/api/families/${family.id}/subscription/renewal`, { method: "POST", body: { on: true } })
      flash = data.message
      await paint()
    })

    if (wantedPlan) {
      await mountCheckout(root.querySelector("#checkout"), family, wantedPlan, async (message) => {
        wantedPlan = ""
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
      <p class="note">Ingen kort blir belastet. Vipps og Stripe kontaktes ikke. Bekreft for å simulere en vellykket testbetaling.</p>
      <div class="row" style="margin-top:10px">
        <button class="btn" type="button" data-provider="vipps">Betal med Vipps (test)</button>
        <button class="btn secondary" type="button" data-provider="stripe">Betal med kort via Stripe (test)</button>
      </div>
      <div id="receipt"></div>
    </div>`
  for (const button of root.querySelectorAll("[data-provider]")) {
    button.onclick = async () => {
      button.disabled = true
      try {
        const started = await api(`/api/families/${family.id}/checkout`, {
          method: "POST",
          body: { planId, provider: button.dataset.provider },
        })
        const paid = await api(`/api/checkout/${started.checkout.id}/confirm`, { method: "POST" })
        await onDone(`Testbetaling gjennomført. Referanse ${paid.checkout.providerRef}. ${plan.priceLabel} er ikke trukket fra noe kort. Du har nå ${paid.family.credits} restaureringer.`)
      } catch (error) {
        root.insertAdjacentHTML("beforeend", `<p class="status error">${esc(error.message)}</p>`)
      } finally {
        button.disabled = false
      }
    }
  }
}
