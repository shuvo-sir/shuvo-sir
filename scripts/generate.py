#!/usr/bin/env python3
import calendar
import datetime as dt
import io
import json
import os
import urllib.request
from html import escape

from PIL import Image, ImageOps

USER = os.environ.get("GH_USER", "shuvo-sir")
TOKEN = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
OUT = os.environ.get("OUT_DIR", "assets")

# --- THEME ---
BG = "#0a0f0b"
BAR_BG = "#111a13"
TILE_BG = "#0d150f"
BORDER = "#1d3a24"
GREEN = "#39ff14"
MUTED = "#5f8f6a"
TEXT = "#ffffff"
BLUE = "#58a6ff"
LEVELS = ["#142019", "#0e5a22", "#12923a", "#1fd648", "#39ff14"]
ASCII_SHADES = ["#444444", "#666666", "#888888", "#bbbbbb", "#ffffff"]

FONT = ("'SFMono-Regular',ui-monospace,Menlo,Consolas,"
        "'Liberation Mono','DejaVu Sans Mono',monospace")

TB = 38
W_TOP = 880
W_HALF = 436
H_HALF = 450
PROMPT_FS = 13
PROMPT_CW = PROMPT_FS * 0.6

# CSS for continuous pulsing and rising
CSS = f"""
text{{font-family:{FONT}}}
@keyframes blink{{0%,49%{{opacity:1}}50%,100%{{opacity:0}}}}
@keyframes rise-loop{{0%, 10%{{transform:scaleY(0)}}20%, 90%{{transform:scaleY(1)}}100%{{transform:scaleY(0)}}}}
.cur{{animation:blink 1s steps(1) infinite;}}
.bar{{transform-box:fill-box;transform-origin:50% 100%;animation:rise-loop 10s ease-in-out infinite;}}
@media (prefers-reduced-motion:reduce){{.bar,.cur{{animation:none}}}}
"""

Q_USER = "query($l:String!){user(login:$l){createdAt avatarUrl(size:460)}}"
Q_YEAR = """query($l:String!,$f:DateTime!,$t:DateTime!){
  user(login:$l){contributionsCollection(from:$f,to:$t){
    contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}"""

def gql(query, variables):
    req = urllib.request.Request("https://api.github.com/graphql",
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={"Authorization": f"bearer {TOKEN}", "Content-Type": "application/json", "User-Agent": "terminal-cards"})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.load(r)
    if data.get("errors"): raise RuntimeError(data["errors"])
    return data["data"]

def fetch_days():
    if not TOKEN: raise SystemExit("Set GH_TOKEN")
    user = gql(Q_USER, {"l": USER})["user"]
    created = dt.datetime.fromisoformat(user["createdAt"].replace("Z", "+00:00"))
    now = dt.datetime.now(dt.timezone.utc)
    days = {}
    for year in range(created.year, now.year + 1):
        start = dt.datetime(year, 1, 1, tzinfo=dt.timezone.utc)
        end = min(now, dt.datetime(year, 12, 31, 23, 59, 59, tzinfo=dt.timezone.utc))
        cal = gql(Q_YEAR, {"l": USER, "f": start.strftime("%Y-%m-%dT%H:%M:%SZ"), "t": end.strftime("%Y-%m-%dT%H:%M:%SZ")})["user"]["contributionsCollection"]["contributionCalendar"]
        for week in cal["weeks"]:
            for d in week["contributionDays"]:
                days[dt.date.fromisoformat(d["date"])] = max(days.get(dt.date.fromisoformat(d["date"]), 0), d["contributionCount"])
    req = urllib.request.Request(user["avatarUrl"], headers={"User-Agent": "terminal-cards"})
    with urllib.request.urlopen(req, timeout=60) as r:
        avatar = r.read()
    return days, avatar

def fmt(d): return f"{d.strftime('%b')} {d.day}, {d.year}"

def compute_stats(days, today):
    active = sorted(d for d, c in days.items() if c > 0)
    total = sum(days.values())
    longest, run, run_start, prev = (0, None, None), 0, None, None
    for d in active:
        if prev is not None and (d - prev).days == 1: run += 1
        else: run, run_start = 1, d
        if run > longest[0]: longest = (run, run_start, d)
        prev = d
    end = today if days.get(today, 0) > 0 else today - dt.timedelta(days=1)
    cur, d = 0, end
    while days.get(d, 0) > 0:
        cur += 1; d -= dt.timedelta(days=1)
    best_day = max(days.items(), key=lambda kv: kv[1]) if days else (today, 0)
    first = active[0] if active else today
    span = (today - first).days + 1
    return [
        ("Current Streak", f"{cur}", " days", f"{fmt(end - dt.timedelta(days=cur - 1))} - {fmt(end)}" if cur else "no active streak"),
        ("Longest Streak", f"{longest[0]}", " days", f"{fmt(longest[1])} - {fmt(longest[2])}" if longest[1] else "-"),
        ("Total Contributions", f"{total:,}", "", f"{fmt(first)} - Present"),
        ("Active Days", f"{len(active):,}", "", f"of {span:,} days"),
        ("Best Day", f"{best_day[1]:,}", "", fmt(best_day[0])),
        ("Avg / Active Day", f"{total / len(active):.1f}" if active else "0", "", "contributions"),
    ]

def monthly_totals(days, today, n=12):
    keys = []
    for i in range(n - 1, -1, -1):
        y, m = today.year, today.month - i
        while m <= 0: m += 12; y -= 1
        keys.append((y, m))
    sums = dict.fromkeys(keys, 0)
    for d, c in days.items():
        if (d.year, d.month) in sums: sums[(d.year, d.month)] += c
    return [(calendar.month_abbr[m], sums[(y, m)]) for y, m in keys]

def window(w, h, command, body, label, extra_defs=""):
    host = f"{USER}@github"
    px = 84
    prompt_len = len(f"{host} ~ $ {command}")
    cursor_x = px + prompt_len * PROMPT_CW + 4
    text_width = prompt_len * PROMPT_CW + 20 

    # INFINITE TYPING LOOP: Type in, wait, delete, wait.
    # Duration = 12s. keyTimes: 0 (start), 0.1 (typed), 0.8 (hold), 0.9 (deleted), 1 (end)
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="{escape(label)}">
<defs>
<filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="1.8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<clipPath id="clip"><rect width="{w}" height="{h}" rx="10"/></clipPath>
<linearGradient id="barfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{GREEN}"/><stop offset="1" stop-color="#0e5a22"/></linearGradient>
<clipPath id="type-clip">
    <rect x="{px}" y="0" width="0" height="40">
        <animate attributeName="width" values="0;{text_width};{text_width};0;0" keyTimes="0;0.1;0.8;0.9;1" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.2 1; 0 0 0 0; 0.4 0 0.2 1; 0 0 0 0"/>
    </rect>
</clipPath>
{extra_defs}
</defs>
<style>{CSS}</style>
<g clip-path="url(#clip)">
<rect width="{w}" height="{h}" fill="{BG}"/>
<rect width="{w}" height="{TB}" fill="{BAR_BG}"/>
<line x1="0" y1="{TB}" x2="{w}" y2="{TB}" stroke="{BORDER}"/>
<circle cx="22" cy="19" r="6" fill="#ff5f56"/><circle cx="42" cy="19" r="6" fill="#ffbd2e"/><circle cx="62" cy="19" r="6" fill="#27c93f"/>
<text x="{px}" y="24" font-size="{PROMPT_FS}" xml:space="preserve" textLength="{prompt_len * PROMPT_CW:.1f}" lengthAdjust="spacing" clip-path="url(#type-clip)"><tspan fill="{GREEN}" font-weight="bold">{escape(host)}</tspan><tspan fill="{BLUE}"> ~ </tspan><tspan fill="{MUTED}">$ </tspan><tspan fill="{TEXT}">{escape(command)}</tspan></text>
<rect class="cur" x="{cursor_x:.1f}" y="11" width="8" height="16" fill="{GREEN}"/>
{body}
</g>
<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="10" fill="none" stroke="{BORDER}"/>
</svg>"""

def contributions_svg(days, today):
    n_weeks = 53
    last_sunday = today - dt.timedelta(days=(today.weekday() + 1) % 7)
    start = last_sunday - dt.timedelta(weeks=n_weeks - 1)
    weeks = []
    for w in range(n_weeks):
        col = []
        for i in range(7):
            d = start + dt.timedelta(days=w * 7 + i)
            col.append((d, days.get(d, 0) if d <= today else None))
        weeks.append(col)
    counts = [c for col in weeks for _, c in col if c is not None]
    peak = max(counts + [1])
    total = sum(counts)
    def level(c): return 0 if c <= 0 else 1 if c/peak <= .25 else 2 if c/peak <= .5 else 3 if c/peak <= .75 else 4
    gx, gy, pad_r = 52, 74, 20
    pitch = (W_TOP - gx - pad_r) / n_weeks
    cell = pitch - 3.2
    
    plain, hot = [], []
    for wi, col in enumerate(weeks):
        for di, (_, c) in enumerate(col):
            if c is None: continue
            lv = level(c)
            # Removed individual delays. The wipe clip-path will handle the reveal.
            rect = f'<rect x="{gx + wi * pitch:.1f}" y="{gy + di * pitch:.1f}" width="{cell:.1f}" height="{cell:.1f}" rx="2.5" fill="{LEVELS[lv]}"/>'
            (hot if lv == 4 else plain).append(rect)
            
    labels, first_start = [], None
    for wi, col in enumerate(weeks):
        for d, _ in col:
            if d.day == 1:
                if first_start is None: first_start = wi
                labels.append((wi, calendar.month_abbr[d.month]))
                break
    if first_start is not None and first_start >= 3:
        labels.insert(0, (0, calendar.month_abbr[weeks[0][0][0].month]))
    month_txt = "".join(f'<text x="{gx + wi * pitch:.1f}" y="{gy - 10}" font-size="11" fill="{MUTED}">{m}</text>' for wi, m in labels)
    day_txt = "".join(f'<text x="20" y="{gy + di * pitch + cell - 1:.1f}" font-size="10" fill="{MUTED}">{name}</text>' for di, name in ((1, "Mon"), (3, "Wed"), (5, "Fri")))
    ly = gy + 7 * pitch + 22
    legend_x = W_TOP - pad_r - (5 * 16 + 70)
    legend = f'<text x="{legend_x}" y="{ly}" font-size="11" fill="{MUTED}">Less</text>' + "".join(f'<rect x="{legend_x + 34 + i * 16}" y="{ly - 10}" width="12" height="12" rx="2.5" fill="{c}"/>' for i, c in enumerate(LEVELS)) + f'<text x="{legend_x + 34 + 5 * 16 + 4}" y="{ly}" font-size="11" fill="{MUTED}">More</text>'
    summary = f'<text x="20" y="{ly}" font-size="11" fill="{MUTED}" xml:space="preserve"># <tspan fill="{GREEN}">{total:,}</tspan> contributions in the last year</text>'
    h = int(ly + 20)
    
    # CONTINUOUS WIPE FOR CONTRIBUTIONS
    contrib_defs = """
    <clipPath id="contrib-wipe">
        <rect x="0" y="38" width="0" height="450">
            <animate attributeName="width" values="0;880;880;0;0" keyTimes="0;0.1;0.8;0.9;1" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.2 1; 0 0 0 0; 0.4 0 0.2 1; 0 0 0 0"/>
        </rect>
    </clipPath>
    """
    
    grid_content = f'<g clip-path="url(#contrib-wipe)">{month_txt}{day_txt}{"".join(plain)}<g filter="url(#glow)">{"".join(hot)}</g></g>'
    
    return window(W_TOP, h, "./contributions.sh", grid_content + summary + legend, f"{USER} contribution graph", contrib_defs)

def avatar_svg(avatar_bytes):
    cols, cw, lh, fs = 64, 6.0, 10.5, 10
    rows = round(cols * cw / lh)
    ramp = " .:-=+*#%@"
    
    # CONTINUOUS WIPE FOR AVATAR
    swipe_defs = """
    <clipPath id="avatar-wipe">
        <rect x="0" y="38" width="0" height="412">
            <animate attributeName="width" values="0;436;436;0;0" keyTimes="0;0.1;0.8;0.9;1" dur="12s" repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.2 1; 0 0 0 0; 0.4 0 0.2 1; 0 0 0 0"/>
        </rect>
    </clipPath>
    """

    if os.path.exists("avatar.txt"):
        with open("avatar.txt", "r", encoding="utf-8") as f:
            ascii_lines = f.read().splitlines()
        lines = []
        x0 = (W_HALF - cols * cw) / 2
        y0 = TB + (H_HALF - TB - len(ascii_lines) * lh) / 2
        for r, line in enumerate(ascii_lines):
            line = line.ljust(cols)[:cols]
            lines.append(f'<text x="{x0:.1f}" y="{y0 + (r + 1) * lh - 2:.1f}" font-size="{fs}" xml:space="preserve" style="white-space:pre" fill="{ASCII_SHADES[-1]}">{escape(line)}</text>')
    else:
        img = Image.open(io.BytesIO(avatar_bytes)).convert("L")
        side = min(img.size)
        img = img.crop(((img.width - side) // 2, (img.height - side) // 2, (img.width + side) // 2, (img.height + side) // 2)).resize((cols, rows), Image.Resampling.LANCZOS)
        img = ImageOps.autocontrast(img, cutoff=2)
        if sum(img.getpixel(p) for p in ((0, 0), (cols - 1, 0), (0, rows - 1), (cols - 1, rows - 1))) / 4 > 150:
            img = ImageOps.invert(img)
        x0 = (W_HALF - cols * cw) / 2
        y0 = TB + (H_HALF - TB - rows * lh) / 2
        lines = []
        for r in range(rows):
            runs, shade = [], 0
            for c in range(cols):
                b = img.getpixel((c, r))
                idx = min(len(ramp) - 1, b * len(ramp) // 256)
                if idx: shade = min(len(ASCII_SHADES) - 1, idx * len(ASCII_SHADES) // len(ramp))
                if runs and runs[-1][0] == shade: runs[-1][1] += ramp[idx]
                else: runs.append([shade, ramp[idx]])
            spans = "".join(f'<tspan fill="{ASCII_SHADES[s]}">{escape(t)}</tspan>' for s, t in runs)
            lines.append(f'<text x="{x0:.1f}" y="{y0 + (r + 1) * lh - 2:.1f}" font-size="{fs}" xml:space="preserve" style="white-space:pre" textLength="{cols * cw}" lengthAdjust="spacing">{spans}</text>')
    
    body = f'<g clip-path="url(#avatar-wipe)">{"".join(lines)}</g>'
    return window(W_HALF, H_HALF, "cat avatar.txt", body, f"{USER} ASCII avatar", swipe_defs)

def stats_svg(days, today):
    pad, gap = 18, 10
    tw = (W_HALF - 2 * pad - gap) / 2
    th = 68
    y_start = TB + 16
    parts = []
    
    # Stats fade in sequentially
    for i, (label, value, unit, sub) in enumerate(compute_stats(days, today)):
        x = pad + (i % 2) * (tw + gap)
        y = y_start + (i // 2) * (th + gap)
        parts.append(
            f'<g>'
            f'<animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;0.1;0.8;0.9;1" dur="12s" repeatCount="indefinite" begin="{i*0.1}s"/>'
            f'<rect x="{x}" y="{y}" width="{tw}" height="{th}" rx="6" fill="{TILE_BG}" stroke="{BORDER}"/>'
            f'<rect x="{x}" y="{y + 12}" width="2" height="{th - 24}" fill="{GREEN}"/>'
            f'<text x="{x + 14}" y="{y + 19}" font-size="11" fill="{TEXT}">{escape(label)}</text>'
            f'<text x="{x + 14}" y="{y + 46}" font-size="24" font-weight="bold" fill="{GREEN}" filter="url(#glow)" xml:space="preserve">{escape(value)}<tspan font-size="11" font-weight="normal" fill="{TEXT}">{escape(unit)}</tspan></text>'
            f'<text x="{x + 14}" y="{y + 61}" font-size="9.5" fill="{TEXT}">{escape(sub)}</text>'
            f'</g>'
        )
        
    months = monthly_totals(days, today)
    top = max(v for _, v in months) or 1
    base_y, max_h = H_HALF - 38, 78
    slot = (W_HALF - 2 * pad) / len(months)
    bw = 20
    
    chart = [f'<text x="{pad}" y="{base_y - max_h - 26}" font-size="11" fill="{TEXT}"># monthly contributions</text>', f'<line x1="{pad}" y1="{base_y + .5}" x2="{W_HALF - pad}" y2="{base_y + .5}" stroke="{BORDER}"/>']
    
    # The bars use the CSS rise-loop to grow and shrink continuously
    for i, (name, v) in enumerate(months):
        bh = max(2.0, v / top * max_h) if v else 2.0
        cx = pad + i * slot + slot / 2
        peak = v == top and v > 0
        
        # Use the css class 'bar' for the infinite growth animation
        chart.append(
            f'<rect class="bar" x="{cx - bw / 2:.1f}" y="{base_y - bh:.1f}" width="{bw}" height="{bh:.1f}" rx="2.5" fill="{"url(#barfill)" if v else LEVELS[1]}" {" filter=" + chr(34) + "url(#glow)" + chr(34) if peak else ""}/>'
            f'<text x="{cx:.1f}" y="{base_y - bh - 5:.1f}" font-size="9" text-anchor="middle" fill="{GREEN if peak else TEXT}">{v}</text>'
            f'<text x="{cx:.1f}" y="{base_y + 16}" font-size="9.5" text-anchor="middle" fill="{TEXT}">{name}</text>'
        )
    return window(W_HALF, H_HALF, "./stats.sh", "".join(parts) + "".join(chart), f"{USER} GitHub stats")

def main():
    days, avatar = fetch_days()
    today = dt.datetime.now(dt.timezone.utc).date()
    os.makedirs(OUT, exist_ok=True)
    cards = {"contributions.svg": contributions_svg(days, today), "avatar.svg": avatar_svg(avatar), "stats.svg": stats_svg(days, today)}
    for name, svg in cards.items():
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as f: f.write(svg)
        print(f"wrote {OUT}/{name}")

if __name__ == "__main__":
    main()
