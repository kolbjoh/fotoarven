#!/usr/bin/env python3
"""Lokal restaurering uten å late som om nevrale vekter kjørte.

Steg, i denne rekkefølgen fordi den bevarer bildet best:
  scratch  – hvite flak og tynne riper, OpenCV-inpainting
  face     – Haar-kaskade (OpenCV, Apache-2.0) og lokal skarphet
  upscale  – Lanczos, maks 2× og maks 1800 px på langside
  colorize – DeOldify ONNX (MIT) hvis modellfilen finnes

JSON skrives bare til stdout. Riper fjernes før oppskalering slik at
flakene ikke blir større først. EXIF-retning snus i resultatet.
Originalfilen skrives ikke til.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter, ImageOps, UnidentifiedImageError

MAX_SIDE = 1800
DEFAULT_MAX_PIXELS = 24_000_000
CASCADE = Path(__file__).with_name("haarcascade_frontalface_default.xml")


def fail(message: str) -> None:
    print(message, file=sys.stderr)
    raise SystemExit(1)


def max_pixels() -> int:
    raw = os.environ.get("FOTOARVEN_MAX_PIXELS", "").strip()
    if not raw:
        return DEFAULT_MAX_PIXELS
    try:
        value = int(raw)
    except ValueError:
        return DEFAULT_MAX_PIXELS
    return min(max(value, 1), DEFAULT_MAX_PIXELS)


def load_image(path: str) -> tuple[Image.Image, bool]:
    limit = max_pixels()
    Image.MAX_IMAGE_PIXELS = limit
    try:
        image = Image.open(path)
        image.load()
    except Image.DecompressionBombError:
        fail("Bildet har for mange piksler og ble avvist.")
    except (UnidentifiedImageError, OSError, ValueError) as error:
        fail(f"Kunne ikke lese bildet: {error}")
    orientation = 1
    try:
        orientation = int(image.getexif().get(274, 1) or 1)
    except Exception:  # noqa: BLE001 - ødelagt EXIF skal ikke stoppe restaureringen
        orientation = 1
    oriented = ImageOps.exif_transpose(image) or image
    rgb = to_rgb(oriented)
    if rgb.width * rgb.height > limit:
        fail("Bildet har for mange piksler og ble avvist.")
    return rgb, orientation not in (0, 1)


def to_rgb(im: Image.Image) -> Image.Image:
    if im.mode == "RGB":
        return im
    return im.convert("RGB")


def odd_at_most(value: int, limit: int) -> int:
    limit = max(1, limit)
    value = min(value, limit if limit % 2 else limit - 1)
    if value < 1:
        return 1
    if value % 2 == 0:
        value -= 1
    return max(1, value)


def remove_scratches(im: Image.Image) -> tuple[Image.Image, dict]:
    try:
        import cv2
    except ImportError:
        return im, {
            "applied": False,
            "reason": "opencv-missing",
            "method": None,
            "note": "OpenCV er ikke installert, så riper ble ikke rørt.",
        }

    rgb = np.asarray(to_rgb(im))
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    mask = damage_mask(gray)
    ratio = float((mask > 0).mean())
    if ratio <= 0.0005:
        return to_rgb(im), {
            "applied": False,
            "reason": "ingen-tydelige-riper",
            "method": "opencv-telea",
            "ratio": round(ratio, 5),
            "note": "Fant ikke hvite flak som skiller seg fra omgivelsene.",
        }
    if ratio > 0.28:
        return to_rgb(im), {
            "applied": False,
            "reason": "for-grov-maske",
            "method": "opencv-telea",
            "ratio": round(ratio, 4),
            "note": "Masken traff for mye av bildet og ble ikke brukt.",
        }
    bgr = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)
    filled = cv2.inpaint(bgr, mask, 8, cv2.INPAINT_TELEA)
    # Bare de minste restene. En lavere terskel spiser høylys i rene portretter.
    thin = thin_speck_mask(cv2.cvtColor(filled, cv2.COLOR_BGR2GRAY))
    thin_ratio = float((thin > 0).mean())
    if 0 < thin_ratio <= 0.02:
        filled = cv2.inpaint(filled, thin, 2, cv2.INPAINT_TELEA)
    else:
        thin_ratio = 0.0
    out = Image.fromarray(cv2.cvtColor(filled, cv2.COLOR_BGR2RGB))
    return out, {
        "applied": True,
        "method": "opencv-telea",
        "model": None,
        "ratio": round(ratio + thin_ratio, 4),
        "note": "Hvite flak og tynne riper er fylt ut fra pikslene rundt. Store flak kan bli glatte. Dette er ikke en nevral modell.",
    }


def damage_mask(gray: np.ndarray, seed_level: int = 230, delta: int = 32) -> np.ndarray:
    import cv2

    height, width = gray.shape
    scale = 4 if min(height, width) >= 80 else 1
    small_w = max(1, width // scale)
    small_h = max(1, height // scale)
    small = cv2.resize(gray, (small_w, small_h), interpolation=cv2.INTER_AREA)
    kernel = odd_at_most(15, min(small_w, small_h))
    if min(small_w, small_h) < 3:
        background = cv2.resize(small, (width, height), interpolation=cv2.INTER_LINEAR)
    else:
        background = cv2.resize(cv2.medianBlur(small, kernel), (width, height), interpolation=cv2.INTER_LINEAR)
    seed = gray >= seed_level
    candidate = ((gray.astype(np.int16) >= background.astype(np.int16) + delta) & (gray >= 150)) | seed
    count, labels = cv2.connectedComponents(candidate.astype(np.uint8), connectivity=8)
    if count <= 1 or not seed.any():
        return np.zeros_like(gray, np.uint8)
    keep = np.zeros(count, dtype=bool)
    keep[np.unique(labels[seed])] = True
    keep[0] = False
    return (keep[labels].astype(np.uint8) * 255)


def thin_speck_mask(gray: np.ndarray) -> np.ndarray:
    import cv2

    if min(gray.shape) < 8:
        return np.zeros_like(gray, np.uint8)
    median = cv2.medianBlur(gray, 3)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    tophat = cv2.morphologyEx(gray, cv2.MORPH_TOPHAT, kernel)
    speck = (tophat > 18) & (gray.astype(np.int16) > median.astype(np.int16) + 16) & (gray > 155)
    return speck.astype(np.uint8) * 255


def restore_faces(im: Image.Image) -> tuple[Image.Image, dict]:
    base = gentle_tone(to_rgb(im))
    try:
        import cv2
    except ImportError:
        cv2 = None
    if cv2 is None or not hasattr(cv2, "CascadeClassifier"):
        sharpened = sharpen(base, 0.7)
        return sharpened, {
            "applied": True,
            "method": "unsharp",
            "detector": None,
            "faces": 0,
            "model": None,
            "note": "Ansiktsfinneren er ikke tilgjengelig, så hele bildet er lett skjerpet. Koble til GFPGAN eller CodeFormer for modellbasert ansikt.",
        }
    if not CASCADE.is_file():
        return sharpen(base, 0.7), {
            "applied": True,
            "method": "unsharp",
            "detector": None,
            "faces": 0,
            "model": None,
            "note": "Haar-filen mangler. Hele bildet er lett skjerpet.",
        }
    rgb = np.asarray(base)
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    cascade = cv2.CascadeClassifier(str(CASCADE))
    faces = cascade.detectMultiScale(gray, scaleFactor=1.08, minNeighbors=5, minSize=(36, 36))
    if len(faces) == 0:
        return sharpen(base, 0.65), {
            "applied": True,
            "method": "unsharp",
            "detector": "haar",
            "faces": 0,
            "model": None,
            "note": "Ingen ansikter funnet. Hele bildet er lett skjerpet. GFPGAN eller CodeFormer kan kobles til som åpen modell.",
        }
    sharp = np.asarray(sharpen(base, 1.05)).astype(np.float32)
    soft = rgb.astype(np.float32)
    mask = np.zeros(gray.shape, np.float32)
    for (x, y, w, h) in faces:
        center = (int(x + w / 2), int(y + h / 2))
        axes = (max(1, int(w * 0.55)), max(1, int(h * 0.62)))
        cv2.ellipse(mask, center, axes, 0, 0, 360, 1.0, -1)
    blur = max(6.0, float(faces[0][2]) * 0.12)
    mask = cv2.GaussianBlur(mask, (0, 0), sigmaX=blur)[:, :, None]
    mixed = soft * (1 - mask) + sharp * mask
    out = Image.fromarray(np.clip(mixed, 0, 255).astype(np.uint8))
    return out, {
        "applied": True,
        "method": "haar-unsharp",
        "detector": "haar",
        "faces": int(len(faces)),
        "model": None,
        "license": "OpenCV Haar cascade, Apache-2.0",
        "note": "Skarphet er lagt på oppdagede ansikter. Det er ikke GFPGAN eller CodeFormer.",
    }


def gentle_tone(im: Image.Image) -> Image.Image:
    arr = np.asarray(im).astype(np.float32)
    low, high = np.percentile(arr, [0.4, 99.6])
    span = float(high - low)
    if span < 40 or span > 230:
        return im
    stretched = (arr - low) * (255.0 / span)
    return Image.fromarray(np.clip(stretched, 0, 255).astype(np.uint8))


def sharpen(im: Image.Image, amount: float) -> Image.Image:
    blur = im.filter(ImageFilter.GaussianBlur(radius=1.1))
    original = np.asarray(im).astype(np.float32)
    soft = np.asarray(blur).astype(np.float32)
    out = original + amount * (original - soft)
    return Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))


def upscale(im: Image.Image) -> tuple[Image.Image, dict]:
    width, height = im.size
    long_side = max(width, height)
    if long_side >= MAX_SIDE:
        return im, {
            "applied": False,
            "reason": "allerede-stor",
            "method": "lanczos",
            "model": None,
            "from": [width, height],
            "to": [width, height],
            "note": "Bildet er allerede stort. Real-ESRGAN kan kobles til for nevral oppskalering.",
        }
    scale = min(2.0, MAX_SIDE / long_side)
    if scale < 1.08:
        return im, {
            "applied": False,
            "reason": "for-lite-a-hente",
            "method": "lanczos",
            "from": [width, height],
            "to": [width, height],
        }
    new_size = (max(1, round(width * scale)), max(1, round(height * scale)))
    out = im.resize(new_size, Image.Resampling.LANCZOS)
    return out, {
        "applied": True,
        "method": "lanczos",
        "model": None,
        "scale": round(scale, 3),
        "from": [width, height],
        "to": list(new_size),
        "note": "Klassisk oppskalering. Koble til Real-ESRGAN for en nevral modell.",
    }


def chroma_std(im: Image.Image) -> float:
    arr = np.asarray(to_rgb(im)).astype(np.float32)
    red, green, blue = arr[:, :, 0], arr[:, :, 1], arr[:, :, 2]
    cb = -0.168736 * red - 0.331264 * green + 0.5 * blue
    cr = 0.5 * red - 0.418688 * green - 0.081312 * blue
    return float(max(cb.std(), cr.std()))


def colorize(im: Image.Image, model_path: str) -> tuple[Image.Image, dict]:
    rgb = to_rgb(im)
    spread = chroma_std(rgb)
    if spread > 8:
        return rgb, {
            "applied": False,
            "reason": "allerede-farge",
            "model": None,
            "chromaStd": round(spread, 2),
            "note": "Bildet har allerede farge, så fargelegging ble hoppet over.",
        }
    path = Path(model_path) if model_path else None
    if not path or not path.is_file():
        return rgb, {
            "applied": False,
            "reason": "model-not-installed",
            "model": "deoldify",
            "license": "MIT",
            "note": "DeOldify-filen følger ikke med. Legg den i models/deoldify.quant.onnx eller sett et lokalt program i FOTOARVEN_COLOR_BIN.",
        }
    try:
        import onnxruntime as ort
    except ImportError:
        return rgb, {
            "applied": False,
            "reason": "onnxruntime-missing",
            "model": "deoldify",
            "note": "onnxruntime er ikke installert, så DeOldify kjørte ikke.",
        }
    colored = run_deoldify(rgb, path, ort)
    return colored, {
        "applied": True,
        "model": "deoldify",
        "license": "MIT",
        "method": "luma-fra-bildet-kroma-fra-modellen",
        "note": "Åpen DeOldify-modell. Fargene er et forslag, ikke historisk fasit.",
    }


def run_deoldify(im: Image.Image, model_path: Path, ort) -> Image.Image:
    side = 256
    small = np.asarray(im.resize((side, side), Image.Resampling.LANCZOS)).astype(np.float32)
    chw = np.transpose(small, (2, 0, 1))[None, :, :, :]
    options = ort.SessionOptions()
    options.log_severity_level = 3
    session = ort.InferenceSession(str(model_path), sess_options=options, providers=["CPUExecutionProvider"])
    input_name = session.get_inputs()[0].name
    output = session.run(None, {input_name: chw})[0]
    color = output[0]
    if color.shape[0] == 3:
        color = np.transpose(color, (1, 2, 0))
    if float(np.max(color)) <= 1.5:
        color = color * 255.0
    color_im = Image.fromarray(np.clip(color, 0, 255).astype(np.uint8)).resize(im.size, Image.Resampling.LANCZOS)
    return merge_luma(im, color_im)


def merge_luma(original: Image.Image, color: Image.Image) -> Image.Image:
    source = np.asarray(original).astype(np.float32)
    tint = np.asarray(color).astype(np.float32)
    luma = 0.299 * source[:, :, 0] + 0.587 * source[:, :, 1] + 0.114 * source[:, :, 2]
    cb = -0.168736 * tint[:, :, 0] - 0.331264 * tint[:, :, 1] + 0.5 * tint[:, :, 2]
    cr = 0.5 * tint[:, :, 0] - 0.418688 * tint[:, :, 1] - 0.081312 * tint[:, :, 2]
    red = luma + 1.402 * cr
    green = luma - 0.344136 * cb - 0.714136 * cr
    blue = luma + 1.772 * cb
    merged = np.clip(np.stack([red, green, blue], axis=2), 0, 255).astype(np.uint8)
    return Image.fromarray(merged)


STEPS = {
    "scratch": lambda im, _model: remove_scratches(im),
    "face": lambda im, _model: restore_faces(im),
    "upscale": lambda im, _model: upscale(im),
    "colorize": lambda im, model: colorize(im, model),
}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--steps", required=True)
    parser.add_argument("--deoldify", default="")
    args = parser.parse_args()
    image, orientation_corrected = load_image(args.input)
    report = []
    for name in [part for part in args.steps.split(",") if part]:
        if name not in STEPS:
            fail(f"Ukjent steg: {name}")
        image, meta = STEPS[name](image, args.deoldify)
        report.append({"step": name, **meta})
    image.save(args.output, format="JPEG", quality=90, subsampling=1)
    json.dump(
        {
            "ok": True,
            "width": image.width,
            "height": image.height,
            "orientationCorrected": orientation_corrected,
            "steps": report,
        },
        sys.stdout,
    )


if __name__ == "__main__":
    main()
