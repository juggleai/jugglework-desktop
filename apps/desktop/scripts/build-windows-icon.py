"""Build the Windows-only icon from the shared artwork (requires Pillow)."""

import struct
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw


SIZES = (16, 24, 32, 48, 64, 128, 256)
ICONS = Path(__file__).resolve().parents[1] / "resources" / "icons"


def build():
    with Image.open(ICONS / "icon.png") as artwork:
        artwork = artwork.convert("RGBA")
    mask = Image.new("L", artwork.size)
    width, height = artwork.size
    ImageDraw.Draw(mask).rounded_rectangle(
        (0, 0, width - 1, height - 1), radius=round(width * 0.22), fill=255
    )
    artwork.putalpha(ImageChops.multiply(artwork.getchannel("A"), mask))

    entries, frames = [], []
    offset = 6 + 16 * len(SIZES)
    for size in SIZES:
        frame = artwork.resize((size, size), Image.Resampling.LANCZOS)
        with BytesIO() as buffer:
            frame.save(buffer, format="PNG", optimize=True)
            png = buffer.getvalue()
        entries.append(struct.pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(png), offset))
        frames.append(png)
        offset += len(png)
    (ICONS / "icon.ico").write_bytes(struct.pack("<HHH", 0, 1, len(SIZES)) + b"".join(entries + frames))


if __name__ == "__main__":
    build()
