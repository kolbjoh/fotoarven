import { createHash } from "node:crypto"
import { encodePng } from "../png.mjs"

const MODEL = {
  scratch: "mock-scratch",
  face: "mock-face",
  upscale: "mock-upscale",
  colorize: "mock-colorize",
}

/**
 * Deterministisk test-backend. Den lager et lite PNG ut fra innholdet
 * og steget, så tester kan se at rekkefølgen betyr noe. Ingen modell kjører.
 */
export function createMockBackend() {
  return {
    id: "mock",
    async runAll(image, steps) {
      let bytes = image.bytes
      const done = []
      for (const step of steps) {
        const hash = createHash("sha256").update(bytes).update(step).digest()
        const width = 32
        const height = 32
        const rgb = Buffer.alloc(width * height * 3)
        for (let i = 0; i < width * height; i++) {
          rgb[i * 3] = hash[i % hash.length]
          rgb[i * 3 + 1] = hash[(i + 5) % hash.length]
          rgb[i * 3 + 2] = step === "colorize" ? 40 + (hash[(i + 11) % hash.length] % 180) : hash[(i + 9) % hash.length]
        }
        bytes = encodePng(width, height, rgb)
        done.push({
          step,
          applied: true,
          model: MODEL[step],
          note: "Test-backend. Ingen ekte modell kjørte.",
        })
      }
      return {
        bytes,
        mime: "image/png",
        meta: { backend: "mock", steps: done, width: 32, height: 32 },
      }
    },
  }
}
