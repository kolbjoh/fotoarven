#!/usr/bin/env python3
"""Last ned den åpne DeOldify-ONNX-filen gratisverktøyet allerede peker på.

Filen lagres i models/ og er gitignorert. Skriptet kontakter GitHub.
"""
from __future__ import annotations

import urllib.request
from pathlib import Path

URL = "https://raw.githubusercontent.com/linmingren/openmodels/main/models/deoldify/deoldify.quant.onnx"
DEST = Path(__file__).resolve().parents[1] / "models" / "deoldify.quant.onnx"


def main() -> None:
    DEST.parent.mkdir(parents=True, exist_ok=True)
    if DEST.is_file() and DEST.stat().st_size > 1_000_000:
        print(f"Finnes allerede: {DEST}")
        return
    print(f"Laster ned {URL}")
    req = urllib.request.Request(URL, headers={"User-Agent": "FotoarvenDemo/0.1"})
    with urllib.request.urlopen(req, timeout=120) as response, DEST.open("wb") as out:
        out.write(response.read())
    print(f"Lagret {DEST} ({DEST.stat().st_size} byte)")


if __name__ == "__main__":
    main()
