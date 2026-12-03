import { spawn } from "node:child_process"
import { mkdir, readFile, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { chromium } from "playwright-core"

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..")
const outDir = process.argv[2] || path.join(tmpdir(), "fotoarven-shots")
const port = Number(process.env.PORT || 4187)
const chrome = process.env.CHROME || "/opt/google/chrome/chrome"

async function api(pathname, options = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: options.method || "GET",
    headers: options.body ? { "content-type": "application/json" } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || response.statusText)
  return data
}

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`)
      if (response.ok) return
    } catch { /* serveren starter */ }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error("Tjenesten svarte ikke")
}

const dataDir = await mkdtemp(path.join(tmpdir(), "fotoarven-demo-"))
await mkdir(outDir, { recursive: true })
const server = spawn(process.execPath, [path.join(root, "server/src/server.mjs")], {
  cwd: root,
  env: { ...process.env, PORT: String(port) },
  stdio: "ignore",
})

try {
  await waitForServer()
  const family = (await api("/api/families", { method: "POST", body: { name: "Halle-familien" } })).family
  const checkout = (await api(`/api/families/${family.id}/checkout`, {
    method: "POST",
    body: { planId: "pakke-5", provider: "vipps" },
  })).checkout
  await api(`/api/checkout/${checkout.id}/confirm`, { method: "POST" })

  const photos = []
  for (const filename of ["bjornson-gruppe.jpg", "paus-familie.jpg"]) {
    const bytes = await readFile(path.join(root, "samples", filename))
    const uploaded = await api(`/api/families/${family.id}/photos`, {
      method: "POST",
      body: { filename, dataBase64: bytes.toString("base64") },
    })
    const restored = await api(`/api/families/${family.id}/photos/${uploaded.photo.id}/restore`, {
      method: "POST",
      body: { backend: "classical", steps: ["scratch", "face", "upscale", "colorize"] },
    })
    photos.push(restored.photo)
    console.log("restaurert", filename, restored.photo.steps.map((step) => `${step.step}:${step.applied === false ? step.reason : "ok"}`).join(", "))
  }

  const browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ["--no-sandbox", "--disable-dev-shm-usage"],
  })
  const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
    recordVideo: { dir: outDir, size: { width: 1280, height: 900 } },
  })
  const page = await context.newPage()

  await page.goto(`http://127.0.0.1:${port}/priser.html`, { waitUntil: "networkidle" })
  await page.waitForSelector(".plan .price")
  await page.screenshot({ path: path.join(outDir, "priser.png"), fullPage: true })
  await page.waitForTimeout(2200)

  await page.goto(`http://127.0.0.1:${port}/personvern.html`, { waitUntil: "networkidle" })
  await page.screenshot({ path: path.join(outDir, "personvern-utkast.png") })
  await page.waitForTimeout(1600)

  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: "networkidle" })
  await page.click("nav button[data-t=forbedre]")
  await page.waitForSelector("#tool-forbedre.visible")
  await page.screenshot({ path: path.join(outDir, "gratisverktoy.png") })
  await page.waitForTimeout(1600)

  for (const [index, photo] of photos.entries()) {
    await page.goto(
      `http://127.0.0.1:${port}/album.html?familie=${family.id}&bilde=${photo.id}`,
      { waitUntil: "networkidle" },
    )
    await page.waitForSelector(".compare .after")
    await page.waitForFunction(() => {
      const image = document.querySelector(".compare .after")
      return image && image.complete && image.naturalWidth > 40
    })
    await page.locator(".compare").scrollIntoViewIfNeeded()
    const box = await page.locator(".compare").boundingBox()
    await page.screenshot({ path: path.join(outDir, `for-etter-${index + 1}.png`), fullPage: true })
    await page.waitForTimeout(700)
    if (box) {
      await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.55)
      await page.mouse.down()
      await page.mouse.move(box.x + box.width * 0.78, box.y + box.height * 0.55, { steps: 16 })
      await page.mouse.move(box.x + box.width * 0.22, box.y + box.height * 0.55, { steps: 24 })
      await page.mouse.up()
    }
    await page.waitForTimeout(1200)
  }

  await context.close()
  await browser.close()
  console.log("skudd lagt i", outDir)
} catch (error) {
  console.error(error)
  process.exitCode = 1
} finally {
  server.kill("SIGKILL")
  server.unref()
  await rm(dataDir, { recursive: true, force: true })
  process.exit(process.exitCode || 0)
}
