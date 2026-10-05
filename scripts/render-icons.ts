// Renders every icon from one source of truth. Run with `bun run icons`.
import { Resvg } from "@resvg/resvg-js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

const tile = `
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3a8cf5"/><stop offset="1" stop-color="#0a54c4"/></linearGradient>
  </defs>
  <rect x="4" y="4" width="120" height="120" rx="28" fill="url(#tile)"/>
  <rect x="4.5" y="4.5" width="119" height="119" rx="27.5" fill="none" stroke="#fff" stroke-opacity=".22"/>`;

// Fine-line mark on the 128 grid: a link enters on the left and forks; the bright branch
// reaches its profile (a ring around a head and shoulders), the faded one does not.
const profile = (y: number) => `
    <circle cx="92" cy="${y}" r="14"/>
    <circle cx="92" cy="${y - 3.5}" r="4" fill="#fff" stroke="none"/>
    <path d="M84.5 ${y + 9.5}a7.5 6.5 0 0 1 15 0"/>`;
const mark = `
  <g fill="none" stroke="#fff" stroke-width="3.5" stroke-linecap="round">
    <g opacity=".38"><path d="M30 64h16c14 0 12 24 26 24h6"/>${profile(88)}</g>
    <path d="M30 64h16c14 0 12-24 26-24h6"/>${profile(40)}
  </g>
  <circle cx="27" cy="64" r="5" fill="#fff"/>`;

// At 32px and below, heavier routes and solid profile dots keep the mark legible.
const smallMark = `
  <g opacity=".42"><path d="M26 64h18c14 0 12 26 26 26h8" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round"/><circle cx="94" cy="90" r="15" fill="#fff"/></g>
  <path d="M26 64h18c14 0 12-26 26-26h8" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round"/>
  <circle cx="94" cy="38" r="15" fill="#fff"/>`;

// The macOS menu-bar template: black on transparency, drawn for an 18pt icon at 2x.
const menuBar = `
  <g fill="none" stroke="#000" stroke-width="2.4" stroke-linecap="round">
    <g opacity=".45"><path d="M9 18h1.5c4 0 3.5 7.5 7.5 7.5h0.5"/><circle cx="25.5" cy="25.5" r="6"/></g>
    <path d="M6.5 18h4c4 0 3.5-7.5 7.5-7.5h0.5"/><circle cx="25.5" cy="10.5" r="6"/>
    <path d="M22.4 14.3a3.1 2.6 0 0 1 6.2 0" stroke-width="2"/>
  </g>
  <circle cx="25.5" cy="9.1" r="1.8"/><circle cx="4.5" cy="18" r="2.6"/>`;

const label = ` role="img" aria-label="Profile Link Router"`;
const svg = (viewBox: string, body: string, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${extra}>${body}\n</svg>\n`;

const markSvg = svg("0 0 128 128", tile + mark, label);
const smallSvg = svg("0 0 128 128", tile + smallMark, label);
// macOS app icons sit on an 824/1024 tile inside the canvas.
const appSvg = svg("-10.5 -10.5 149 149", tile + mark, label);
const appSmallSvg = svg("-10.5 -10.5 149 149", tile + smallMark, label);
const menuBarSvg = svg("0 0 36 36", menuBar);
const lockupSvg = svg("0 0 504 128", `
  <style>
    text { fill: #23262b; font: 520 44px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; letter-spacing: -0.6px; }
    @media (prefers-color-scheme: dark) { text { fill: #f1f1f3; } }
  </style>${tile}${mark}
  <text x="150" y="79">Profile Link Router</text>`, label);

const png = (source: string, size: number) =>
  new Resvg(source, { fitTo: { mode: "width", value: size } }).render().asPng();
const write = (path: string, data: string | Uint8Array) => writeFile(join(root, path), data);

await write("resources/logo/logo-mark.svg", markSvg);
await write("resources/logo/logo-mark-small.svg", smallSvg);
await write("resources/logo/menu-bar-template.svg", menuBarSvg);
await write("resources/logo/logo-lockup.svg", lockupSvg);

for (const size of [16, 32]) await write(`extension/icons/icon-${size}.png`, png(smallSvg, size));
for (const size of [48, 128]) await write(`extension/icons/icon-${size}.png`, png(markSvg, size));
await write("landing/icon.png", png(markSvg, 256));
await write("resources/MenuBarIcon.png", png(menuBarSvg, 36));

const temporary = await mkdtemp(join(tmpdir(), "icons-"));
const iconset = join(temporary, "AppIcon.iconset");
await Bun.$`mkdir -p ${iconset}`;
for (const size of [16, 32, 128, 256, 512]) {
  for (const scale of [1, 2]) {
    const pixels = size * scale;
    const name = `icon_${size}x${size}${scale === 2 ? "@2x" : ""}.png`;
    await writeFile(join(iconset, name), png(pixels <= 32 ? appSmallSvg : appSvg, pixels));
  }
}
await Bun.$`iconutil -c icns ${iconset} -o ${join(root, "resources/AppIcon.icns")}`;
await rm(temporary, { recursive: true });
