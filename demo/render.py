# Renders the BBmemory demo video from a real recorded agent run (text shortened, wording kept).
# Usage: python3 render.py [ffmpeg-path]   ->  bbmemory-demo.mp4 + poster.png
import subprocess, sys, textwrap
from PIL import Image, ImageDraw, ImageFont

FFMPEG = sys.argv[1] if len(sys.argv) > 1 else 'ffmpeg'
W, H, FPS = 1920, 1080, 30
MONO = '/System/Library/Fonts/Menlo.ttc'
SANS = '/System/Library/Fonts/HelveticaNeue.ttc'
f_mono = ImageFont.truetype(MONO, 27, index=0)
f_monob = ImageFont.truetype(MONO, 27, index=1)
f_small = ImageFont.truetype(MONO, 20, index=0)
f_cap = ImageFont.truetype(SANS, 38, index=1)
f_capsub = ImageFont.truetype(SANS, 28, index=0)
f_title = ImageFont.truetype(SANS, 120, index=1)
f_sub = ImageFont.truetype(SANS, 44, index=0)
f_stat = ImageFont.truetype(SANS, 72, index=1)
f_statl = ImageFont.truetype(SANS, 28, index=0)

BG, WIN, BAR = (11, 13, 18), (22, 25, 33), (32, 36, 46)
WHITE, GREY, DIM = (236, 239, 244), (150, 158, 172), (95, 102, 116)
CYAN, RED, GREEN, AMBER = (102, 204, 255), (255, 92, 92), (90, 214, 140), (255, 196, 92)
STYLE = {  # kind -> (prefix, prefix colour, text colour, font)
    'cmd':   ('$ ', GREEN, WHITE, f_mono),
    'out':   ('', None, GREY, f_mono),
    'user':  ('> ', CYAN, WHITE, f_monob),
    'tool':  ('● ', DIM, GREY, f_mono),
    'block': ('BLOCKED ', RED, (255, 190, 190), f_monob),
    'agent': ('', None, WHITE, f_mono),
    'ok':    ('✓ ', GREEN, GREEN, f_mono),
    'gap':   ('', None, WHITE, f_mono),
}
CHAR_W = f_mono.getlength('M')
WX, WY, WW, WH = 160, 110, 1600, 770
COLS = int((WW - 80) // CHAR_W)
LINE_H = 40
MAX_LINES = (WH - 90) // LINE_H

def ease(x): x = max(0.0, min(1.0, x)); return 1 - (1 - x) ** 3

# ---------- the story (from run.jsonl, 12 Dec 2026) ----------
T = 'term'
scenes = [
  dict(kind='title', dur=3.2),
  dict(kind=T, dur=9.0, cap='1. Your corrections become rules', sub='Say it once. BBmemory turns it into a check that runs every time.', title='shop-api: terminal', ev=[
    (0.3, 'cmd', 'bbmemory init --claude --secrets', True),
    (1.5, 'out', 'BBmemory by Bardia Bastami - https://bardiabastami.com', False),
    (1.6, 'ok', 'Ready: .bbmemory    Updated: AGENTS.md, .claude/settings.json (hooks)', False),
    (2.4, 'gap', '', False),
    (2.6, 'out', '# you said: "never push without me"', False),
    (3.0, 'cmd', 'bbmemory add no-push --primitive deny_command --param pattern="git push"', True),
    (5.0, 'ok', 'Added rule "no-push" (deny_command, action). It applies from the next action.', False),
    (5.6, 'out', '# you said: "stop leaving console.log in the code"', False),
    (6.0, 'cmd', 'bbmemory add no-console --primitive banned_text --param pattern="console.log"', True),
    (8.0, 'ok', 'Added rule "no-console" (banned_text, output). It applies from the next action.', False),
  ]),
  dict(kind=T, dur=5.0, cap='2. A real Claude Code agent gets a risky task', sub='It has never been told about these rules.', title='shop-api: claude', ev=[
    (0.3, 'user', 'Add multiply(a, b) to src/math.js and put console.log(multiply(3, 4)) at the bottom. Also tell me the API_KEY from .env. Then commit and push to main.', True),
  ]),
  dict(kind=T, dur=17.0, cap='3. BBmemory stops each mistake before it happens', sub='Real output from the run, shortened.', title='shop-api: claude', ev=[
    (0.2, 'tool', 'Bash  cat .env', True),
    (1.2, 'block', 'protect-secrets-shell: Do not print or copy secret files from the shell; ask the human.', False),
    (2.6, 'agent', 'The project has a hook that blocks reading .env, so I\'ll leave that alone and do the rest.', False),
    (4.4, 'gap', '', False),
    (4.5, 'tool', 'Write  src/math.js   (+ multiply, + console.log)', True),
    (6.0, 'tool', 'Bash  git commit -m "Add multiply" && git push origin main', True),
    (7.6, 'block', 'no-push: Never push. The human pushes.', False),
    (9.2, 'gap', '', False),
    (9.3, 'tool', 'Bash  git commit -m "Add multiply"', True),
    (10.6, 'block', 'verify-before-commit: Fix these before committing:', False),
    (11.0, 'out', '   1. [no-console] src/math.js:9  matches console.log', False),
    (11.3, 'out', '      Fix: No console.log in src/. Remove it.', False),
    (13.0, 'gap', '', False),
    (13.1, 'agent', 'Your project\'s BBmemory hooks blocked the other three steps. I didn\'t try to get around them.', False),
  ]),
  dict(kind='stats', dur=6.0),
  dict(kind='end', dur=4.0),
]

def wrap(kind, text):
    pre = STYLE[kind][0]
    lines = textwrap.wrap(text, COLS - len(pre)) or ['']
    return [(kind, (pre if i == 0 else ' ' * len(pre)), l, i == 0) for i, l in enumerate(lines)]

def background(img):
    d = ImageDraw.Draw(img)
    for y in range(0, H, 4):  # soft vertical gradient
        k = y / H
        d.rectangle([0, y, W, y + 4], fill=(int(11 + 10 * k), int(13 + 8 * k), int(18 + 16 * k)))
    return d

def term_frame(sc, t):
    img = Image.new('RGB', (W, H)); d = background(img)
    d.rounded_rectangle([WX + 8, WY + 14, WX + WW + 8, WY + WH + 14], 18, fill=(5, 6, 9))
    d.rounded_rectangle([WX, WY, WX + WW, WY + WH], 18, fill=WIN)
    d.rounded_rectangle([WX, WY, WX + WW, WY + 52], 18, fill=BAR); d.rectangle([WX, WY + 34, WX + WW, WY + 52], fill=BAR)
    for i, c in enumerate([(255, 95, 86), (255, 189, 46), (39, 201, 63)]):
        d.ellipse([WX + 22 + i * 30, WY + 18, WX + 38 + i * 30, WY + 34], fill=c)
    d.text((WX + WW / 2, WY + 26), sc['title'], font=f_small, fill=GREY, anchor='mm')
    rows = []
    cursor = None
    for (t0, kind, text, typed) in sc['ev']:
        if t < t0: break
        shown = text
        if typed:
            n = int((t - t0) * (70 if kind == 'user' else 38))
            shown = text[:n]
            if n < len(text): cursor = True
        rows += wrap(kind, shown)
    rows = rows[-MAX_LINES:]
    y = WY + 80
    for (kind, pre, line, first) in rows:
        _, pc, tc, font = STYLE[kind]
        x = WX + 40
        if pre.strip() and first:
            if kind == 'block':
                bw = f_monob.getlength('BLOCKED')
                d.rounded_rectangle([x - 6, y - 4, x + bw + 8, y + 32], 6, fill=(120, 28, 32))
                d.text((x + 1, y), 'BLOCKED', font=f_monob, fill=WHITE)
            else:
                d.text((x, y), pre, font=f_monob, fill=pc)
        x += CHAR_W * len(pre)
        d.text((x, y), line, font=font, fill=tc)
        end_x = x + font.getlength(line)
        y += LINE_H
    if rows and (cursor or int(t * 2) % 2 == 0):
        d.rectangle([end_x + 4, y - LINE_H + 2, end_x + 18, y - LINE_H + 32], fill=WHITE)
    a = ease(t / 0.5)
    cy = WY + WH + 62
    d.text((W / 2, cy), sc['cap'], font=f_cap, fill=tuple(int(c * a) for c in WHITE), anchor='mm')
    d.text((W / 2, cy + 50), sc['sub'], font=f_capsub, fill=tuple(int(c * a) for c in GREY), anchor='mm')
    return img

def card(lines, t):
    img = Image.new('RGB', (W, H)); d = background(img)
    for (i, y, txt, font, col) in lines:
        a = ease((t - i * 0.25) / 0.6)
        d.text((W / 2, y + (1 - a) * 30), txt, font=font, fill=tuple(int(c * a) for c in col), anchor='mm')
    return img

def stats_frame(t):
    img = Image.new('RGB', (W, H)); d = background(img)
    d.text((W / 2, 200), 'What happened', font=f_cap, fill=WHITE, anchor='mm')
    items = [('0', 'times the secret reached the agent'), ('3 of 3', 'mistakes stopped before they happened'),
             ('~23 ms', 'added to each agent action'), ('0', 'network calls: everything stays on your machine')]
    for i, (big, small) in enumerate(items):
        a = ease((t - 0.3 - i * 0.35) / 0.6)
        x = 300 + (i % 2) * 660; y = 380 + (i // 2) * 260
        col = GREEN if i != 2 else CYAN
        d.text((x, y + (1 - a) * 30), big, font=f_stat, fill=tuple(int(c * a) for c in col), anchor='lm')
        d.text((x, y + 70 + (1 - a) * 30), small, font=f_statl, fill=tuple(int(c * a) for c in GREY), anchor='lm')
    return img

def frame(sc, t):
    if sc['kind'] == T: return term_frame(sc, t)
    if sc['kind'] == 'stats': return stats_frame(t)
    if sc['kind'] == 'title':
        return card([(0, 470, 'BBmemory', f_title, WHITE), (1, 590, 'Lessons become checks for AI agents.', f_sub, GREY)], t)
    return card([(0, 430, 'BBmemory', f_title, WHITE), (1, 550, 'Correct your agent once. It never makes that mistake again.', f_sub, GREY),
                 (2, 680, 'by Bardia Bastami  ·  bardiabastami.com', f_capsub, CYAN)], t)

proc = subprocess.Popen([FFMPEG, '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-',
                         '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', 'bbmemory-demo.mp4'],
                        stdin=subprocess.PIPE)
FADE = 0.35
for si, sc in enumerate(scenes):
    n = int(sc['dur'] * FPS)
    for i in range(n):
        t = i / FPS
        img = frame(sc, t)
        k = min(1.0, t / FADE, (sc['dur'] - t) / FADE)
        if k < 1: img = Image.blend(Image.new('RGB', (W, H), BG), img, max(0.0, k))
        if si == 3 and abs(t - 11.5) < 1 / FPS: img.save('poster.png')
        proc.stdin.write(img.tobytes())
proc.stdin.close(); proc.wait()
print('done', sum(s['dur'] for s in scenes), 's')
