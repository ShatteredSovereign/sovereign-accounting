#!/usr/bin/env python3
"""Renders docs/demo.gif from the captured output of run.mjs. Every line shown is copied from that output.

  node examples/synthetic-small-business/run.mjs /tmp/demo-books --force > /tmp/demo-run.txt
  python3 examples/synthetic-small-business/render-gif.py /tmp/demo-run.txt docs/demo.gif

Needs Pillow and DejaVu Sans Mono. Nothing here invents text: a scene is a command and a slice of the real output.
"""
import re
import sys
from PIL import Image, ImageDraw, ImageFont

src, dst = sys.argv[1], sys.argv[2]
raw = open(src, encoding='utf8').read().split('\n')


def block(start, end=None, limit=None):
    """Lines after the first one containing start, up to (not including) the first later one containing end."""
    i = next(k for k, l in enumerate(raw) if start in l)
    j = len(raw) if end is None else next(k for k in range(i + 1, len(raw)) if end in raw[k])
    out = raw[i + 1:j]
    while out and out[-1] == '':
        out.pop()
    return out[:limit] if limit else out


def line(prefix):
    return next(l for l in raw if l.startswith(prefix))


scenes = []
scenes.append(('sa intake data/statements --as rules-bot', block('$ sa intake', '$ sa sources')[:4] + [''] + [line('2 added')]))
scenes.append(('sa propose proposal-1.json --as rules-bot', block('$ sa propose proposal-1.json', '... 67 more', limit=14)
               + ['... 67 more proposals, one per statement row', '', line('69 proposals')]))
scenes.append(('# what the checks refuse', block('=== 4.', '=== 5.')))
scenes.append(('sa sign proposal:1 --as jordan   (typed in a terminal)', [
    line('You are signing proposal:1'), line('Type the first 8'), line('Signed: sig:1'), '',
    '$ sa post 1 --as jordan', line('Posted JE-0001'), '',
    '... 68 more signed and posted', '', '$ sa status'] + block('$ sa status', '=== 6.')[:3]))
scenes.append(('sa tb --as-of 2026-03-31', block('$ sa tb --as-of', '$ sa gl')))
pl = block('=== 7.', '=== 8.')
net = next(k for k, l in enumerate(pl) if 'Net income' in l and 'quarter' not in l)
rec = next(k for k, l in enumerate(pl) if l.startswith('Reconciliation'))
scenes.append(('# profit and loss and reconciliation, computed from the tb and gl output', pl[net - 2:net + 1] + [''] + pl[rec:]))
scenes.append(('sa verify', block('$ sa verify', '=== 9.')[:2] + ['', '$ sa verify --books tampered/books.sqlite  (one byte of a statement changed)']
               + block('$ sa verify --books tampered', 'head ', limit=3) + [line('(exit code')]))

W, H = 1180, 580
FS = 15
font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf', FS)
bold = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf', FS)
LH, TOP, LEFT = 21, 46, 18
BG, FG, DIM, GRN, RED, BAR = (13, 17, 23), (201, 209, 217), (125, 133, 144), (63, 185, 80), (255, 123, 114), (22, 27, 34)
DOLLAR = chr(36)


def color(t):
    if t.startswith('refused') or 'FAILED' in t or 'SOURCE_CHANGED' in t or '(exit code 1)' in t:
        return RED
    if t.startswith(('OK:', 'Signed', 'Posted', 'Debits equal')) or t.endswith(' 0.00') or 'added' in t[:20]:
        return GRN
    if t.startswith(('...', DOLLAR, '#', 'head')):
        return DIM
    return FG


def frame(cmd, shown, cursor=False):
    im = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(im)
    d.rectangle([0, 0, W, 30], fill=BAR)
    for k, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse([14 + k * 20, 9, 26 + k * 20, 21], fill=c)
    d.text((90, 7), 'sovereign-accounting  |  Pelican Demo Fabrication LLC (SYNTHETIC)  |  100% made-up data', font=font, fill=DIM)
    text = cmd + ('_' if cursor else '')
    if cmd.startswith('#'):
        d.text((LEFT, TOP), text, font=bold, fill=DIM)
    else:
        d.text((LEFT, TOP), DOLLAR + ' ', font=bold, fill=GRN)
        d.text((LEFT + 2 * font.getlength('M'), TOP), text, font=bold, fill=FG)
    y = TOP + LH
    for t in shown:
        d.text((LEFT, y), t, font=font, fill=color(t))
        y += LH
    return im


MAXC = 128


def wrap(t):
    """Wrap a long line at a '; ' or space boundary so nothing is cut off. The words are unchanged."""
    parts = []
    while len(t) > MAXC:
        k = t.rfind('; ', 0, MAXC)
        k = k + 1 if k > 20 else t.rfind(' ', 0, MAXC)
        parts.append(t[:k])
        t = '           ' + t[k:].lstrip()
    return parts + [t]


frames, durs = [], []
for cmd, out in scenes:
    out = [re.sub(r'\s+$', '', t) for t in out]
    out = [w for t in out for w in wrap(t)]
    assert len(out) <= 24, (cmd, len(out))
    for n in range(0, len(cmd) + 1, 6):
        frames.append(frame(cmd[:n], [], True))
        durs.append(60)
    frames.append(frame(cmd, []))
    durs.append(250)
    step = max(1, len(out) // 4)
    for n in range(step, len(out) + 1, step):
        frames.append(frame(cmd, out[:n]))
        durs.append(220)
    if len(out) % step:
        frames.append(frame(cmd, out))
        durs.append(220)
    durs[-1] = 2600
pal = [f.quantize(colors=24, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE) for f in frames]
pal[0].save(dst, save_all=True, append_images=pal[1:], duration=durs, loop=0, optimize=True, disposal=1)
print('wrote', dst, len(frames), 'frames')
