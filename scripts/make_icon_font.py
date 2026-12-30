"""
Makes src/app/fonts/icons.woff2: the app's own line icons at the code points its texts already use (a lock, a ruler,
play, close, a star...), so they match icons.tsx in weight and take the text's colour instead of being emoji.
Run after changing a drawing:  python scripts/make_icon_font.py   (needs: pip install fonttools brotli)
Each drawing is on a 20 x 20 grid, y down, as icons.tsx.
"""
import math, os
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

S, W = 50, 1.5  # font units a grid step; the stroke
Y = lambda y: (20 - y) * S - 150  # the middle of the grid at the middle of the capitals


def arc(cx, cy, r, a0=0, a1=360, n=None):
    n = n or max(4, int(abs(a1 - a0) / 15))
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]


def clockwise(p):
    a = sum(p[i][0] * p[(i + 1) % len(p)][1] - p[(i + 1) % len(p)][0] * p[i][1] for i in range(len(p)))
    return p if a > 0 else p[::-1]


def line(pts, w=W, closed=False):
    """A stroke with round ends and corners: a box for each step, a disc at each point."""
    out, ps = [], pts + [pts[0]] if closed else pts
    for (x0, y0), (x1, y1) in zip(ps, ps[1:]):
        d = math.hypot(x1 - x0, y1 - y0)
        if d < 1e-6: continue
        nx, ny = -(y1 - y0) / d * w / 2, (x1 - x0) / d * w / 2
        out.append([(x0 + nx, y0 + ny), (x1 + nx, y1 + ny), (x1 - nx, y1 - ny), (x0 - nx, y0 - ny)])
    return out + [arc(x, y, w / 2, n=12)[:-1] for x, y in pts]


def ring(cx, cy, r, w=W): return line(arc(cx, cy, r, n=28)[:-1], w, closed=True)
def disc(cx, cy, r): return [arc(cx, cy, r, n=20)[:-1]]
def fill(*p): return [list(p)] + line(list(p), 0.8, closed=True)
def head(x, y, dx, dy, s=3.2):
    """An arrow's head at (x, y), pointing along (dx, dy)."""
    a = math.atan2(dy, dx)
    return line([(x - s * math.cos(a - 0.75), y - s * math.sin(a - 0.75)), (x, y), (x - s * math.cos(a + 0.75), y - s * math.sin(a + 0.75))])


star = [(10 + (7.4 if i % 2 == 0 else 3.2) * math.sin(math.pi * i / 5), 10.4 - (7.4 if i % 2 == 0 else 3.2) * math.cos(math.pi * i / 5)) for i in range(10)]
body = line([(4.5, 9), (15.5, 9), (15.5, 17), (4.5, 17)], closed=True) + disc(10, 13, 1.1)
cross = lambda a, b: line([(a, a), (b, b)]) + line([(b, a), (a, b)])
tick = line([(4, 10.5), (8.2, 14.7), (16, 5.8)], 1.7)
turn = lambda m: line([(m(x), y) for x, y in [(5, 16), (5, 12), (5.6, 10.2), (7, 8.8), (9, 8), (15, 8)]]) + line([(m(x), y) for x, y in [(11.6, 4.8), (15, 8), (11.6, 11.2)]])
back = lambda m: line([(m(x), y) for x, y in [(4, 8), (12, 8)] + arc(12, 12, 4, -90, 90) + [(7, 16)]]) + line([(m(x), y) for x, y in [(7.2, 4.8), (4, 8), (7.2, 11.2)]])
round_ = lambda m: line([(m(x), y) for x, y in arc(10, 10.5, 6, -50, 230)]) + line([(m(x), y) for x, y in [(14.4, 2.2), (14, 6), (10.2, 6.2)]])
same, flip = (lambda x: x), (lambda x: 20 - x)

ICONS = {
    '🔒': body + line([(6.8, 9), (6.8, 6.5)] + arc(10, 6.2, 3.2, 180, 360) + [(13.2, 9)]),
    '🔓': body + line([(6.8, 9), (6.8, 5.5)] + arc(10, 5.2, 3.2, 180, 350)),
    '📏': line([(2.5, 13), (13, 2.5), (17.5, 7), (7, 17.5)], closed=True) + line([(5.6, 10), (7.4, 11.8)]) + line([(8.2, 7.4), (10.6, 9.8)]) + line([(10.8, 4.8), (12.6, 6.6)]),
    '👁': line([(2, 10), (4.6, 6.9), (7.4, 5.3), (10, 4.9), (12.6, 5.3), (15.4, 6.9), (18, 10), (15.4, 13.1), (12.6, 14.7), (10, 15.1), (7.4, 14.7), (4.6, 13.1)], closed=True) + ring(10, 10, 2.4),
    '🎲': line([(4, 4), (16, 4), (16, 16), (4, 16)], closed=True) + disc(7.3, 7.3, 1.2) + disc(12.7, 12.7, 1.2) + disc(10, 10, 1.2),
    '▶': fill((6, 4.2), (15.5, 10), (6, 15.8)), '◀': fill((14, 4.2), (4.5, 10), (14, 15.8)),
    '■': fill((5, 5), (15, 5), (15, 15), (5, 15)),
    '⏸': fill((5.4, 4.6), (8, 4.6), (8, 15.4), (5.4, 15.4)) + fill((12, 4.6), (14.6, 4.6), (14.6, 15.4), (12, 15.4)),
    '✕': cross(5, 15), '✗': cross(5, 15), '✓': tick, '✔': tick,
    '★': fill(*star), '☆': line(star, 1.3, closed=True),
    '⚠': line([(10, 3), (18, 16.8), (2, 16.8)], closed=True) + line([(10, 7.8), (10, 12)]) + disc(10, 14.4, 1),
    '↑': line([(10, 16.5), (10, 3.5)]) + head(10, 3.5, 0, -1, 5), '↓': line([(10, 3.5), (10, 16.5)]) + head(10, 16.5, 0, 1, 5),
    '↔': line([(2.5, 10), (17.5, 10)]) + head(2.5, 10, -1, 0, 4) + head(17.5, 10, 1, 0, 4),
    '⤢': line([(4, 16), (16, 4)]) + line([(10.5, 4), (16, 4), (16, 9.5)]) + line([(4, 10.5), (4, 16), (9.5, 16)]),
    '⤒': line([(4, 3.5), (16, 3.5)]) + line([(10, 17), (10, 7)]) + head(10, 7, 0, -1, 5),
    '↰': turn(flip), '↱': turn(same), '↶': back(same), '↷': back(flip), '↻': round_(same), '↺': round_(flip),
    '✎': line([(3.5, 16.5), (4.4, 12.6), (13.6, 3.4), (16.6, 6.4), (7.4, 15.6)], closed=True) + line([(11.6, 5.4), (14.6, 8.4)]),
    '⧉': line([(7, 7), (16.5, 7), (16.5, 16.5), (7, 16.5)], closed=True) + line([(4.6, 13), (3.5, 13), (3.5, 3.5), (13, 3.5), (13, 4.6)]),
    '⚙': ring(10, 10, 2.5) + ring(10, 10, 5.4) + sum((line([(10 + 5.4 * math.cos(a), 10 + 5.4 * math.sin(a)), (10 + 7.8 * math.cos(a), 10 + 7.8 * math.sin(a))], 2.2) for a in [math.pi * k / 4 for k in range(8)]), []),
    '⠿': [q for x in (7.2, 12.8) for y in (4.5, 10, 15.5) for q in disc(x, y, 1.25)],
    '◎': ring(10, 10, 6.8) + disc(10, 10, 2.4),
    '→': line([(3, 10), (17, 10)]) + head(17, 10, 1, 0, 4.4), '←': line([(3, 10), (17, 10)]) + head(3, 10, -1, 0, 4.4),
}
NARROW = {
    '❚': fill((2, 4.6), (4.4, 4.6), (4.4, 15.4), (2, 15.4)),
    '⋮': disc(4, 5, 1.3) + disc(4, 10, 1.3) + disc(4, 15, 1.3),
    '▸': fill((3.4, 6), (8.4, 10), (3.4, 14)), '▾': fill((1.6, 7.6), (9.6, 7.6), (5.6, 12.8)),
}
WIDTH = {'❚': 6.4, '⋮': 8, '▸': 11, '▾': 11.2}


def glyph(shapes):
    pen = TTGlyphPen(None)
    for p in shapes:
        for i, (x, y) in enumerate(clockwise(p)):
            (pen.moveTo if i == 0 else pen.lineTo)((round(x * S), round(Y(y))))
        pen.closePath()
    g = pen.glyph()
    g.flags[0] |= 0x40  # its contours overlap
    return g


def main():
    order, cmap, glyphs, adv = ['.notdef'], {}, {'.notdef': TTGlyphPen(None).glyph()}, {'.notdef': 1000}
    for ch, shapes in {**ICONS, **NARROW}.items():
        n = f'u{ord(ch):04X}'
        order.append(n)
        cmap[ord(ch)], glyphs[n], adv[n] = n, glyph(shapes), round(WIDTH.get(ch, 20) * S)
    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics({n: (adv[n], getattr(glyphs[n], 'xMin', 0) or 0) for n in order})
    fb.setupHorizontalHeader(ascent=1000, descent=-200)
    fb.setupOS2(sTypoAscender=1000, sTypoDescender=-200, usWinAscent=1000, usWinDescent=200)
    fb.setupNameTable({'familyName': 'SC Icons', 'styleName': 'Regular'})
    fb.setupPost()
    fb.font.flavor = 'woff2'
    fb.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'src', 'app', 'fonts', 'icons.woff2'))
    print('unicode-range:', ', '.join(f'U+{c:X}' for c in sorted(cmap)))


main()
