import { spawn } from "node:child_process"
import { mkdtemp, writeFile, readFile, rm, access } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { sniffImage } from "../png.mjs"

/**
 * Åpne modeller kjøres bare hvis du peker på et lokalt program.
 * Fotoarven laster ikke ned Real-ESRGAN, GFPGAN eller CodeFormer.
 *
 * Kontrakt: programmet får to argumenter, inndatafil og utdatafil,
 * og skriver et bilde til utdatafilen. Ingen shell.
 */
export const OPEN_MODELS = {
  upscale: {
    name: "Real-ESRGAN",
    env: "FOTOARVEN_REALESRGAN_BIN",
    license: "BSD-3-Clause, xinntao/Real-ESRGAN",
  },
  face: {
    name: "GFPGAN eller CodeFormer",
    env: "FOTOARVEN_FACE_BIN",
    license: "GFPGAN er Apache-2.0. CodeFormer har egen lisens i prosjektet.",
  },
  scratch: {
    name: "Valgfritt lokalt inpainting-program",
    env: "FOTOARVEN_SCRATCH_BIN",
    license: "Avhenger av programmet du peker på",
  },
  colorize: {
    name: "DeOldify eller et annet lokalt fargeprogram",
    env: "FOTOARVEN_COLOR_BIN",
    license: "DeOldify er MIT",
  },
}

export class ModelNotInstalled extends Error {
  constructor(step, spec) {
    super(`Åpen modell for «${step}» er ikke installert (${spec.name}). Sett ${spec.env} til et lokalt program. Fotoarven laster ikke ned modellen.`)
    this.code = "MODEL_NOT_INSTALLED"
    this.status = 422
    this.step = step
  }
}

function faceModelName(env) {
  const choice = String(env.FOTOARVEN_FACE_MODEL || "gfpgan").toLowerCase()
  if (choice === "codeformer") return "CodeFormer"
  return "GFPGAN"
}

function runBin(bin, inputPath, outputPath, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, [inputPath, outputPath], { shell: false })
    child.stdin?.end()
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(Object.assign(new Error("Det lokale programmet brukte for lang tid"), { code: "MODEL_FAILED" }))
    }, timeoutMs)
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString()
      if (stderr.length > 4000) stderr = stderr.slice(-4000)
    })
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(Object.assign(error, { code: "MODEL_FAILED" }))
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        reject(Object.assign(new Error(stderr.trim() || `Programmet avsluttet med kode ${code}`), { code: "MODEL_FAILED" }))
        return
      }
      resolve()
    })
  })
}

async function binExists(bin) {
  try {
    await access(bin)
    return true
  } catch {
    return false
  }
}

export function createOpenBackend({ env = process.env, timeoutMs = 180000 } = {}) {
  return {
    id: "open",
    models: OPEN_MODELS,
    async runAll(image, steps) {
      const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-open-"))
      try {
        let current = image.bytes
        let mime = image.mime
        const done = []
        for (const step of steps) {
          const spec = OPEN_MODELS[step]
          const bin = env[spec.env]
          if (!bin || !(await binExists(bin))) throw new ModelNotInstalled(step, spec)
          const inputPath = path.join(dir, `in-${step}`)
          const outputPath = path.join(dir, `out-${step}`)
          await writeFile(inputPath, current)
          await runBin(bin, inputPath, outputPath, timeoutMs)
          current = await readFile(outputPath)
          mime = sniffImage(current) || "application/octet-stream"
          if (!sniffImage(current)) {
            const error = new Error(`Programmet for «${step}» skrev ikke et JPEG-, PNG- eller WebP-bilde`)
            error.code = "MODEL_FAILED"
            throw error
          }
          const model = step === "face" ? faceModelName(env) : spec.name
          done.push({
            step,
            applied: true,
            model,
            license: spec.license,
            note: "Kjørte et lokalt program. Fotoarven eier ikke modellen.",
          })
        }
        return {
          bytes: current,
          mime,
          meta: { backend: "open", steps: done },
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
  }
}
