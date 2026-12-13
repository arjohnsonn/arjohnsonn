import { mkdir, writeFile } from "node:fs/promises";

const USER = process.env.GITHUB_USER;
const TOKEN = process.env.GH_TOKEN;
const TIME_ZONE = process.env.TIME_ZONE || "America/Chicago";
const OUT_DIR = process.env.OUT_DIR || "dist";
const WEEKS = 26;
const DAY_MS = 86_400_000;

if (!USER) throw new Error("GITHUB_USER is not set");
if (!TOKEN) throw new Error("GH_TOKEN is empty: add a PR_STATS_TOKEN repository secret");

const localDate = new Intl.DateTimeFormat("en-CA", { timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const toDay = (date) => localDate.format(date);
const noonUtc = (day) => new Date(`${day}T12:00:00Z`);
const addDays = (day, n) => new Date(noonUtc(day).getTime() + n * DAY_MS).toISOString().slice(0, 10);
const label = (day, opts) => noonUtc(day).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });

async function search(query, page = 1, perPage = 1) {
  const url = `https://api.github.com/search/issues?q=${encodeURIComponent(query)}&per_page=${perPage}&page=${page}&sort=created&order=desc`;
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${TOKEN}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
  });
  if (!res.ok) throw new Error(`Search failed (${res.status}) for "${query}": ${await res.text()}`);
  const body = await res.json();
  if (typeof body?.total_count !== "number" || !Array.isArray(body?.items)) throw new Error(`Unexpected search response for "${query}"`);
  return body;
}

const today = toDay(new Date());
const start = addDays(today, -((WEEKS - 1) * 7 + noonUtc(today).getUTCDay()));
const days = [];
for (let day = start; day <= today; day = addDays(day, 1)) days.push(day);
const counts = Object.fromEntries(days.map((day) => [day, 0]));

const recentQuery = `author:${USER} type:pr created:>=${addDays(start, -1)}`;
let fetched = 0;
for (let page = 1; page <= 10; page++) {
  const { items, total_count } = await search(recentQuery, page, 100);
  for (const pr of items) {
    const day = pr?.created_at ? toDay(new Date(pr.created_at)) : null;
    if (day && day in counts) counts[day]++;
  }
  fetched += items.length;
  if (items.length < 100 || fetched >= total_count) break;
}

const [{ total_count: total }, { total_count: merged }] = await Promise.all([
  search(`author:${USER} type:pr`),
  search(`author:${USER} type:pr is:merged`),
]);

const series = days.map((day) => counts[day]);
const sum = (values) => values.reduce((a, b) => a + b, 0);
const windowTotal = sum(series);
const avg30 = (sum(series.slice(-30)) / 30).toFixed(1);
const best = Math.max(...series);
let streak = 0;
for (let i = series.length - (series.at(-1) ? 1 : 2); i >= 0 && series[i] > 0; i--) streak++;
const mergeRate = total ? Math.round((merged / total) * 100) : 0;

const THEMES = {
  light: { bg: "#ffffff", border: "#d0d7de", text: "#1f2328", muted: "#59636e", accent: ["#7b2cd6", "#d63a72", "#e8760f"], levels: ["#ebedf0", "#e2d1fb", "#a66bf0", "#e0457b", "#f5891f"] },
  dark: { bg: "#0d1117", border: "#30363d", text: "#e6edf3", muted: "#9198a1", accent: ["#a35cff", "#e0457b", "#ffa94d"], levels: ["#161b22", "#3b2266", "#8a2be2", "#e0457b", "#ffa94d"] },
};
const level = (count) => (count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 5 ? 3 : 4);

function render(theme) {
  const t = THEMES[theme];
  const width = 760;
  const height = 318;
  const pad = 24;
  const dayLabelWidth = 34;
  const gridTop = 88;
  const columns = Math.ceil(days.length / 7);
  const slot = (width - pad * 2 - dayLabelWidth) / columns;
  const cell = slot - 4;
  const gridLeft = pad + dayLabelWidth;
  const gridBottom = gridTop + 7 * slot;

  const cells = days
    .map((day, i) => {
      const x = (gridLeft + Math.floor(i / 7) * slot).toFixed(1);
      const y = (gridTop + (i % 7) * slot).toFixed(1);
      return `<rect x="${x}" y="${y}" width="${cell.toFixed(1)}" height="${cell.toFixed(1)}" rx="3" fill="${t.levels[level(series[i])]}"><title>${day}: ${series[i]} PRs</title></rect>`;
    })
    .join("");

  const months = [];
  for (let col = 0; col < columns; col++) {
    const day = days[col * 7];
    const prev = col > 0 ? days[(col - 1) * 7] : null;
    if (!prev || day.slice(5, 7) !== prev.slice(5, 7)) months.push({ col, text: label(day, { month: "short" }) });
  }
  const monthLabels = months
    .filter((m, i) => i === months.length - 1 || months[i + 1].col - m.col >= 2)
    .map((m) => `<text x="${(gridLeft + m.col * slot).toFixed(1)}" y="${gridTop - 10}" class="label">${m.text}</text>`)
    .join("");

  const dayLabels = [
    [1, "Mon"],
    [3, "Wed"],
    [5, "Fri"],
  ]
    .map(([row, text]) => `<text x="${pad}" y="${(gridTop + row * slot + cell / 2 + 4).toFixed(1)}" class="label">${text}</text>`)
    .join("");

  const legend = t.levels
    .map((fill, i) => `<rect x="${width - pad - 34 - (5 - i) * 15}" y="${gridBottom + 24}" width="11" height="11" rx="2" fill="${fill}"/>`)
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${windowTotal} pull requests by ${USER} in the last ${WEEKS} weeks">
<style>
text { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif; fill: ${t.text}; }
.title { font-size: 17px; font-weight: 600; fill: url(#accent); }
.label { font-size: 12px; fill: ${t.muted}; }
</style>
<defs><linearGradient id="accent" x1="0" x2="1">${t.accent.map((c, i) => `<stop offset="${i / (t.accent.length - 1)}" stop-color="${c}"/>`).join("")}</linearGradient></defs>
<rect x="0.5" y="0.5" width="${width - 1}" height="${height - 1}" rx="10" fill="${t.bg}" stroke="${t.border}"/>
<text x="${pad}" y="40" class="title">${windowTotal.toLocaleString("en-US")} pull requests in the last ${WEEKS} weeks</text>
<text x="${width - pad}" y="40" class="label" text-anchor="end">${avg30} / day lately · updated ${label(today, { month: "short", day: "numeric" })}</text>
${monthLabels}
${dayLabels}
${cells}
<text x="${pad}" y="${gridBottom + 34}" class="label">PR streak ${streak} ${streak === 1 ? "day" : "days"} · best day ${best} · ${total.toLocaleString("en-US")} total · ${mergeRate}% merged</text>
<text x="${width - pad - 34 - 5 * 15 - 6}" y="${gridBottom + 34}" class="label" text-anchor="end">Less</text>
${legend}
<text x="${width - pad}" y="${gridBottom + 34}" class="label" text-anchor="end">More</text>
</svg>
`;
}

await mkdir(OUT_DIR, { recursive: true });
await writeFile(`${OUT_DIR}/pr-stats.svg`, render("light"));
await writeFile(`${OUT_DIR}/pr-stats-dark.svg`, render("dark"));
console.log(`[PRStats] ${USER}: ${windowTotal} PRs in ${WEEKS} weeks, streak ${streak}, ${total} total, ${merged} merged`);
