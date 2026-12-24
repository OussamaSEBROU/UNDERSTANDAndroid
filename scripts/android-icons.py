#!/usr/bin/env python3
"""Writes the launcher icons straight into the generated Android project.

Uses only Pillow, so the build no longer depends on @capacitor/assets / sharp
(sharp's native binary is skipped by pnpm 10 and broke the previous build).
"""
import pathlib
from PIL import Image, ImageDraw

res = pathlib.Path("android/app/src/main/res")
legacy = Image.open("assets/icon-only.png").convert("RGBA")
foreground = Image.open("assets/icon-foreground.png").convert("RGBA")

DENSITIES = {"mdpi": (48, 108), "hdpi": (72, 162), "xhdpi": (96, 216), "xxhdpi": (144, 324), "xxxhdpi": (192, 432)}


def round_icon(image: Image.Image) -> Image.Image:
    mask = Image.new("L", image.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, image.size[0] - 1, image.size[1] - 1), fill=255)
    out = Image.new("RGBA", image.size, (0, 0, 0, 0))
    out.paste(image, (0, 0), mask)
    return out


for name, (legacy_px, adaptive_px) in DENSITIES.items():
    folder = res / f"mipmap-{name}"
    folder.mkdir(parents=True, exist_ok=True)
    square = legacy.resize((legacy_px, legacy_px), Image.LANCZOS)
    square.save(folder / "ic_launcher.png")
    round_icon(square).save(folder / "ic_launcher_round.png")
    foreground.resize((adaptive_px, adaptive_px), Image.LANCZOS).save(folder / "understand_fg.png")

values = res / "values"
values.mkdir(parents=True, exist_ok=True)
(values / "understand_icon.xml").write_text(
    '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="understand_icon_bg">#1552E8</color>\n</resources>\n'
)

adaptive = res / "mipmap-anydpi-v26"
adaptive.mkdir(parents=True, exist_ok=True)
xml = (
    '<?xml version="1.0" encoding="utf-8"?>\n'
    '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
    '    <background android:drawable="@color/understand_icon_bg"/>\n'
    '    <foreground android:drawable="@mipmap/understand_fg"/>\n'
    "</adaptive-icon>\n"
)
for file in ("ic_launcher.xml", "ic_launcher_round.xml"):
    (adaptive / file).write_text(xml)

print("icons written")
