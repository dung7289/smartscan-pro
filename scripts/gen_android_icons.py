from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
RES_DIR = ROOT / "android" / "app" / "src" / "main" / "res"


def draw_icon(size: int, round_mask: bool = False, foreground_only: bool = False) -> Image.Image:
    if foreground_only:
        img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    else:
        img = Image.new("RGBA", (size, size), (30, 41, 59, 255))
    d = ImageDraw.Draw(img)

    if round_mask and not foreground_only:
        mask = Image.new("L", (size, size), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, size - 1, size - 1), fill=255)
        bg = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        bg.paste(img, (0, 0), mask)
        img = bg
        d = ImageDraw.Draw(img)

    # Scale factor relative to 128x128 reference
    pad_scale = 0.72 if foreground_only else 1.0
    s = size * pad_scale
    ox = (size - s) / 2
    oy = (size - s) / 2

    def rx(v):
        return int(round(ox + (v / 128.0) * s))

    def ry(v):
        return int(round(oy + (v / 128.0) * s))

    def rw(v):
        return max(1, int(round((v / 128.0) * s)))

    # Paper sheet
    d.rounded_rectangle(
        [rx(28), ry(20), rx(100), ry(108)],
        radius=rw(10),
        fill=(248, 250, 252, 255),
    )

    # Document text lines
    line_w = max(2, rw(6))
    d.line([rx(42), ry(42), rx(86), ry(42)], fill=(51, 65, 85, 255), width=line_w)
    d.line([rx(42), ry(56), rx(86), ry(56)], fill=(51, 65, 85, 255), width=line_w)
    d.line([rx(42), ry(70), rx(72), ry(70)], fill=(51, 65, 85, 255), width=line_w)

    # Emerald scanner corner brackets
    br_w = max(2, rw(6))
    green = (16, 185, 129, 255)
    # TL
    d.line([rx(18), ry(38), rx(18), ry(18), rx(38), ry(18)], fill=green, width=br_w, joint="curve")
    # TR
    d.line([rx(90), ry(18), rx(110), ry(18), rx(110), ry(38)], fill=green, width=br_w, joint="curve")
    # BL
    d.line([rx(18), ry(90), rx(18), ry(110), rx(38), ry(110)], fill=green, width=br_w, joint="curve")
    # BR
    d.line([rx(90), ry(110), rx(110), ry(110), rx(110), ry(90)], fill=green, width=br_w, joint="curve")

    # Blue scan laser bar
    d.rounded_rectangle(
        [rx(20), ry(62), rx(108), ry(68)],
        radius=rw(3),
        fill=(37, 99, 235, 255),
    )

    return img


DENSITIES = {
    "mipmap-mdpi": (48, 108),
    "mipmap-hdpi": (72, 162),
    "mipmap-xhdpi": (96, 216),
    "mipmap-xxhdpi": (144, 324),
    "mipmap-xxxhdpi": (192, 432),
}

for folder, (launcher_px, fg_px) in DENSITIES.items():
    out_dir = RES_DIR / folder
    out_dir.mkdir(parents=True, exist_ok=True)
    draw_icon(launcher_px, round_mask=False).save(out_dir / "ic_launcher.png")
    draw_icon(launcher_px, round_mask=True).save(out_dir / "ic_launcher_round.png")
    draw_icon(fg_px, foreground_only=True).save(out_dir / "ic_launcher_foreground.png")

print("Generated Android launcher icons successfully.")
