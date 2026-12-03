import assert from "node:assert/strict"
import test from "node:test"
import { execFile } from "node:child_process"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"
import { createClassicalBackend, parsePipelineReport } from "../src/backends/classical.mjs"
import { ModelNotInstalled, createOpenBackend } from "../src/backends/open-models.mjs"
import { createMockBackend } from "../src/backends/mock.mjs"
import { STEP_ORDER, normalizeSteps, runPipeline } from "../src/pipeline.mjs"
import { encodePng } from "../src/png.mjs"

const exec = promisify(execFile)
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..")

test("pipelinerapporten leses fra siste JSON-linje", () => {
  const report = parsePipelineReport('advarsel fra bibliotek\n{"ok":true,"steps":[{"step":"scratch"}]}\n')
  assert.equal(report.ok, true)
  assert.equal(report.steps[0].step, "scratch")
})

test("stegene kjøres i fast rekkefølge, og mock endrer bytes", async () => {
  assert.deepEqual(normalizeSteps(["colorize", "scratch", "scratch"]), ["scratch", "colorize"])
  await assert.rejects(async () => normalizeSteps(["weekly"]), /Ukjent steg/)
  await assert.rejects(async () => normalizeSteps([]), /minst ett steg/)
  const input = encodePng(2, 2, Buffer.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]))
  const result = await runPipeline(
    { bytes: input, mime: "image/png" },
    { backend: createMockBackend(), steps: [...STEP_ORDER] },
  )
  assert.deepEqual(result.meta.steps.map((step) => step.step), STEP_ORDER)
  assert.equal(result.meta.backend, "mock")
  assert.equal(result.mime, "image/png")
  assert.notDeepEqual(result.bytes, input)
  assert.equal(result.bytes[0], 137)
})

test("åpen modell kjøres bare når et lokalt program er satt", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-bin-"))
  try {
    const bin = path.join(dir, "fake-esrgan.mjs")
    await writeFile(bin, `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs"
writeFileSync(process.argv[3], readFileSync(process.argv[2]))
`)
    await chmod(bin, 0o755)
    const input = encodePng(2, 2, Buffer.alloc(12, 40))
    await assert.rejects(
      () => runPipeline(
        { bytes: input, mime: "image/png" },
        { backend: createOpenBackend({ env: {} }), steps: ["upscale"] },
      ),
      (error) => error instanceof ModelNotInstalled && error.code === "MODEL_NOT_INSTALLED",
    )
    const restored = await runPipeline(
      { bytes: input, mime: "image/png" },
      {
        backend: createOpenBackend({ env: { FOTOARVEN_REALESRGAN_BIN: bin } }),
        steps: ["upscale"],
      },
    )
    assert.equal(restored.meta.backend, "open")
    assert.equal(restored.meta.steps[0].model, "Real-ESRGAN")
    assert.deepEqual(restored.bytes, input)
    const face = await runPipeline(
      { bytes: input, mime: "image/png" },
      {
        backend: createOpenBackend({
          env: { FOTOARVEN_FACE_BIN: bin, FOTOARVEN_FACE_MODEL: "codeformer" },
        }),
        steps: ["face"],
      },
    )
    assert.equal(face.meta.steps[0].model, "CodeFormer")
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

async function pythonReady() {
  try {
    await exec("python3", ["-c", "import PIL, cv2, numpy"])
    return true
  } catch {
    return false
  }
}

test("klassisk ripefjerning demper en hvit strek, og oppskalering gjør bildet større", async (t) => {
  if (!(await pythonReady())) {
    t.skip("Pillow/OpenCV er ikke installert")
    return
  }
  const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-classical-"))
  try {
    const input = path.join(dir, "in.png")
    const output = path.join(dir, "out.jpg")
    await exec("python3", ["-c", `
from PIL import Image
import numpy as np
a = np.full((30, 40, 3), 90, np.uint8)
a[15, 5:35] = 255
Image.fromarray(a).save(${JSON.stringify(input)})
`])
    const script = path.join(ROOT, "server/python/classical_restore.py")
    await exec("python3", [script, "--input", input, "--output", output, "--steps", "scratch"])
    const { stdout } = await exec("python3", ["-c", `
from PIL import Image
im = Image.open(${JSON.stringify(output)})
print(im.getpixel((20, 15))[0])
print(im.size[0], im.size[1])
`])
    const [value] = stdout.trim().split("\n")
    assert.ok(Number(value) < 180, `streken er fortsatt hvit (${value})`)

    const source = await readFile(input)
    const backend = createClassicalBackend({ deoldify: "" })
    const result = await runPipeline(
      { bytes: source, mime: "image/png" },
      { backend, steps: ["scratch", "face", "upscale", "colorize"] },
    )
    const names = result.meta.steps.map((step) => step.step)
    assert.deepEqual(names, ["scratch", "face", "upscale", "colorize"])
    const color = result.meta.steps.find((step) => step.step === "colorize")
    assert.equal(color.applied, false)
    assert.equal(color.reason, "model-not-installed")
    assert.equal(result.meta.width, 80)
    assert.equal(result.meta.height, 60)
    assert.ok(result.bytes[0] === 0xff)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("EXIF-retning snus i resultatet, og for store bilder avvises", async (t) => {
  if (!(await pythonReady())) {
    t.skip("Pillow/OpenCV er ikke installert")
    return
  }
  const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-exif-"))
  try {
    const input = path.join(dir, "in.jpg")
    const output = path.join(dir, "out.jpg")
    await exec("python3", ["-c", `
from PIL import Image
im = Image.new("RGB", (20, 40), (20, 40, 60))
exif = Image.Exif()
exif[274] = 6
im.save(${JSON.stringify(input)}, exif=exif)
`])
    const script = path.join(ROOT, "server/python/classical_restore.py")
    await exec("python3", [script, "--input", input, "--output", output, "--steps", "upscale"])
    const { stdout } = await exec("python3", ["-c", `
from PIL import Image
im = Image.open(${JSON.stringify(output)})
print(im.size[0], im.size[1])
print(int(im.getexif().get(274, 1) or 1))
`])
    const [sizeLine, orient] = stdout.trim().split("\n")
    assert.equal(sizeLine, "80 40")
    assert.equal(Number(orient), 1)
    const source = await readFile(input)
    const backend = createClassicalBackend({
      deoldify: "",
      env: { ...process.env, FOTOARVEN_MAX_PIXELS: "100" },
    })
    await assert.rejects(
      () => runPipeline({ bytes: source, mime: "image/jpeg" }, { backend, steps: ["upscale"] }),
      /for mange piksler/,
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
