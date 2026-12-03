import { spawn } from "node:child_process"
import { copyFile, mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { chromium } from "playwright-core"

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")
const outDir = process.argv[2] || path.join(tmpdir(), "fotoarven-shots")
const port = Number(process.env.PORT || 4217)
const chrome = process.env.CHROME || "/opt/google/chrome/chrome"
const base = `http://127.0.0.1:${port}`

async function waitForServer() {
  for (let i = 0; i < 50; i++) {
    try {
      const response = await fetch(`${base}/api/health`)
      if (response.ok) return
    } catch { /* serveren starter */ }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error("Tjenesten svarte ikke")
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

const dataDir = await mkdtemp(path.join(tmpdir(), "fotoarven-demo-"))
await mkdir(outDir, { recursive: true })
const server = spawn(process.execPath, [path.join(root, "server/src/server.mjs")], {
  cwd: root,
  env: { ...process.env, PORT: String(port), FOTOARVEN_DATA_DIR: dataDir },
  stdio: ["ignore", "pipe", "pipe"],
})
let logs = ""
server.stdout.on("data", (chunk) => { logs += chunk.toString() })
server.stderr.on("data", (chunk) => { logs += chunk.toString() })

let browser
try {
  await waitForServer()
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    recordVideo: { dir: outDir, size: { width: 1280, height: 900 } },
  })
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  const page = await context.newPage()
  page.setDefaultTimeout(180000)
  const pageErrors = []
  page.on("pageerror", (error) => pageErrors.push(error.message))

  await page.goto(`${base}/priser.html`, { waitUntil: "networkidle" })
  await page.waitForSelector(".plan .price")
  const planText = await page.locator("#plans").innerText()
  assert(planText.includes("49 kr"), "liten pakke mangler")
  assert(planText.includes("349 kr"), "familieår mangler")
  assert(!/per uke/i.test(await page.locator("body").innerText()), "prissiden nevner per uke")
  await page.screenshot({ path: path.join(outDir, "screenshot_pricing_packs_and_yearly.png"), fullPage: true })

  await page.getByRole("link", { name: "Velg Liten pakke" }).click()
  await page.getByLabel("Navn på albumet").fill("Halle-familien")
  await page.getByRole("button", { name: "Opprett album" }).click()
  await page.getByRole("button", { name: "Betal med Vipps (test)" }).click()
  await page.getByText("Testkvitteringer").waitFor()
  await page.locator(".lead").getByText("5 restaureringer igjen").waitFor()
  assert((await page.locator("#album-status").innerText()).includes("ikke trukket"), "kvitteringen sier ikke ifra om test")

  await page.goto(`${base}/album.html?kjop=familieaar`, { waitUntil: "networkidle" })
  await page.getByRole("button", { name: "Betal med kort via Stripe (test)" }).click()
  await page.locator(".lead").getByText("125 restaureringer igjen").waitFor()
  await page.getByRole("button", { name: "Skru av fornyelse" }).waitFor()
  const lead = await page.locator(".lead").first().innerText()
  assert(lead.includes("5 fra pakker"), lead)
  assert(lead.includes("120 fra familieår"), lead)
  await page.screenshot({ path: path.join(outDir, "screenshot_album_credits_receipts.png"), fullPage: true })
  await page.getByRole("button", { name: "Skru av fornyelse" }).click()
  await page.getByText("avsluttes").waitFor()
  assert((await page.locator(".lead").first().innerText()).includes("125 restaureringer"), "avmelding slettet kreditter")

  await page.getByRole("button", { name: "Kopier albumlenke" }).click()
  await page.getByText("Albumlenken er kopiert.").waitFor()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  assert(copied.includes("familie="), "utklippstavlen fikk ikke albumlenken")

  await page.locator(".card").getByRole("link", { name: "Restaurer et bilde" }).click()
  await page.getByText("Last opp ett eller flere bilder").waitFor()
  await page.screenshot({ path: path.join(outDir, "screenshot_restore_form.png"), fullPage: true })
  await page.getByRole("button", { name: "Prøv Bjørnson-gruppen" }).click()
  await page.getByText("1 bilde klart").waitFor()
  await page.locator("#restore-file").setInputFiles([
    path.join(root, "samples/bjornson-gruppe.jpg"),
    path.join(root, "samples/paus-familie.jpg"),
  ])
  await page.getByText("2 bilder klart").waitFor()
  await page.getByRole("button", { name: "Restaurer og legg i albumet" }).click()
  await page.getByText(/Ferdig\. 2 bilder/).waitFor()
  await page.locator(".compare .after").waitFor()
  await page.waitForFunction(() => {
    const image = document.querySelector(".compare .after")
    return image && image.complete && image.naturalWidth > 40
  })
  const valueBefore = Number(await page.locator(".compare").getAttribute("aria-valuenow"))
  await page.locator(".compare").press("ArrowRight")
  const valueAfter = Number(await page.locator(".compare").getAttribute("aria-valuenow"))
  assert(valueAfter > valueBefore, "piltastene flyttet ikke skillet")
  const box = await page.locator(".compare").boundingBox()
  assert(box, "sammenligningen har ingen flate")
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.55)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.78, box.y + box.height * 0.55, { steps: 18 })
  await page.mouse.move(box.x + box.width * 0.22, box.y + box.height * 0.55, { steps: 24 })
  await page.mouse.up()

  await page.getByRole("link", { name: "Til albumet" }).click()
  await page.getByRole("button", { name: "Sammenlign" }).first().waitFor()
  const rows = page.locator(".photo")
  assert(await rows.count() === 2, "begge bildene ligger ikke i albumet")
  await rows.nth(0).getByRole("button", { name: "Sammenlign" }).click()
  await page.locator(".compare .after").waitFor()
  await page.locator("#caption").fill("Bjørnstjerne Bjørnson og følge")
  await page.getByRole("button", { name: "Lagre bildetekst" }).click()
  await page.getByText("Bildeteksten er lagret.").waitFor()
  await page.getByText("Bjørnstjerne Bjørnson og følge").waitFor()
  await page.locator(".compare").evaluate((el) => {
    const top = el.getBoundingClientRect().top + window.scrollY - 88
    window.scrollTo(0, Math.max(0, top))
  })
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(outDir, "screenshot_before_after_bjornson.png") })

  await rows.nth(1).getByRole("button", { name: "Sammenlign" }).click()
  await page.locator(".compare .after").waitFor()
  await page.waitForFunction(() => {
    const image = document.querySelector(".compare .after")
    return image && image.complete && image.naturalWidth > 40
  })
  await page.locator(".compare").evaluate((el) => {
    const top = el.getBoundingClientRect().top + window.scrollY - 88
    window.scrollTo(0, Math.max(0, top))
  })
  await page.waitForTimeout(250)
  const paus = await page.locator(".compare").boundingBox()
  await page.mouse.move(paus.x + paus.width * 0.5, paus.y + paus.height * 0.5)
  await page.mouse.down()
  await page.mouse.move(paus.x + paus.width * 0.8, paus.y + paus.height * 0.5, { steps: 16 })
  await page.mouse.move(paus.x + paus.width * 0.25, paus.y + paus.height * 0.5, { steps: 20 })
  await page.mouse.up()
  await page.screenshot({ path: path.join(outDir, "screenshot_before_after_paus.png") })

  const familyLink = await page.locator("#album-link").inputValue()
  const familyId = new URL(familyLink).searchParams.get("familie")
  const archive = await page.request.get(`${base}/api/families/${familyId}/archive`)
  assert(archive.ok(), "zip-nedlasting feilet")
  assert((archive.headers()["content-type"] || "").includes("zip"), "arkivet er ikke zip")
  const bytes = Buffer.from(await archive.body())
  assert(bytes.readUInt32LE(0) === 0x04034b50, "zip-hodet mangler")

  await page.goto(`${base}/personvern.html`, { waitUntil: "networkidle" })
  await page.locator(".draft strong").waitFor()
  await page.screenshot({ path: path.join(outDir, "screenshot_privacy_draft.png") })

  await page.goto(`${base}/`, { waitUntil: "networkidle" })
  const home = await page.locator("body").innerText()
  assert(home.includes("lastes ikke opp"), "forsiden sier ikke at gratisverktøyene blir liggende lokalt")
  assert(home.includes("der lastes bildet opp"), "banneret skiller ikke den betalte delen")
  await page.click("nav button[data-t=forbedre]")
  await page.waitForSelector("#tool-forbedre.visible")
  await page.waitForTimeout(400)
  const activeTool = await page.locator("#nav button.active").getAttribute("data-t")
  assert(activeTool === "forbedre", `gratisverktøyet ble stående på ${activeTool}`)
  await page.screenshot({ path: path.join(outDir, "screenshot_free_tool_still_local.png") })

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const phone = await mobile.newPage()
  phone.setDefaultTimeout(30000)
  await phone.goto(`${base}/priser.html`, { waitUntil: "networkidle" })
  await phone.waitForSelector(".plan .price")
  await phone.screenshot({ path: path.join(outDir, "screenshot_pricing_mobile.png"), fullPage: true })
  await phone.goto(familyLink, { waitUntil: "networkidle" })
  await phone.getByText("Halle-familien").waitFor()
  await phone.screenshot({ path: path.join(outDir, "screenshot_album_mobile.png"), fullPage: true })
  await mobile.close()

  assert(pageErrors.length === 0, `skriptfeil i siden: ${pageErrors.join(" | ")}`)
  const video = page.video()
  await context.close()
  await copyFile(await video.path(), path.join(outDir, "demo_before_after_slider.webm"))
  await browser.close()
  browser = null
  console.log("skudd lagt i", outDir)
} catch (error) {
  console.error(error)
  if (logs.trim()) console.error(logs.slice(-4000))
  process.exitCode = 1
} finally {
  if (browser) await browser.close().catch(() => {})
  server.kill("SIGKILL")
  server.unref()
  await rm(dataDir, { recursive: true, force: true })
  process.exit(process.exitCode || 0)
}
