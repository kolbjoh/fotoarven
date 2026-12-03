import { spawn } from "node:child_process"
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const CLASSICAL_SCRIPT = path.resolve(HERE, "../../python/classical_restore.py")

export function parsePipelineReport(stdout) {
  const lines = String(stdout || "").split(/\n/).map((line) => line.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    if (lines[i].startsWith("{")) return JSON.parse(lines[i])
  }
  return JSON.parse(String(stdout || ""))
}

function runPython(python, args, timeoutMs, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(python, args, { shell: false, env: env || process.env })
    child.stdin?.end()
    let stdout = ""
    let stderr = ""
    const timer = setTimeout(() => {
      child.kill("SIGKILL")
      reject(Object.assign(new Error("Den klassiske pipelinen brukte for lang tid"), { code: "PIPELINE_FAILED" }))
    }, timeoutMs)
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString()
      if (stderr.length > 6000) stderr = stderr.slice(-6000)
    })
    child.on("error", (error) => {
      clearTimeout(timer)
      reject(Object.assign(error, { code: "PIPELINE_FAILED" }))
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        const error = new Error(stderr.trim() || `Python avsluttet med kode ${code}`)
        error.code = "PIPELINE_FAILED"
        reject(error)
        return
      }
      resolve({ stdout, stderr })
    })
  })
}

/**
 * Lokal pipeline: riper med OpenCV-inpainting, ansikt med Haar + skarphet,
 * Lanczos-oppskalering, og DeOldify hvis modellfilen ligger på disk.
 */
export function createClassicalBackend({
  python = "python3",
  script = CLASSICAL_SCRIPT,
  deoldify = "",
  timeoutMs = 180000,
  env,
} = {}) {
  return {
    id: "classical",
    async runAll(image, steps) {
      const dir = await mkdtemp(path.join(tmpdir(), "fotoarven-classical-"))
      try {
        const input = path.join(dir, "in.bin")
        const output = path.join(dir, "out.jpg")
        await writeFile(input, image.bytes)
        const args = [script, "--input", input, "--output", output, "--steps", steps.join(",")]
        if (deoldify) args.push("--deoldify", deoldify)
        const { stdout } = await runPython(python, args, timeoutMs, env)
        const report = parsePipelineReport(stdout)
        const bytes = await readFile(output)
        return {
          bytes,
          mime: "image/jpeg",
          meta: {
            backend: "classical",
            steps: report.steps,
            width: report.width,
            height: report.height,
            orientationCorrected: Boolean(report.orientationCorrected),
          },
        }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },
  }
}
