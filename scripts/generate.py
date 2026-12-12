#!/usr/bin/env python3
"""
Builds three terminal-style SVG cards for a GitHub profile README.

  assets/contributions.svg   heatmap of the last 12 months
  assets/avatar.svg          ASCII portrait of the GitHub avatar
  assets/stats.svg           2x3 stat grid + monthly contributions bar chart

Environment:
  GH_USER   GitHub username          (default: shuvo-sir)
  GH_TOKEN  token for GraphQL API    (required; Actions passes it in)
  OUT_DIR   output folder            (default: assets)
"""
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

# --------------------------------------------------------------------------
# Theme
# --------------------------------------------------------------------------
BG = "#0a0f0b"
BAR_BG = "#111a13"
TILE_BG = "#0d150f"
BORDER = "#1d3a24"
GREEN = "#39ff14"
MUTED = "#5f8f6a"
TEXT = "#c9d1d9"
BLUE = "#58a6ff"
LEVELS = ["#142019", "#0e5a22", "#12923a", "#1fd648", "#39ff14"]
ASCII_SHADES = ["#0e5a22", "#12923a", "#1fd648", "#39ff14", "#b8ffa6"]
FONT = ("'SFMono-Regular',ui-monospace,Menlo,Consolas,"
        "'Liberation Mono','DejaVu Sans Mono',monospace")

TB = 38                 # title bar height
W_TOP = 880             # full-width card
W_HALF = 436            # side-by-side cards
H_HALF = 450            # both bottom cards share one height so they line up
PROMPT_FS = 13
PROMPT_CW = PROMPT_FS * 0.6

CSS = f"""
text{{font-family:{FONT}}}
@keyframes fade{{from{{opacity:0}}to{{opacity:1}}}}
@keyframes blink{{0%,49%{{opacity:1}}50%,100%{{opacity:0}}}}
@keyframes rise{{from{{transform:scaleY(0)}}to{{transform:scaleY(1)}}}}
.c{{animation:fade .6s ease-out both}}
.cur{{animation:blink 1.1s steps(1) infinite}}
.bar{{transform-box:fill-box;transform-origin:50% 100%;animation:rise .7s ease-out both}}
@media (prefers-reduced-motion:reduce){{.c,.bar{{animation:none}}}}
"""

# --------------------------------------------------------------------------
# GitHub data
# --------------------------------------------------------------------------
Q_USER = "query($l:String!){user(login:$l){createdAt avatarUrl(size:460)}}"
Q_YEAR = """query($l:String!,$f:DateTime!,$t:DateTime!){
  user(login:$l){contributionsCollection(from:$f,to:$t){
    contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}"""


def gql(query, variables):
    req = urllib.request.Request(
        "https://api.github.com/graphql",
        data=json.dumps({"query": query, "variables": variables}).encode(),
        headers={
            "Authorization": f"bearer {TOKEN}",
            "Content-Type": "application/json",
            "User-Agent": "terminal-profile-cards",
        },
    )
    with urllib.request.urlopen(req, timeout=60) as r:
        data = json.load(r)
    if data.get("errors"):
        raise RuntimeError(data["errors"])
    return data["data"]


def fetch_days():
    """Returns ({date: count} for the account's whole life, avatar bytes)."""
    if not TOKEN:
        raise SystemExit("Set GH_TOKEN (a token with read:user is enough).")
    user = gql(Q_USER, {"l": USER})["user"]
    created = dt.datetime.fromisoformat(user["createdAt"].replace("Z", "+00:00"))
    now = dt.datetime.now(dt.timezone.utc)
    days = {}
    for year in range(created.year, now.year + 1):  # API allows 1 year per query
        start = dt.datetime(year, 1, 1, tzinfo=dt.timezone.utc)
        end = min(now, dt.datetime(year, 12, 31, 23, 59, 59, tzinfo=dt.timezone.utc))
        cal = gql(Q_YEAR, {
            "l": USER,
            "f": start.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "t": end.strftime("%Y-%m-%dT%H:%M:%SZ"),
        })["user"]["contributionsCollection"]["contributionCalendar"]
        for week in cal["weeks"]:
            for d in week["contributionDays"]:
                day = dt.date.fromisoformat(d["date"])
                days[day] = max(days.get(day, 0), d["contributionCount"])
    req = urllib.request.Request(user["avatarUrl"], headers={"User-Agent": "terminal-profile-cards"})
    with urllib.request.urlopen(req, timeout=60) as r:
        avatar = r.read()
    return days, avatar


# --------------------------------------------------------------------------
# Stats
# --------------------------------------------------------------------------
def fmt(d):
    return f"{d.strftime('%b')} {d.day}, {d.year}"


def compute_stats(days, today):
    active = sorted(d for d, c in days.items() if c > 0)
    total = sum(days.values())

    longest, run, run_start, prev = (0, None, None), 0, None, None
    for d in active:
        if prev is not None and (d - prev).days == 1:
            run += 1
        else:
            run, run_start = 1, d
        if run > longest[0]:
            longest = (run, run_start, d)
        prev = d

    # a streak is still "current" if you simply haven't contributed yet today
    end = today if days.get(today, 0) > 0 else today - dt.timedelta(days=1)
    cur, d = 0, end
    while days.get(d, 0) > 0:
        cur += 1
        d -= dt.timedelta(days=1)

    best_day = max(days.items(), key=lambda kv: kv[1]) if days else (today, 0)
    first = active[0] if active else today
    span = (today - first).days + 1

    tiles = [
        ("Current Streak", f"{cur}", " days",
         f"{fmt(end - dt.timedelta(days=cur - 1))} - {fmt(end)}" if cur else "no active streak"),
        ("Longest Streak", f"{longest[0]}", " days",
         f"{fmt(longest[1])} - {fmt(longest[2])}" if longest[1] else "-"),
        ("Total Contributions", f"{total:,}", "", f"{fmt(first)} - Present"),
        ("Active Days", f"{len(active):,}", "", f"of {span:,} days"),
        ("Best Day", f"{best_day[1]:,}", "", fmt(best_day[0])),
        ("Avg / Active Day", f"{total / len(active):.1f}" if active else "0", "", "contributions"),
    ]
    return tiles


def monthly_totals(days, today, n=12):
    keys = []
    for i in range(n - 1, -1, -1):
        y, m = today.year, today.month - i
        while m <= 0:
            m += 12
            y -= 1
        keys.append((y, m))
    sums = dict.fromkeys(keys, 0)
    for d, c in days.items():
        if (d.year, d.month) in sums:
            sums[(d.year, d.month)] += c
    return [(calendar.month_abbr[m], sums[(y, m)]) for y, m in keys]


# --------------------------------------------------------------------------
# SVG building blocks
# --------------------------------------------------------------------------
def window(w, h, command, body, label, defs=""):
    """Terminal window: rounded frame, three dots, and a `user@host ~ $ cmd` prompt."""
    host = f"{USER}@github"
    px = 84
    prompt_len = len(f"{host} ~ $ {command}")
    cursor_x = px + prompt_len * PROMPT_CW + 4
    return f"""<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}" role="img" aria-label="{escape(label)}">
<defs>
<filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="1.8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<clipPath id="clip"><rect width="{w}" height="{h}" rx="10"/></clipPath>
<linearGradient id="barfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="{GREEN}"/><stop offset="1" stop-color="#0e5a22"/></linearGradient>
{defs}
</defs>
<style>{CSS}</style>
<g clip-path="url(#clip)">
<rect width="{w}" height="{h}" fill="{BG}"/>
<rect width="{w}" height="{TB}" fill="{BAR_BG}"/>
<line x1="0" y1="{TB}" x2="{w}" y2="{TB}" stroke="{BORDER}"/>
<circle cx="22" cy="19" r="6" fill="#ff5f56"/><circle cx="42" cy="19" r="6" fill="#ffbd2e"/><circle cx="62" cy="19" r="6" fill="#27c93f"/>
<text x="{px}" y="24" font-size="{PROMPT_FS}" xml:space="preserve" textLength="{prompt_len * PROMPT_CW:.1f}" lengthAdjust="spacing"><tspan fill="{GREEN}" font-weight="bold">{escape(host)}</tspan><tspan fill="{BLUE}"> ~ </tspan><tspan fill="{MUTED}">$ </tspan><tspan fill="{TEXT}">{escape(command)}</tspan></text>
<rect class="cur" x="{cursor_x:.1f}" y="11" width="8" height="16" fill="{GREEN}"/>
{body}
</g>
<rect x=".5" y=".5" width="{w - 1}" height="{h - 1}" rx="10" fill="none" stroke="{BORDER}"/>
</svg>
"""


# --------------------------------------------------------------------------
# Card 1 - contribution heatmap
# --------------------------------------------------------------------------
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

    def level(c):
        if c <= 0:
            return 0
        q = c / peak
        return 1 if q <= .25 else 2 if q <= .5 else 3 if q <= .75 else 4

    gx, gy, pad_r = 52, 74, 20
    pitch = (W_TOP - gx - pad_r) / n_weeks
    cell = pitch - 3.2

    plain, hot = [], []
    for wi, col in enumerate(weeks):
        for di, (_, c) in enumerate(col):
            if c is None:
                continue
            lv = level(c)
            rect = (f'<rect class="c" x="{gx + wi * pitch:.1f}" y="{gy + di * pitch:.1f}" '
                    f'width="{cell:.1f}" height="{cell:.1f}" rx="2.5" fill="{LEVELS[lv]}" '
                    f'style="animation-delay:{wi * 14}ms"/>')
            (hot if lv == 4 else plain).append(rect)

    # month labels: put one over the first column of each month
    labels, first_start = [], None
    for wi, col in enumerate(weeks):
        for d, _ in col:
            if d.day == 1:
                if first_start is None:
                    first_start = wi
                labels.append((wi, calendar.month_abbr[d.month]))
                break
    if first_start is not None and first_start >= 3:
        labels.insert(0, (0, calendar.month_abbr[weeks[0][0][0].month]))
    month_txt = "".join(
        f'<text x="{gx + wi * pitch:.1f}" y="{gy - 10}" font-size="11" fill="{MUTED}">{m}</text>'
        for wi, m in labels
    )
    day_txt = "".join(
        f'<text x="20" y="{gy + di * pitch + cell - 1:.1f}" font-size="10" fill="{MUTED}">{name}</text>'
        for di, name in ((1, "Mon"), (3, "Wed"), (5, "Fri"))
    )

    ly = gy + 7 * pitch + 22
    legend_x = W_TOP - pad_r - (5 * 16 + 70)
    legend = (
        f'<text x="{legend_x}" y="{ly}" font-size="11" fill="{MUTED}">Less</text>'
        + "".join(f'<rect x="{legend_x + 34 + i * 16}" y="{ly - 10}" width="12" height="12" rx="2.5" fill="{c}"/>'
                  for i, c in enumerate(LEVELS))
        + f'<text x="{legend_x + 34 + 5 * 16 + 4}" y="{ly}" font-size="11" fill="{MUTED}">More</text>'
    )
    summary = (f'<text x="20" y="{ly}" font-size="11" fill="{MUTED}" xml:space="preserve">'
               f'# <tspan fill="{GREEN}">{total:,}</tspan> contributions in the last year</text>')

    h = int(ly + 20)
    body = (month_txt + day_txt + "".join(plain)
            + f'<g filter="url(#glow)">{"".join(hot)}</g>' + summary + legend)
    return window(W_TOP, h, "./contributions.sh", body, f"{USER} contribution graph")


# --------------------------------------------------------------------------
# Card 2 - ASCII avatar
# --------------------------------------------------------------------------
def avatar_svg(avatar_bytes):
    cols, cw, lh, fs = 64, 6.0, 10.5, 10
    rows = round(cols * cw / lh)
    ramp = " .:-=+*#%@"

    img = Image.open(io.BytesIO(avatar_bytes)).convert("L")
    side = min(img.size)
    left, top = (img.width - side) // 2, (img.height - side) // 2
    img = img.crop((left, top, left + side, top + side))
    img = img.resize((cols, rows), Image.Resampling.LANCZOS)
    img = ImageOps.autocontrast(img, cutoff=2)

    # light avatar backgrounds would print as a solid block of characters
    corners = [img.getpixel(p) for p in ((0, 0), (cols - 1, 0), (0, rows - 1), (cols - 1, rows - 1))]
    mode = os.environ.get("ASCII_INVERT", "auto").lower()
    if mode in ("1", "true") or (mode == "auto" and sum(corners) / 4 > 150):
        img = ImageOps.invert(img)

    x0 = (W_HALF - cols * cw) / 2
    y0 = TB + (H_HALF - TB - rows * lh) / 2
    lines = []
    for r in range(rows):
        runs, shade = [], 0
        for c in range(cols):
            b = img.getpixel((c, r))
            idx = min(len(ramp) - 1, b * len(ramp) // 256)
            if idx:
                shade = min(len(ASCII_SHADES) - 1, idx * len(ASCII_SHADES) // len(ramp))
            if runs and runs[-1][0] == shade:
                runs[-1][1] += ramp[idx]
            else:
                runs.append([shade, ramp[idx]])
        spans = "".join(f'<tspan fill="{ASCII_SHADES[s]}">{escape(t)}</tspan>' for s, t in runs)
        lines.append(
            f'<text x="{x0:.1f}" y="{y0 + (r + 1) * lh - 2:.1f}" font-size="{fs}" '
            f'xml:space="preserve" style="white-space:pre" textLength="{cols * cw}" '
            f'lengthAdjust="spacing">{spans}</text>'
        )
    return window(W_HALF, H_HALF, "cat avatar.txt", "\n".join(lines), f"{USER} ASCII avatar")


# --------------------------------------------------------------------------
# Card 3 - stats grid + monthly bars
# --------------------------------------------------------------------------
def stats_svg(days, today):
    pad, gap = 18, 10
    tw = (W_HALF - 2 * pad - gap) / 2
    th = 68
    y_start = TB + 16

    parts = []
    for i, (label, value, unit, sub) in enumerate(compute_stats(days, today)):
        x = pad + (i % 2) * (tw + gap)
        y = y_start + (i // 2) * (th + gap)
        parts.append(
            f'<rect x="{x}" y="{y}" width="{tw}" height="{th}" rx="6" fill="{TILE_BG}" stroke="{BORDER}"/>'
            f'<rect x="{x}" y="{y + 12}" width="2" height="{th - 24}" fill="{GREEN}"/>'
            f'<text x="{x + 14}" y="{y + 19}" font-size="11" fill="{MUTED}">{escape(label)}</text>'
            f'<text x="{x + 14}" y="{y + 46}" font-size="24" font-weight="bold" fill="{GREEN}" filter="url(#glow)" xml:space="preserve">'
            f'{escape(value)}<tspan font-size="11" font-weight="normal" fill="{MUTED}">{escape(unit)}</tspan></text>'
            f'<text x="{x + 14}" y="{y + 61}" font-size="9.5" fill="{MUTED}">{escape(sub)}</text>'
        )

    months = monthly_totals(days, today)
    top = max(v for _, v in months) or 1
    base_y, max_h = H_HALF - 38, 78
    slot = (W_HALF - 2 * pad) / len(months)
    bw = 20
    chart = [f'<text x="{pad}" y="{base_y - max_h - 26}" font-size="11" fill="{MUTED}"># monthly contributions</text>',
             f'<line x1="{pad}" y1="{base_y + .5}" x2="{W_HALF - pad}" y2="{base_y + .5}" stroke="{BORDER}"/>']
    for i, (name, v) in enumerate(months):
        bh = max(2.0, v / top * max_h) if v else 2.0
        cx = pad + i * slot + slot / 2
        peak = v == top and v > 0
        chart.append(
            f'<rect class="bar" x="{cx - bw / 2:.1f}" y="{base_y - bh:.1f}" width="{bw}" height="{bh:.1f}" rx="2.5" '
            f'fill="{"url(#barfill)" if v else LEVELS[1]}" style="animation-delay:{i * 50}ms"'
            f'{" filter=" + chr(34) + "url(#glow)" + chr(34) if peak else ""}/>'
            f'<text x="{cx:.1f}" y="{base_y - bh - 5:.1f}" font-size="9" text-anchor="middle" '
            f'fill="{GREEN if peak else MUTED}">{v}</text>'
            f'<text x="{cx:.1f}" y="{base_y + 16}" font-size="9.5" text-anchor="middle" fill="{MUTED}">{name}</text>'
        )
    return window(W_HALF, H_HALF, "./stats.sh", "".join(parts) + "".join(chart), f"{USER} GitHub stats")


# --------------------------------------------------------------------------
def main():
    days, avatar = fetch_days()
    today = dt.datetime.now(dt.timezone.utc).date()
    os.makedirs(OUT, exist_ok=True)
    cards = {
        "contributions.svg": contributions_svg(days, today),
        "avatar.svg": avatar_svg(avatar),
        "stats.svg": stats_svg(days, today),
    }
    for name, svg in cards.items():
        with open(os.path.join(OUT, name), "w", encoding="utf-8") as f:
            f.write(svg)
        print(f"wrote {OUT}/{name} ({len(svg) / 1024:.0f} KB)")


if __name__ == "__main__":
    main()
