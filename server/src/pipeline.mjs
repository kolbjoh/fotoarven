export const STEP_ORDER = ["scratch", "face", "upscale", "colorize"]

export const STEP_LABELS = {
  scratch: "Riper og flak",
  face: "Ansikt",
  upscale: "Oppskalering",
  colorize: "Fargelegging",
}

export function normalizeSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    const error = new Error("Velg minst ett steg")
    error.code = "BAD_STEPS"
    error.status = 400
    throw error
  }
  const unknown = steps.filter((step) => !STEP_ORDER.includes(step))
  if (unknown.length) {
    const error = new Error(`Ukjent steg: ${unknown.join(", ")}`)
    error.code = "BAD_STEPS"
    error.status = 400
    throw error
  }
  return STEP_ORDER.filter((step) => steps.includes(step))
}

export async function runPipeline(input, { backend, steps }) {
  const order = normalizeSteps(steps)
  const current = {
    bytes: Buffer.isBuffer(input.bytes) ? input.bytes : Buffer.from(input.bytes),
    mime: input.mime || "application/octet-stream",
    meta: { steps: [] },
  }
  const result = await backend.runAll(current, order)
  if (!result?.bytes?.length) {
    const error = new Error("Pipelinen ga ingen bildefil")
    error.code = "EMPTY_RESULT"
    throw error
  }
  return result
}
