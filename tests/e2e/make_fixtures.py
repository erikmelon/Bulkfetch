"""Creates the test images used by e2e.mjs, vsco-offline.mjs, video-tabs-offline.mjs, collect-video-offline.mjs, and collect-private-offline.mjs (needs Pillow)."""
import colorsys
from pathlib import Path
from PIL import Image, ImageDraw

out = Path(__file__).resolve().parent / "fixtures"
out.mkdir(exist_ok=True)
for i in range(10):
    w, h = 1080, 1350 if i % 2 == 0 else 1080
    r, g, b = [int(c * 255) for c in colorsys.hsv_to_rgb(i / 10, 0.6, 0.9)]
    im = Image.new("RGB", (w, h), (r, g, b))
    d = ImageDraw.Draw(im)
    d.text((40, 40), f"House {i + 1}", fill=(0, 0, 0))
    d.rectangle([100 + i * 40, 300, 400 + i * 40, 600], fill=(255, 255, 255))
    im.save(out / f"house{i + 1}.jpg", quality=88)
Image.new("RGB", (640, 480), (30, 160, 90)).save(out / "garden.webp", "WEBP")
Image.new("RGB", (300, 200), (200, 60, 60)).save(out / "mislabeled.webp", "WEBP")
Image.new("RGBA", (256, 256), (20, 20, 200, 128)).save(out / "private.png")
print("fixtures written to", out)
