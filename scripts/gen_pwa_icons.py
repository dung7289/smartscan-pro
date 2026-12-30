from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
PUB_DIR = ROOT / "public"
PUB_DIR.mkdir(parents=True, exist_ok=True)


def draw_pwa_icon(size: int) -> Image.Image:
    # Solid opaque #1E293B background (required for crisp iOS apple-touch-icon)
    img = Image.new("RGB", (size, size), (30, 41, 59))
    d = ImageDraw.Draw(img)

    pad_scale = 0.86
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
        fill=(248, 250, 252),
    )

    # Document lines
    line_w = max(2, rw(6))
    d.line([rx(42), ry(42), rx(86), ry(42)], fill=(51, 65, 85), width=line_w)
    d.line([rx(42), ry(56), rx(86), ry(56)], fill=(51, 65, 85), width=line_w)
    d.line([rx(42), ry(70), rx(72), ry(70)], fill=(51, 65, 85), width=line_w)

    # Emerald corner brackets
    br_w = max(2, rw(6))
    green = (16, 185, 129)
    d.line([rx(18), ry(38), rx(18), ry(18), rx(38), ry(18)], fill=green, width=br_w, joint="curve")
    d.line([rx(90), ry(18), rx(110), ry(18), rx(110), ry(38)], fill=green, width=br_w, joint="curve")
    d.line([rx(18), ry(90), rx(18), ry(110), rx(38), ry(110)], fill=green, width=br_w, joint="curve")
    d.line([rx(90), ry(110), rx(110), ry(110), rx(110), ry(90)], fill=green, width=br_w, joint="curve")

    # Blue scan laser bar
    d.rounded_rectangle(
        [rx(20), ry(62), rx(108), ry(68)],
        radius=rw(3),
        fill=(37, 99, 235),
    )

    return img


draw_pwa_icon(180).save(PUB_DIR / "apple-touch-icon.png")
draw_pwa_icon(192).save(PUB_DIR / "icon-192.png")
draw_pwa_icon(512).save(PUB_DIR / "icon-512.png")
print("Generated PWA & iOS icons in public/: apple-touch-icon.png, icon-192.png, icon-512.png")
