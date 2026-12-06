"""Builds every DripLove app icon from the one source artwork (heart + ring on purple).

Usage: python3 make_icons.py <source.png> <repo root> [--preview <out.png>]
"""
import os
import sys

import numpy as np
from PIL import Image, ImageDraw

SRC, ROOT = sys.argv[1], sys.argv[2]
PREVIEW = sys.argv[sys.argv.index('--preview') + 1] if '--preview' in sys.argv else None

BG = (153, 36, 255)  # #9924FF - the artwork's own purple, used flat everywhere
BG_HEX = '#9924FF'

# ---------------------------------------------------------------------------------------------------------------
# 1. Lift the drawing off its purple background (colour unmixing), so it can be placed at any size and margin.
src = np.asarray(Image.open(SRC).convert('RGB')).astype(np.float64)
P = np.array(BG, dtype=np.float64)
d = src - P
den = np.where(d > 0, 255 - P, P)
# A channel with almost no room to move (the purple's green is 3) can't measure coverage: a 1-point wobble
# would read as solid. Only channels with real headroom count.
alpha_c = np.where(den >= 40, np.abs(d) / np.maximum(den, 1), 0)
alpha = alpha_c.max(axis=2)
alpha = np.clip((alpha - 0.07) / (0.85 - 0.07), 0, 1)  # background noise -> 0, solid drawing -> 1
a3 = alpha[..., None]
fg = np.where(a3 > 0, (src - (1 - a3) * P) / np.maximum(a3, 1e-6), P)
fg = np.clip(fg, 0, 255)

# Flat colours: solid pixels close to the palette are snapped to it (removes the source's soft noise).
reds = fg[(alpha > 0.99) & (fg[..., 0] > 200) & (fg[..., 1] < 60) & (fg[..., 2] < 70)]
RED = np.median(reds, axis=0) if len(reds) else np.array([245, 0, 15.0])
palette = np.array([[255, 255, 255], [0, 0, 0], RED])
solid = alpha > 0.99
dist = np.linalg.norm(fg[..., None, :] - palette[None, None, :, :], axis=-1)
nearest = dist.argmin(axis=-1)
close = dist.min(axis=-1) < 55
snap = solid & close
fg[snap] = palette[nearest[snap]]

# The drawing's real bounds: rows/columns with a run of solid pixels (stray noise specks at the image border don't
# count), then everything outside those bounds is cleared.
solid_mask = alpha > 0.5
cols = np.nonzero(solid_mask.sum(axis=0) >= 4)[0]
rows = np.nonzero(solid_mask.sum(axis=1) >= 4)[0]
x0, x1, y0, y1 = cols.min(), cols.max(), rows.min(), rows.max()
pad = 6
x0, y0 = max(0, x0 - pad), max(0, y0 - pad)
x1, y1 = min(alpha.shape[1] - 1, x1 + pad), min(alpha.shape[0] - 1, y1 + pad)
keep = np.zeros_like(alpha, dtype=bool)
keep[y0:y1 + 1, x0:x1 + 1] = True
alpha = np.where(keep, alpha, 0)
rgba = np.dstack([fg, alpha * 255]).round().astype(np.uint8)
art = Image.fromarray(rgba)
bbox = (x0, y0, x1 + 1, y1 + 1)
art = art.crop(bbox)
# Transparent pixels carry the background colour, so resampling never darkens the edges.
arr = np.asarray(art).copy()
arr[arr[..., 3] == 0, :3] = BG
art = Image.fromarray(arr)
aw, ah = art.size
print('red', RED.round(), 'art bbox', bbox, 'aspect', round(aw / ah, 3))

# Distance of the farthest drawn pixel from the art's centre, as a fraction of the art width (for round masks).
ys, xs = np.nonzero(np.asarray(art)[..., 3] > 8)
far = np.sqrt(((xs - aw / 2) ** 2 + (ys - ah / 2) ** 2)).max() / aw


def place(n, width_frac=None, radius_frac=None, bg=True):
    """n x n canvas, art centred; sized by its width (width_frac) or by its farthest pixel (radius_frac)."""
    big = n * 4  # draw large, then downscale once - crisp at every size
    if radius_frac is not None:
        w = radius_frac * big / far
    else:
        w = width_frac * big
    h = w * ah / aw
    scaled = art.resize((max(1, round(w)), max(1, round(h))), Image.LANCZOS)
    canvas = Image.new('RGBA', (big, big), BG + (255,) if bg else BG + (0,))
    canvas.alpha_composite(scaled, (round((big - scaled.width) / 2), round((big - scaled.height) / 2)))
    return canvas.resize((n, n), Image.LANCZOS)


def masked(img, shape):
    n = img.width
    big = n * 4
    mask = Image.new('L', (big, big), 0)
    dr = ImageDraw.Draw(mask)
    if shape == 'circle':
        dr.ellipse((0, 0, big - 1, big - 1), fill=255)
    else:  # rounded square, like the legacy launcher icons
        dr.rounded_rectangle((0, 0, big - 1, big - 1), radius=round(big * 0.18), fill=255)
    out = img.copy()
    out.putalpha(mask.resize((n, n), Image.LANCZOS))
    return out


def save(img, rel, rgb=False, **kw):
    path = os.path.join(ROOT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    (img.convert('RGB') if rgb else img).save(path, **kw)
    return path


ICON_W = 0.84      # iOS / App Store / Play Store / web: art width on the square
FAVICON_W = 0.90   # tiny sizes: a little bigger so it reads in a browser tab
ADAPTIVE_R = 0.30  # Android adaptive foreground: farthest pixel within the 66dp safe circle of the 108dp layer
LEGACY_R = 0.42    # legacy round / rounded-square launcher icons

out = {}
# iOS + App Store (no transparency allowed)
master = place(1024, ICON_W)
out['ios'] = save(master, 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png', rgb=True)
# Store listing / brand masters kept in the repo
save(master, 'resources/app-icon/driplove-app-icon-1024.png', rgb=True)
save(place(512, ICON_W), 'resources/app-icon/play-store-icon-512.png', rgb=True)
art.save(os.path.join(ROOT, 'resources/app-icon/driplove-icon-art.png'))

# Android
for dens, px in {'mdpi': 48, 'hdpi': 72, 'xhdpi': 96, 'xxhdpi': 144, 'xxxhdpi': 192}.items():
    fg_px = round(px * 108 / 48)
    save(place(fg_px, radius_frac=ADAPTIVE_R, bg=False), f'android/app/src/main/res/mipmap-{dens}/ic_launcher_foreground.png')
    legacy = place(px, radius_frac=LEGACY_R)
    save(masked(legacy, 'rounded'), f'android/app/src/main/res/mipmap-{dens}/ic_launcher.png')
    save(masked(legacy, 'circle'), f'android/app/src/main/res/mipmap-{dens}/ic_launcher_round.png')

# Web
save(place(180, ICON_W), 'public/apple-touch-icon.png', rgb=True)
save(place(512, ICON_W), 'public/driplove-icon.png', rgb=True)
fav = place(256, FAVICON_W).convert('RGB')
save(fav.resize((128, 128), Image.LANCZOS), 'public/favicon.png', rgb=True)
save(fav.resize((128, 128), Image.LANCZOS), 'public/favicon.webp', rgb=True, quality=92)
fav.save(os.path.join(ROOT, 'public/favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])

print('far', round(far, 3), 'bg', BG_HEX)

if PREVIEW:
    tiles = [
        masked(Image.open(out['ios']).convert('RGBA').resize((300, 300), Image.LANCZOS), 'rounded'),
        Image.open(os.path.join(ROOT, 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_round.png')).convert('RGBA').resize((300, 300), Image.LANCZOS),
    ]
    # Adaptive icon as Android draws it: background colour + foreground, circle and squircle masks.
    fgimg = Image.open(os.path.join(ROOT, 'android/app/src/main/res/mipmap-xxxhdpi/ic_launcher_foreground.png')).convert('RGBA')
    comp = Image.new('RGBA', fgimg.size, BG + (255,))
    comp.alpha_composite(fgimg)
    inner = comp.crop((round(fgimg.width * 18 / 108),) * 2 + (round(fgimg.width * 90 / 108),) * 2).resize((300, 300), Image.LANCZOS)
    tiles.append(masked(inner, 'circle'))
    tiles.append(masked(inner, 'rounded'))
    for s in (64, 32, 16):
        tiles.append(Image.open(os.path.join(ROOT, 'public/favicon.ico')).convert('RGBA').resize((s, s), Image.LANCZOS) if s == 64 else fav.resize((s, s), Image.LANCZOS).convert('RGBA'))
    W = sum(t.width for t in tiles) + 30 * len(tiles) + 30
    sheet = Image.new('RGBA', (W, 360), (236, 236, 240, 255))
    x = 30
    for t in tiles:
        sheet.alpha_composite(t, (x, (360 - t.height) // 2))
        x += t.width + 30
    sheet.save(PREVIEW)
