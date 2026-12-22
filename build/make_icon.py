# app icon: dark rounded square, three glowing ice-blue tubes (the Lights logo)
from PIL import Image, ImageDraw, ImageFilter
import os, subprocess, sys
S = 1024; out = sys.argv[1]
def icon(size):
    k = size / S
    base = Image.new('RGBA', (size, size), (0, 0, 0, 0))
    m = Image.new('L', (size, size), 0); ImageDraw.Draw(m).rounded_rectangle([int(100*k), int(100*k), int(924*k), int(924*k)], radius=int(185*k), fill=255)
    bg = Image.new('RGBA', (size, size), (0, 0, 0, 0)); d = ImageDraw.Draw(bg)
    for y in range(size):                                    # subtle vertical gradient
        t = y / size; c = (int(14 + 8*t), int(16 + 6*t), int(24 + 10*t), 255); d.line([(0, y), (size, y)], fill=c)
    base.paste(bg, (0, 0), m)
    glow = Image.new('RGBA', (size, size), (0, 0, 0, 0)); g = ImageDraw.Draw(glow)
    tubes = Image.new('RGBA', (size, size), (0, 0, 0, 0)); tdr = ImageDraw.Draw(tubes)
    for i, a in enumerate([1, .72, .46]):
        y0 = int((313 + i*162) * k); h = int(74 * k); x0, x1 = int(230*k), int(794*k)
        g.rounded_rectangle([x0 - int(10*k), y0 - int(10*k), x1 + int(10*k), y0 + h + int(10*k)], radius=h//2, fill=(40, 170, 255, int(255*a)))
        tdr.rounded_rectangle([x0, y0, x1, y0 + h], radius=h//2, fill=(64, 191, 255, int(255*a)))
        ci = int(22*k); tdr.rounded_rectangle([x0 + ci, y0 + ci, x1 - ci, y0 + h - ci], radius=(h - 2*ci)//2, fill=(215, 242, 255, int(255*a)))
    glow = glow.filter(ImageFilter.GaussianBlur(46 * k))
    layer = Image.alpha_composite(Image.alpha_composite(glow, glow), glow); layer = Image.alpha_composite(layer, tubes)
    clip = Image.new('RGBA', (size, size), (0, 0, 0, 0)); clip.paste(layer, (0, 0), m)
    return Image.alpha_composite(base, clip)
os.makedirs(out + '.iconset', exist_ok=True)
for s in [16, 32, 128, 256, 512]:
    icon(s).save(f'{out}.iconset/icon_{s}x{s}.png'); icon(s*2).save(f'{out}.iconset/icon_{s}x{s}@2x.png')
icon(1024).save(out + '_preview.png')
subprocess.run(['iconutil', '-c', 'icns', out + '.iconset', '-o', out + '.icns'], check=True)
print('ok')
