"""Draws the toolbar icons (a photo with a download arrow) at 16/32/48/128 px."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "extension" / "icons"
S = 512  # drawn large, then downscaled


def draw():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    # Rounded tile with a vertical gradient.
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    top, bottom = (59, 130, 246), (37, 99, 235)
    for y in range(S):
        t = y / (S - 1)
        gd.line([(0, y), (S, y)], fill=tuple(int(top[i] + (bottom[i] - top[i]) * t) for i in range(3)) + (255,))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([16, 16, S - 16, S - 16], radius=110, fill=255)
    img.paste(grad, (0, 0), mask)
    # Photo frame.
    d.rounded_rectangle([96, 104, 416, 336], radius=28, fill=(255, 255, 255, 255))
    d.ellipse([310, 136, 366, 192], fill=(250, 204, 21, 255))  # sun
    d.polygon([(120, 312), (210, 196), (280, 280), (318, 236), (392, 312)], fill=(37, 99, 235, 255))  # hills
    # Download arrow under the photo.
    d.rectangle([232, 300, 280, 392], fill=(255, 255, 255, 255))
    d.polygon([(184, 372), (328, 372), (256, 448)], fill=(255, 255, 255, 255))
    return img


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    big = draw()
    for size in (16, 32, 48, 128):
        big.resize((size, size), Image.LANCZOS).save(OUT / f"icon-{size}.png")
    print("wrote", sorted(p.name for p in OUT.glob("*.png")))


if __name__ == "__main__":
    main()
