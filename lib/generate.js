import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import sharp from "sharp";

const DEFAULT_USER = process.env.GH_USER || "shuvo-sir";
const DEFAULT_OUT = "assets";

// --- THEME ---
const BG = "#0a0f0b";
const BAR_BG = "#111a13";
const TILE_BG = "#0d150f";
const BORDER = "#1d3a24";
const GREEN = "#39ff14";
const MUTED = "#5f8f6a";
const TEXT = "#ffffff";
const BLUE = "#58a6ff";
const LEVELS = ["#142019", "#0e5a22", "#12923a", "#1fd648", "#39ff14"];
const ASCII_SHADES = ["#444444", "#666666", "#888888", "#bbbbbb", "#ffffff"];

const FONT =
  "'SFMono-Regular',ui-monospace,Menlo,Consolas,'Liberation Mono','DejaVu Sans Mono',monospace";

const TB = 38;
const W_TOP = 880;
const W_HALF = 436;
const H_HALF = 450;
const PROMPT_FS = 13;
const PROMPT_CW = PROMPT_FS * 0.6;

const MONTH_ABBR = [
  "",
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

// CSS for continuous pulsing and rising (Synced to 6s loop)
const CSS = `
text{font-family:${FONT}}
@keyframes blink{0%,49%{opacity:1}50%,100%{opacity:0}}
/* 6s loop: 0-17% in, 17-67% hold, 67-83% out, 83-100% pause */
@keyframes rise-loop{0%, 17%{transform:scaleY(0)} 17.1%, 67%{transform:scaleY(1)} 67.1%, 100%{transform:scaleY(0)}}
.cur{animation:blink 1s steps(1) infinite;}
.bar{transform-box:fill-box;transform-origin:50% 100%;animation:rise-loop 6s ease-in-out infinite;}
@media (prefers-reduced-motion:reduce){.bar,.cur{animation:none}}
`;

const Q_USER =
  "query($l:String!){user(login:$l){createdAt avatarUrl(size:460)}}";
const Q_YEAR = `query($l:String!,$f:DateTime!,$t:DateTime!){
  user(login:$l){contributionsCollection(from:$f,to:$t){
    contributionCalendar{weeks{contributionDays{date contributionCount}}}}}}`;

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;");
}

function toIsoDate(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoDate(str) {
  const [y, m, d] = str.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function addDays(date, n) {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + n);
  return next;
}

function diffDays(a, b) {
  return Math.round((a.getTime() - b.getTime()) / 86400000);
}

function fmtDate(d) {
  return `${MONTH_ABBR[d.getUTCMonth() + 1]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
}

async function gql(query, variables, token) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "terminal-cards",
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) {
    throw new Error(`GitHub GraphQL error: HTTP ${res.status}`);
  }
  const data = await res.json();
  if (data.errors) {
    throw new Error(JSON.stringify(data.errors));
  }
  return data.data;
}

export async function fetchDays(user, token) {
  if (!token) {
    throw new Error("Set GH_TOKEN or GITHUB_TOKEN");
  }
  const userData = (await gql(Q_USER, { l: user }, token)).user;
  if (!userData) {
    throw new Error(`GitHub user not found: ${user}`);
  }
  const created = new Date(userData.createdAt);
  const now = new Date();
  const days = new Map();

  for (let year = created.getUTCFullYear(); year <= now.getUTCFullYear(); year++) {
    const start = new Date(Date.UTC(year, 0, 1, 0, 0, 0));
    const endOfYear = new Date(Date.UTC(year, 11, 31, 23, 59, 59));
    const end = now.getTime() < endOfYear.getTime() ? now : endOfYear;
    const cal = (
      await gql(
        Q_YEAR,
        {
          l: user,
          f: start.toISOString().replace(/\.\d{3}Z$/, "Z"),
          t: end.toISOString().replace(/\.\d{3}Z$/, "Z"),
        },
        token,
      )
    ).user.contributionsCollection.contributionCalendar;

    for (const week of cal.weeks) {
      for (const d of week.contributionDays) {
        const key = d.date;
        days.set(key, Math.max(days.get(key) ?? 0, d.contributionCount));
      }
    }
  }

  const avatarRes = await fetch(userData.avatarUrl, {
    headers: { "User-Agent": "terminal-cards" },
    signal: AbortSignal.timeout(60000),
  });
  if (!avatarRes.ok) {
    throw new Error(`Failed to fetch avatar: HTTP ${avatarRes.status}`);
  }
  const avatarBytes = Buffer.from(await avatarRes.arrayBuffer());
  return { days, avatarBytes };
}

export function computeStatsData(days, today) {
  const active = [...days.entries()]
    .filter(([, c]) => c > 0)
    .map(([k]) => parseIsoDate(k))
    .sort((a, b) => a.getTime() - b.getTime());

  let total = 0;
  let bestKey = toIsoDate(today);
  let bestCount = -1;
  for (const [k, c] of days.entries()) {
    total += c;
    if (c > bestCount) {
      bestCount = c;
      bestKey = k;
    }
  }
  if (bestCount < 0) bestCount = 0;

  let longestLen = 0;
  let longestStart = null;
  let longestEnd = null;
  let run = 0;
  let runStart = null;
  let prev = null;

  for (const d of active) {
    if (prev !== null && diffDays(d, prev) === 1) {
      run += 1;
    } else {
      run = 1;
      runStart = d;
    }
    if (run > longestLen) {
      longestLen = run;
      longestStart = runStart;
      longestEnd = d;
    }
    prev = d;
  }

  const todayKey = toIsoDate(today);
  const end = (days.get(todayKey) ?? 0) > 0 ? today : addDays(today, -1);
  let cur = 0;
  let cursor = end;
  while ((days.get(toIsoDate(cursor)) ?? 0) > 0) {
    cur += 1;
    cursor = addDays(cursor, -1);
  }

  const first = active.length > 0 ? active[0] : today;
  const span = Math.max(1, diffDays(today, first) + 1);
  const curStart = cur ? addDays(end, -(cur - 1)) : null;

  return {
    cur,
    curSub: cur
      ? cur === 1
        ? fmtDate(end)
        : `${fmtDate(curStart)} - ${fmtDate(end)}`
      : "No active streak",
    longestLen,
    longestSub: longestStart
      ? `${MONTH_ABBR[longestStart.getUTCMonth() + 1]} ${longestStart.getUTCDate()} - ${fmtDate(longestEnd)}`
      : "-",
    total,
    firstSub: `${fmtDate(first)} - Present`,
    activeDays: active.length,
    span,
    activePct: Math.min(100, (active.length / span) * 100),
    bestCount,
    bestSub: fmtDate(parseIsoDate(bestKey)),
    avgPerActive: active.length ? total / active.length : 0,
  };
}

export function computeStats(days, today) {
  const s = computeStatsData(days, today);
  return [
    ["Current Streak", `${s.cur}`, s.cur === 1 ? " day" : " days", s.curSub],
    ["Longest Streak", `${s.longestLen}`, s.longestLen === 1 ? " day" : " days", s.longestSub],
    ["Total Contributions", s.total.toLocaleString("en-US"), "", s.firstSub],
    ["Active Days", s.activeDays.toLocaleString("en-US"), "", `of ${s.span.toLocaleString("en-US")} days`],
    ["Best Day", s.bestCount.toLocaleString("en-US"), "", s.bestSub],
    ["Avg / Active Day", s.activeDays ? s.avgPerActive.toFixed(1) : "0", "", "contributions"],
  ];
}

export function monthlyTotals(days, today, n = 12) {
  const keys = [];
  const sums = new Map();
  for (let i = n - 1; i >= 0; i--) {
    let y = today.getUTCFullYear();
    let m = today.getUTCMonth() + 1 - i;
    while (m <= 0) {
      m += 12;
      y -= 1;
    }
    const key = `${y}-${m}`;
    keys.push([key, m]);
    sums.set(key, 0);
  }
  for (const [iso, c] of days.entries()) {
    const [y, m] = iso.split("-").map(Number);
    const key = `${y}-${m}`;
    if (sums.has(key)) {
      sums.set(key, sums.get(key) + c);
    }
  }
  return keys.map(([key, m]) => [MONTH_ABBR[m], sums.get(key)]);
}

function windowSvg(user, w, h, command, body, label, extraDefs = "") {
  const host = `${user}@github`;
  const px = 84;
  const promptLen = `${host} ~ $ ${command}`.length;
  const cursorX = px + promptLen * PROMPT_CW + 4;
  const textWidth = promptLen * PROMPT_CW + 20;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${escapeXml(label)}">
<defs>
<filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="1.8" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<clipPath id="clip"><rect width="${w}" height="${h}" rx="10"/></clipPath>
<linearGradient id="barfill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${GREEN}"/><stop offset="1" stop-color="#0e5a22"/></linearGradient>
<clipPath id="type-clip">
    <rect x="${px}" y="0" width="0" height="40">
        <animate attributeName="width" values="0;${textWidth};${textWidth};0;0" keyTimes="0;0.17;0.67;0.83;1" dur="6s" repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.2 1; 0 0 0 0; 0.4 0 0.2 1; 0 0 0 0"/>
    </rect>
</clipPath>
${extraDefs}
</defs>
<style>${CSS}</style>
<g clip-path="url(#clip)">
<rect width="${w}" height="${h}" fill="${BG}"/>
<rect width="${w}" height="${TB}" fill="${BAR_BG}"/>
<line x1="0" y1="${TB}" x2="${w}" y2="${TB}" stroke="${BORDER}"/>
<circle cx="22" cy="19" r="6" fill="#ff5f56"/><circle cx="42" cy="19" r="6" fill="#ffbd2e"/><circle cx="62" cy="19" r="6" fill="#27c93f"/>
<text x="${px}" y="24" font-size="${PROMPT_FS}" xml:space="preserve" textLength="${(promptLen * PROMPT_CW).toFixed(1)}" lengthAdjust="spacing" clip-path="url(#type-clip)"><tspan fill="${GREEN}" font-weight="bold">${escapeXml(host)}</tspan><tspan fill="${BLUE}"> ~ </tspan><tspan fill="${MUTED}">$ </tspan><tspan fill="${TEXT}">${escapeXml(command)}</tspan></text>
<rect class="cur" x="${cursorX.toFixed(1)}" y="11" width="8" height="16" fill="${GREEN}"/>
${body}
</g>
<rect x=".5" y=".5" width="${w - 1}" height="${h - 1}" rx="10" fill="none" stroke="${BORDER}"/>
</svg>`;
}

export function renderContributionsCard(
  user,
  { total, activeCount, peakCount, cells, monthLabels, spanLabel = "Last 12 months" },
) {
  const cardX = 24;
  const cardY = TB + 16; // 54
  const cardW = W_TOP - cardX * 2; // 832
  const cardH = 188; // bottom = 242
  const cardRx = 12;
  const h = cardY + cardH + 18; // 260

  const extraDefs = `
    <clipPath id="contrib-card-clip">
      <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${cardRx}"/>
    </clipPath>
    <clipPath id="contrib-wipe">
      <rect x="${cardX}" y="${cardY + 42}" width="0" height="${cardH - 42}">
        <animate attributeName="width" values="0;${cardW};${cardW};${cardW}" keyTimes="0;0.18;0.85;1" dur="6s" repeatCount="indefinite" calcMode="spline" keySplines="0.4 0 0.2 1; 0 0 0 0; 0 0 0 0"/>
      </rect>
    </clipPath>
    <linearGradient id="contrib-card-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#101c13"/>
      <stop offset="55%" stop-color="#0b130d"/>
      <stop offset="100%" stop-color="#080d0a"/>
    </linearGradient>
    <linearGradient id="contrib-header-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#122417"/>
      <stop offset="100%" stop-color="#0d1710"/>
    </linearGradient>
    <linearGradient id="contrib-sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${GREEN}" stop-opacity="0"/>
      <stop offset="50%" stop-color="${GREEN}" stop-opacity="0.06"/>
      <stop offset="100%" stop-color="${GREEN}" stop-opacity="0"/>
    </linearGradient>
  `;

  const headerH = 42;
  const gridX = cardX + 42; // 66
  const gridY = cardY + headerH + 26; // 122
  const gridRight = cardX + cardW - 20; // 836
  const nCols = 53;
  const pitch = (gridRight - gridX) / nCols; // ~14.53
  const cell = pitch - 3.0; // ~11.53

  const plain = [];
  const hot = [];
  for (const { wi, di, lv } of cells) {
    const x = gridX + wi * pitch;
    const y = gridY + di * pitch;
    const fill = lv === 0 ? "#121d16" : LEVELS[lv];
    const stroke = lv === 0 ? ' stroke="#18271d" stroke-width="0.6"' : "";
    const rect = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" rx="2.5" fill="${fill}"${stroke}/>`;
    if (lv === 4) hot.push(rect);
    else plain.push(rect);
  }

  const monthTxt = monthLabels
    .map(
      ([wi, m]) =>
        `<text x="${(gridX + wi * pitch).toFixed(1)}" y="${gridY - 9}" font-size="9.5" fill="#8ea995">${escapeXml(m)}</text>`,
    )
    .join("");

  const dayTxt = [
    [1, "Mon"],
    [3, "Wed"],
    [5, "Fri"],
  ]
    .map(
      ([di, name]) =>
        `<text x="${cardX + 16}" y="${(gridY + di * pitch + cell - 2).toFixed(1)}" font-size="9" fill="${MUTED}">${name}</text>`,
    )
    .join("");

  const footerY = gridY + 7 * pitch + 14;
  const legendW = 5 * 14 + 62;
  const legendX = gridRight - legendW;
  const legend =
    `<text x="${legendX}" y="${footerY}" font-size="9" fill="${MUTED}">Less</text>` +
    LEVELS.map(
      (c, i) =>
        `<rect x="${legendX + 28 + i * 14}" y="${footerY - 8.5}" width="10" height="10" rx="2" fill="${i === 0 ? "#121d16" : c}"${i === 0 ? ' stroke="#18271d" stroke-width="0.6"' : ""}/>`,
    ).join("") +
    `<text x="${legendX + 28 + 5 * 14 + 4}" y="${footerY}" font-size="9" fill="${MUTED}">More</text>`;

  const rightSummary = [
    `${activeCount.toLocaleString("en-US")} active days`,
    peakCount > 0 ? `${peakCount} peak ${peakCount === 1 ? "day" : "days"}` : null,
  ]
    .filter(Boolean)
    .join("  ·  ");

  const body =
    `<g>` +
    `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${cardRx}" fill="url(#contrib-card-bg)" stroke="${BORDER}" stroke-width="1.2"/>` +
    `<g clip-path="url(#contrib-card-clip)">` +
    `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="${headerH}" fill="url(#contrib-header-grad)"/>` +
    `<text x="${cardX + 18}" y="${cardY + 26}" font-size="11.5" font-weight="bold" fill="${GREEN}" letter-spacing="1.4" filter="url(#glow)" xml:space="preserve">CONTRIBUTIONS  <tspan font-size="10.5" font-weight="normal" letter-spacing="0" fill="${TEXT}">${total.toLocaleString("en-US")}</tspan><tspan font-size="9.5" font-weight="normal" letter-spacing="0" fill="${MUTED}"> in the last year</tspan></text>` +
    `<text x="${cardX + cardW - 18}" y="${cardY + 26}" font-size="9.5" fill="#8ea995" text-anchor="end">${escapeXml(rightSummary)}</text>` +
    `<line x1="${cardX}" y1="${cardY + headerH}" x2="${cardX + cardW}" y2="${cardY + headerH}" stroke="${BORDER}"/>` +
    `<g clip-path="url(#contrib-wipe)">${monthTxt}${dayTxt}${plain.join("")}<g filter="url(#glow)">${hot.join("")}</g></g>` +
    `<text x="${gridX}" y="${footerY}" font-size="9" fill="#77957e">${escapeXml(spanLabel)}</text>` +
    legend +
    `<g transform="rotate(18 ${cardX + cardW / 2} ${cardY + cardH / 2})">` +
    `<rect x="${cardX - 220}" y="${cardY - 120}" width="140" height="${cardH + 240}" fill="url(#contrib-sheen)">` +
    `<animate attributeName="x" values="${cardX - 220};${cardX + cardW + 180};${cardX + cardW + 180}" keyTimes="0;0.35;1" dur="6s" repeatCount="indefinite"/>` +
    `</rect>` +
    `</g>` +
    `</g>` +
    `</g>`;

  return windowSvg(user, W_TOP, h, "./contributions.sh", body, `${user} contribution graph`, extraDefs);
}

export function contributionsSvg(user, days, today) {
  const nWeeks = 53;
  const lastSunday = addDays(today, -today.getUTCDay());
  const start = addDays(lastSunday, -7 * (nWeeks - 1));

  const weeks = [];
  const counts = [];
  for (let w = 0; w < nWeeks; w++) {
    const col = [];
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, w * 7 + i);
      const count = d.getTime() <= today.getTime() ? (days.get(toIsoDate(d)) ?? 0) : null;
      col.push([d, count]);
      if (count !== null) counts.push(count);
    }
    weeks.push(col);
  }

  const peak = Math.max(1, ...counts);
  const total = counts.reduce((sum, c) => sum + c, 0);
  const activeCount = counts.filter((c) => c > 0).length;
  const level = (c) =>
    c <= 0 ? 0 : c / peak <= 0.25 ? 1 : c / peak <= 0.5 ? 2 : c / peak <= 0.75 ? 3 : 4;

  const cells = [];
  let peakCount = 0;
  weeks.forEach((col, wi) => {
    col.forEach(([, c], di) => {
      if (c === null) return;
      const lv = level(c);
      if (lv === 4) peakCount += 1;
      cells.push({ wi, di, lv });
    });
  });

  const monthLabels = [];
  let firstStart = null;
  weeks.forEach((col, wi) => {
    for (const [d] of col) {
      if (d.getUTCDate() === 1) {
        if (firstStart === null) firstStart = wi;
        monthLabels.push([wi, MONTH_ABBR[d.getUTCMonth() + 1]]);
        break;
      }
    }
  });
  if (firstStart !== null && firstStart >= 3) {
    monthLabels.unshift([0, MONTH_ABBR[weeks[0][0][0].getUTCMonth() + 1]]);
  }

  const spanLabel = `${fmtDate(start)} - ${fmtDate(today)}`;
  return renderContributionsCard(user, {
    total,
    activeCount,
    peakCount,
    cells,
    monthLabels,
    spanLabel,
  });
}

function autocontrast(pixels, cutoff = 2) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < pixels.length; i++) hist[pixels[i]]++;
  const cutCount = Math.floor((pixels.length * cutoff) / 100);

  let lo = 0;
  let acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc > cutCount) {
      lo = i;
      break;
    }
  }

  let hi = 255;
  acc = 0;
  for (let i = 255; i >= 0; i--) {
    acc += hist[i];
    if (acc > cutCount) {
      hi = i;
      break;
    }
  }

  if (hi <= lo) return pixels;
  const out = Buffer.alloc(pixels.length);
  const scale = 255 / (hi - lo);
  for (let i = 0; i < pixels.length; i++) {
    const v = Math.round((pixels[i] - lo) * scale);
    out[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return out;
}

function buildBarcodeSvg(seed, x, y, width, height) {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const bars = [];
  let cx = x;
  let step = 0;
  while (cx < x + width - 2) {
    hash = Math.imul(hash ^ (step + 0x9e3779b9), 2654435761) >>> 0;
    const barW = (hash % 3) + 1;
    const gapW = ((hash >>> 4) % 2) + 1.5;
    if (cx + barW <= x + width) {
      const opacity = ((hash >>> 8) % 10) > 2 ? "0.9" : "0.45";
      bars.push(
        `<rect x="${cx.toFixed(1)}" y="${y}" width="${barW}" height="${height}" fill="${GREEN}" fill-opacity="${opacity}"/>`,
      );
    }
    cx += barW + gapW;
    step += 1;
  }
  return bars.join("");
}

function extractRole(bio) {
  if (!bio) return "Software Developer";
  if (/react\s+native/i.test(bio)) return "React Native Developer";
  if (/mobile/i.test(bio)) return "Mobile Developer";
  if (/full[\s-]?stack/i.test(bio)) return "Full-Stack Developer";
  return "Software Developer";
}

export async function avatarSvg(user, avatarBytes, profile = null) {
  const cardX = 26;
  const cardY = TB + 38; // 76 (leaves room for hanging ribbon & clasp)
  const cardW = W_HALF - cardX * 2; // 384
  const cardH = 354; // bottom = 430
  const cardRx = 12;
  const centerX = W_HALF / 2; // 218

  const photoSize = 98;
  const photoX = cardX + 22;
  const photoY = cardY + 62; // 138
  const photoCx = photoX + photoSize / 2;
  const photoCy = photoY + photoSize / 2;

  // Optimize real avatar into a sharp embedded base64 JPEG so it renders reliably on GitHub
  const photoBuf = await sharp(avatarBytes)
    .resize(240, 240, { fit: "cover", position: "attention" })
    .sharpen({ sigma: 0.7 })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  const photoDataUri = `data:image/jpeg;base64,${photoBuf.toString("base64")}`;

  const displayName = profile?.name || user;
  const org = profile?.company?.trim() || "GITHUB";
  const role = extractRole(profile?.bio || "");
  const location = profile?.location?.trim() || "—";
  const ghId = profile?.id ? String(profile.id) : user;
  const idLabel = profile?.id ? `GH-${profile.id}` : `@${user}`;
  const joined = profile?.created_at ? fmtMonthYear(profile.created_at).toUpperCase() : "—";
  const reposCount = profile?.public_repos != null ? `${profile.public_repos} PUBLIC` : "—";
  const portfolio = profile?.blog ? cleanHostUrl(profile.blog) : `github.com/${user}`;

  const extraDefs = `
    <clipPath id="id-card-clip">
      <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${cardRx}"/>
    </clipPath>
    <clipPath id="id-photo-clip">
      <circle cx="${photoCx}" cy="${photoCy}" r="${photoSize / 2}"/>
    </clipPath>
    <linearGradient id="id-card-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#101c13"/>
      <stop offset="55%" stop-color="#0b130d"/>
      <stop offset="100%" stop-color="#080d0a"/>
    </linearGradient>
    <linearGradient id="id-sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${GREEN}" stop-opacity="0"/>
      <stop offset="50%" stop-color="${GREEN}" stop-opacity="0.09"/>
      <stop offset="100%" stop-color="${GREEN}" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="id-header-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#122417"/>
      <stop offset="100%" stop-color="#0d1710"/>
    </linearGradient>
    <linearGradient id="ribbon-left" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#0e2615"/>
      <stop offset="50%" stop-color="#1c4a28"/>
      <stop offset="100%" stop-color="#12301a"/>
    </linearGradient>
    <linearGradient id="ribbon-right" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#12301a"/>
      <stop offset="50%" stop-color="#225730"/>
      <stop offset="100%" stop-color="#0f2816"/>
    </linearGradient>
    <linearGradient id="metal-clip" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#3a4a3f"/>
      <stop offset="40%" stop-color="#87a18e"/>
      <stop offset="70%" stop-color="#4e6354"/>
      <stop offset="100%" stop-color="#27332a"/>
    </linearGradient>
    <filter id="card-shadow" x="-10%" y="-8%" width="120%" height="122%">
      <feDropShadow dx="0" dy="6" stdDeviation="6" flood-color="#000000" flood-opacity="0.55"/>
    </filter>
  `;

  // Hanging lanyard ribbon + woven stitching + metallic swivel clasp
  const ribbonXml =
    // Left and right V-straps exiting cleanly from the titlebar seam (y=TB=38)
    `<polygon points="${centerX - 42},${TB} ${centerX - 20},${TB} ${centerX - 1},${cardY - 12} ${centerX - 16},${cardY - 12}" fill="url(#ribbon-left)" stroke="#09180d" stroke-width="0.6"/>` +
    `<polygon points="${centerX + 42},${TB} ${centerX + 20},${TB} ${centerX + 1},${cardY - 12} ${centerX + 16},${cardY - 12}" fill="url(#ribbon-right)" stroke="#09180d" stroke-width="0.6"/>` +
    // Subtle glowing phosphor stitch threads running down each ribbon strap
    `<line x1="${centerX - 31}" y1="${TB + 1}" x2="${centerX - 8.5}" y2="${cardY - 13}" stroke="${GREEN}" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="2.5 2.5"/>` +
    `<line x1="${centerX + 31}" y1="${TB + 1}" x2="${centerX + 8.5}" y2="${cardY - 13}" stroke="${GREEN}" stroke-opacity="0.55" stroke-width="1" stroke-dasharray="2.5 2.5"/>` +
    // Metal crimp collar gathering both ribbon ends
    `<rect x="${centerX - 14}" y="${cardY - 17}" width="28" height="9" rx="2.5" fill="url(#metal-clip)" stroke="#1c2720" stroke-width="0.8"/>` +
    `<line x1="${centerX - 11}" y1="${cardY - 14}" x2="${centerX + 11}" y2="${cardY - 14}" stroke="#b6ceb9" stroke-opacity="0.4" stroke-width="0.8"/>` +
    // Small D-ring loop
    `<rect x="${centerX - 7}" y="${cardY - 9}" width="14" height="7" rx="3.5" fill="none" stroke="url(#metal-clip)" stroke-width="2.2"/>`;

  // Front clip jaw rendered ON TOP of the lanyard slot so it looks threaded through the card
  const frontClaspXml =
    `<rect x="${centerX - 5.5}" y="${cardY - 3}" width="11" height="17" rx="3" fill="url(#metal-clip)" stroke="#1b261e" stroke-width="0.8"/>` +
    `<circle cx="${centerX}" cy="${cardY + 4}" r="1.8" fill="#1a241d"/>` +
    `<line x1="${centerX - 2.5}" y1="${cardY + 7}" x2="${centerX - 2.5}" y2="${cardY + 12}" stroke="#cde2d0" stroke-opacity="0.5" stroke-width="0.9"/>`;

  const gridTop = photoY + photoSize + 24; // 260
  const col1X = cardX + 22;
  const col2X = cardX + 204;
  const row1Y = gridTop + 4;
  const row2Y = gridTop + 48;

  const fields = [
    [col1X, row1Y, "ID NUMBER", idLabel, true],
    [col2X, row1Y, "JOINED", joined, false],
    [col1X, row2Y, "ORGANIZATION", org, false],
    [col2X, row2Y, "REPOSITORIES", reposCount, false],
  ]
    .map(
      ([fx, fy, label, value, accent]) =>
        `<text x="${fx}" y="${fy}" font-size="9" fill="${MUTED}" letter-spacing="1">${escapeXml(label)}</text>` +
        `<text x="${fx}" y="${fy + 17}" font-size="13" font-weight="bold" fill="${accent ? GREEN : TEXT}">${escapeXml(value)}</text>`,
    )
    .join("");

  const footerLineY = cardY + cardH - 60; // 370
  const barcodeXml = buildBarcodeSvg(`${user}-${ghId}`, col1X, footerLineY + 13, 148, 24);

  const body =
    `<g>` +
    `<animateTransform attributeName="transform" type="rotate" values="-1.1 ${centerX} ${TB};1.1 ${centerX} ${TB};-1.1 ${centerX} ${TB}" dur="6s" repeatCount="indefinite" calcMode="spline" keySplines="0.42 0 0.58 1;0.42 0 0.58 1"/>` +
    ribbonXml +
    `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${cardRx}" fill="url(#id-card-bg)" stroke="${BORDER}" stroke-width="1.2" filter="url(#card-shadow)"/>` +
    `<g clip-path="url(#id-card-clip)">` +
    // Top band with lanyard slot cutout
    `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="48" fill="url(#id-header-grad)"/>` +
    `<rect x="${centerX - 24}" y="${cardY + 10}" width="48" height="7" rx="3.5" fill="${BG}" stroke="${BORDER}"/>` +
    `<text x="${cardX + 22}" y="${cardY + 35}" font-size="12" font-weight="bold" fill="${GREEN}" letter-spacing="1.6" filter="url(#glow)">${escapeXml(org)}</text>` +
    `<text x="${cardX + cardW - 22}" y="${cardY + 35}" font-size="9" fill="${MUTED}" text-anchor="end" letter-spacing="1.2">DEVELOPER ID</text>` +
    `<line x1="${cardX}" y1="${cardY + 48}" x2="${cardX + cardW}" y2="${cardY + 48}" stroke="${BORDER}"/>` +
    // Portrait ring + real photo
    `<circle cx="${photoCx}" cy="${photoCy}" r="${photoSize / 2 + 5}" fill="none" stroke="${BORDER}" stroke-width="1"/>` +
    `<circle cx="${photoCx}" cy="${photoCy}" r="${photoSize / 2 + 2}" fill="none" stroke="${GREEN}" stroke-width="1.5" filter="url(#glow)"/>` +
    `<image href="${photoDataUri}" x="${photoX}" y="${photoY}" width="${photoSize}" height="${photoSize}" preserveAspectRatio="xMidYMid slice" clip-path="url(#id-photo-clip)"/>` +
    // Identity beside portrait
    `<text x="${photoX + photoSize + 18}" y="${photoY + 24}" font-size="19" font-weight="bold" fill="${TEXT}">${escapeXml(displayName)}</text>` +
    `<text x="${photoX + photoSize + 18}" y="${photoY + 44}" font-size="12" fill="${BLUE}">@${escapeXml(user)}</text>` +
    `<text x="${photoX + photoSize + 18}" y="${photoY + 67}" font-size="11" fill="${GREEN}">${escapeXml(role)}</text>` +
    `<text x="${photoX + photoSize + 18}" y="${photoY + 84}" font-size="10.5" fill="${MUTED}">${escapeXml(location)}</text>` +
    // Subtle divider above metadata grid
    `<line x1="${col1X}" y1="${gridTop - 13}" x2="${cardX + cardW - 22}" y2="${gridTop - 13}" stroke="${BORDER}"/>` +
    fields +
    // Barcode & portfolio footer
    `<line x1="${cardX}" y1="${footerLineY}" x2="${cardX + cardW}" y2="${footerLineY}" stroke="${BORDER}"/>` +
    barcodeXml +
    `<text x="${col1X}" y="${footerLineY + 49}" font-size="9" fill="${MUTED}" letter-spacing="1.2">${escapeXml(ghId)}</text>` +
    `<text x="${cardX + cardW - 22}" y="${footerLineY + 26}" font-size="9" fill="${MUTED}" text-anchor="end" letter-spacing="1">PORTFOLIO</text>` +
    `<text x="${cardX + cardW - 22}" y="${footerLineY + 43}" font-size="9.5" fill="${BLUE}" text-anchor="end">${escapeXml(portfolio)}</text>` +
    // Diagonal holographic sheen sweep synced to 6s loop
    `<g transform="rotate(18 ${centerX} ${cardY + cardH / 2})">` +
    `<rect x="${cardX - 180}" y="${cardY - 120}" width="110" height="${cardH + 240}" fill="url(#id-sheen)">` +
    `<animate attributeName="x" values="${cardX - 180};${cardX + cardW + 140};${cardX + cardW + 140}" keyTimes="0;0.35;1" dur="6s" repeatCount="indefinite"/>` +
    `</rect>` +
    `</g>` +
    `</g>` +
    frontClaspXml +
    `</g>`;

  return windowSvg(user, W_HALF, H_HALF, "./id-card.sh", body, `${user} Developer ID card`, extraDefs);
}

export function renderStatsCard(user, s, months) {
  const cardX = 24;
  const cardY = TB + 16; // 54
  const cardW = W_HALF - cardX * 2; // 388
  const cardH = 374;
  const cardRx = 12;

  const extraDefs = `
    <clipPath id="stats-card-clip">
      <rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${cardRx}"/>
    </clipPath>
    <linearGradient id="stats-card-bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#101c13"/>
      <stop offset="55%" stop-color="#0b130d"/>
      <stop offset="100%" stop-color="#080d0a"/>
    </linearGradient>
    <linearGradient id="stats-header-grad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#122417"/>
      <stop offset="100%" stop-color="#0d1710"/>
    </linearGradient>
    <linearGradient id="stats-sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${GREEN}" stop-opacity="0"/>
      <stop offset="50%" stop-color="${GREEN}" stop-opacity="0.08"/>
      <stop offset="100%" stop-color="${GREEN}" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="bar-peak" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#9eff8a"/>
      <stop offset="35%" stop-color="${GREEN}"/>
      <stop offset="100%" stop-color="#12923a"/>
    </linearGradient>
  `;

  // Hero Total Row + Active Rate Donut Ring
  const heroY = cardY + 50; // 104
  const ringR = 25;
  const ringCirc = 2 * Math.PI * ringR;
  const ringDash = Math.max(0, Math.min(ringCirc, (s.activePct / 100) * ringCirc));
  const ringCx = cardX + cardW - 52;
  const ringCy = heroY + 37;
  const pctLabel = `${Math.round(s.activePct)}%`;

  const heroXml =
    `<text x="${cardX + 20}" y="${heroY + 21}" font-size="9.5" fill="${MUTED}" letter-spacing="1.1">TOTAL CONTRIBUTIONS</text>` +
    `<text x="${cardX + 20}" y="${heroY + 50}" font-size="29" font-weight="bold" fill="${GREEN}" filter="url(#glow)">${s.total.toLocaleString("en-US")}</text>` +
    `<text x="${cardX + 20}" y="${heroY + 65}" font-size="9.5" fill="#8ea995">${escapeXml(s.firstSub)}</text>` +
    // Active rate circular ring gauge
    `<circle cx="${ringCx}" cy="${ringCy}" r="${ringR}" fill="none" stroke="#182b1d" stroke-width="5"/>` +
    `<circle cx="${ringCx}" cy="${ringCy}" r="${ringR}" fill="none" stroke="${GREEN}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${ringDash.toFixed(1)} ${ringCirc.toFixed(1)}" transform="rotate(-90 ${ringCx} ${ringCy})" filter="url(#glow)"/>` +
    `<text x="${ringCx}" y="${ringCy + 1}" font-size="11.5" font-weight="bold" fill="${TEXT}" text-anchor="middle">${pctLabel}</text>` +
    `<text x="${ringCx}" y="${ringCy + 12}" font-size="7.5" fill="${MUTED}" text-anchor="middle" letter-spacing="0.4">ACTIVE</text>`;

  // Refined 2x2 Metric Grid
  const gridX = cardX + 18;
  const gridY = heroY + 80; // 184
  const gridGap = 8;
  const tw = (cardW - 36 - gridGap) / 2; // 172
  const th = 50;

  const tiles = [
    ["CURRENT STREAK", `${s.cur}`, s.cur === 1 ? "day" : "days", s.curSub, true],
    ["LONGEST STREAK", `${s.longestLen}`, s.longestLen === 1 ? "day" : "days", s.longestSub, false],
    ["BEST DAY", s.bestCount.toLocaleString("en-US"), "", s.bestSub, false],
    ["AVG / ACTIVE DAY", s.activeDays ? s.avgPerActive.toFixed(1) : "0", "", `${s.activeDays.toLocaleString("en-US")} active days`, false],
  ].map(([label, val, unit, sub, highlight], i) => {
    const x = gridX + (i % 2) * (tw + gridGap);
    const y = gridY + Math.floor(i / 2) * (th + gridGap);
    return (
      `<rect x="${x}" y="${y}" width="${tw}" height="${th}" rx="7" fill="${TILE_BG}" stroke="${BORDER}"/>` +
      `<text x="${x + 12}" y="${y + 15}" font-size="8.5" fill="${MUTED}" letter-spacing="0.8">${escapeXml(label)}</text>` +
      `<text x="${x + 12}" y="${y + 34}" font-size="16" font-weight="bold" fill="${highlight ? GREEN : TEXT}" xml:space="preserve">${escapeXml(val)}${unit ? `<tspan font-size="10" font-weight="normal" fill="#8ea995"> ${escapeXml(unit)}</tspan>` : ""}</text>` +
      `<text x="${x + 12}" y="${y + 44.5}" font-size="8" fill="#77957e">${escapeXml(sub)}</text>`
    );
  });

  // Framed Monthly Contributions Bar Chart
  const chartX = cardX + 18;
  const chartY = gridY + 2 * th + gridGap + 12; // 304
  const chartW = cardW - 36; // 352
  const chartH = cardY + cardH - 16 - chartY; // 108
  const top = Math.max(...months.map(([, v]) => v)) || 1;
  const peakEntry = months.reduce((best, cur) => (cur[1] > best[1] ? cur : best), months[0] || ["-", 0]);

  const plotPadX = 12;
  const baseY = chartY + chartH - 22;
  const maxBarH = 48;
  const slot = (chartW - 2 * plotPadX) / Math.max(1, months.length);
  const bw = 16;

  const gridLines = [0.5, 1]
    .map((f) => {
      const gy = baseY - f * maxBarH;
      return `<line x1="${chartX + plotPadX}" y1="${gy.toFixed(1)}" x2="${chartX + chartW - plotPadX}" y2="${gy.toFixed(1)}" stroke="#16281a" stroke-dasharray="2 3"/>`;
    })
    .join("");

  const bars = months
    .map(([name, v], i) => {
      const bh = v ? Math.max(3, (v / top) * maxBarH) : 2;
      const cx = chartX + plotPadX + i * slot + slot / 2;
      const isPeak = v === top && v > 0;
      const fill = isPeak ? "url(#bar-peak)" : v ? "url(#barfill)" : LEVELS[0];
      return (
        `<rect class="bar" x="${(cx - bw / 2).toFixed(1)}" y="${(baseY - bh).toFixed(1)}" width="${bw}" height="${bh.toFixed(1)}" rx="2.5" fill="${fill}" style="animation-delay:${i * 22}ms"${isPeak ? ' filter="url(#glow)"' : ""}/>` +
        `<text x="${cx.toFixed(1)}" y="${(baseY - bh - 4).toFixed(1)}" font-size="8" text-anchor="middle" fill="${isPeak ? GREEN : "#8ea995"}">${v}</text>` +
        `<text x="${cx.toFixed(1)}" y="${baseY + 13}" font-size="8.5" text-anchor="middle" fill="${isPeak ? TEXT : MUTED}">${name}</text>`
      );
    })
    .join("");

  const chartXml =
    `<rect x="${chartX}" y="${chartY}" width="${chartW}" height="${chartH}" rx="7" fill="${TILE_BG}" stroke="${BORDER}"/>` +
    `<text x="${chartX + 12}" y="${chartY + 17}" font-size="8.5" fill="${MUTED}" letter-spacing="0.8">MONTHLY CONTRIBUTIONS</text>` +
    `<text x="${chartX + chartW - 12}" y="${chartY + 17}" font-size="8.5" fill="${GREEN}" text-anchor="end">Peak ${peakEntry[1]} · ${peakEntry[0]}</text>` +
    gridLines +
    `<line x1="${chartX + plotPadX}" y1="${baseY + 0.5}" x2="${chartX + chartW - plotPadX}" y2="${baseY + 0.5}" stroke="${BORDER}"/>` +
    bars;

  const body =
    `<g>` +
    `<animate attributeName="opacity" values="0.92;1;1;0.92;0.92" keyTimes="0;0.17;0.67;0.83;1" dur="6s" repeatCount="indefinite"/>` +
    `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="${cardH}" rx="${cardRx}" fill="url(#stats-card-bg)" stroke="${BORDER}" stroke-width="1.2"/>` +
    `<g clip-path="url(#stats-card-clip)">` +
    `<rect x="${cardX}" y="${cardY}" width="${cardW}" height="44" fill="url(#stats-header-grad)"/>` +
    `<text x="${cardX + 20}" y="${cardY + 27}" font-size="11.5" font-weight="bold" fill="${GREEN}" letter-spacing="1.4" filter="url(#glow)">ACTIVITY</text>` +
    `<text x="${cardX + cardW - 20}" y="${cardY + 27}" font-size="9.5" fill="${MUTED}" text-anchor="end" letter-spacing="1">LAST 12 MONTHS</text>` +
    `<line x1="${cardX}" y1="${cardY + 44}" x2="${cardX + cardW}" y2="${cardY + 44}" stroke="${BORDER}"/>` +
    heroXml +
    `<line x1="${cardX + 18}" y1="${gridY - 10}" x2="${cardX + cardW - 18}" y2="${gridY - 10}" stroke="${BORDER}"/>` +
    tiles.join("") +
    chartXml +
    `<g transform="rotate(18 ${cardX + cardW / 2} ${cardY + cardH / 2})">` +
    `<rect x="${cardX - 180}" y="${cardY - 120}" width="110" height="${cardH + 240}" fill="url(#stats-sheen)">` +
    `<animate attributeName="x" values="${cardX - 180};${cardX + cardW + 140};${cardX + cardW + 140}" keyTimes="0;0.35;1" dur="6s" repeatCount="indefinite"/>` +
    `</rect>` +
    `</g>` +
    `</g>` +
    `</g>`;

  return windowSvg(user, W_HALF, H_HALF, "./stats.sh", body, `${user} GitHub stats`, extraDefs);
}

export function statsSvg(user, days, today) {
  return renderStatsCard(user, computeStatsData(days, today), monthlyTotals(days, today));
}

function fmtMonthYear(isoStr) {
  const d = new Date(isoStr);
  return `${MONTH_ABBR[d.getUTCMonth() + 1]} ${d.getUTCFullYear()}`;
}

function cleanHostUrl(rawUrl) {
  if (!rawUrl) return "";
  return rawUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
}

export async function fetchProfile(user, token) {
  const headers = {
    "User-Agent": "terminal-cards",
    Accept: "application/vnd.github+json",
  };
  if (token) {
    headers.Authorization = `bearer ${token}`;
  }
  const userRes = await fetch(`https://api.github.com/users/${encodeURIComponent(user)}`, {
    headers,
    signal: AbortSignal.timeout(30000),
  });
  if (!userRes.ok) throw new Error(`GitHub user API error: HTTP ${userRes.status}`);
  return userRes.json();
}

export async function generateCards({
  user = DEFAULT_USER,
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN,
  outDir = DEFAULT_OUT,
} = {}) {
  const [{ days, avatarBytes }, profile] = await Promise.all([
    fetchDays(user, token),
    fetchProfile(user, token),
  ]);
  const now = new Date();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

  fs.mkdirSync(outDir, { recursive: true });
  const cards = {
    "avatar.svg": await avatarSvg(user, avatarBytes, profile),
    "stats.svg": statsSvg(user, days, today),
    "contributions.svg": contributionsSvg(user, days, today),
  };

  for (const [name, svg] of Object.entries(cards)) {
    const dest = path.join(outDir, name);
    fs.writeFileSync(dest, svg, "utf-8");
    console.log(`wrote ${dest}`);
  }
  return Object.keys(cards);
}

export async function generateAvatarCard({
  user = DEFAULT_USER,
  token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN,
  outDir = DEFAULT_OUT,
} = {}) {
  const profile = await fetchProfile(user, token);
  const avatarRes = await fetch(profile.avatar_url, {
    headers: { "User-Agent": "terminal-cards" },
    signal: AbortSignal.timeout(30000),
  });
  if (!avatarRes.ok) throw new Error(`Failed to fetch avatar: HTTP ${avatarRes.status}`);
  const avatarBytes = Buffer.from(await avatarRes.arrayBuffer());
  fs.mkdirSync(outDir, { recursive: true });
  const dest = path.join(outDir, "avatar.svg");
  fs.writeFileSync(dest, await avatarSvg(user, avatarBytes, profile), "utf-8");
  console.log(`wrote ${dest}`);
  return ["avatar.svg"];
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const runner = process.argv.includes("--avatar-only") ? generateAvatarCard : generateCards;
  runner().catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
}
