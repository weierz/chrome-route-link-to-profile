// Renders every icon from one mark geometry. Run with `bun run icons`.
import { Resvg } from "@resvg/resvg-js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");

// The mark on a 128 grid: a link enters on the left and forks; the bright
// branch reaches its profile, the faded one does not.
const top = { x: 88, y: 41 };
const bottom = { x: 88, y: 87 };
const radius = 17;
const route = (end: { y: number }) =>
  `M28 64h14c16 0 14 ${end.y - 64} 30 ${end.y - 64}`;

function mark(color: string, { small = false } = {}) {
  const stroke = small ? 11 : 8;
  const r = small ? 19 : radius;
  // A head and shoulders cut out of each profile disc.
  const person = (c: { x: number; y: number }) =>
    small
      ? ""
      : `<circle cx="${c.x}" cy="${c.y - 4.5}" r="5.6" fill="#000"/>` +
        `<ellipse cx="${c.x}" cy="${c.y + 14}" rx="10.5" ry="8.5" fill="#000"/>`;
  const disc = (c: { x: number; y: number }, id: string) =>
    `<mask id="${id}"><circle cx="${c.x}" cy="${c.y}" r="${r}" fill="#fff"/>${person(c)}</mask>` +
    `<circle cx="${c.x}" cy="${c.y}" r="${r}" fill="${color}" mask="url(#${id})"/>`;
  const line = (end: { y: number }) =>
    `<path d="${route(end)}" fill="none" stroke="${color}" stroke-width="${stroke}" stroke-linecap="round"/>`;
  // The faded branch is one group so its route and profile don't double up where they meet.
  return `
  <g opacity=".42">${line(bottom)}${disc(bottom, "pb")}</g>
  ${line(top)}${disc(top, "pt")}
  <circle cx="26" cy="64" r="${small ? 9 : 7.5}" fill="${color}"/>`;
}

const tile = `
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3b8df7"/><stop offset="1" stop-color="#1259d6"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity=".18"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="120" height="120" rx="27" fill="url(#tile)"/>
  <rect x="4" y="4" width="120" height="120" rx="27" fill="url(#sheen)"/>
  <rect x="4.5" y="4.5" width="119" height="119" rx="26.5" fill="none" stroke="#fff" stroke-opacity=".16"/>`;

const svg = (viewBox: string, body: string, extra = "") =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${extra}>${body}\n</svg>\n`;

const label = ` role="img" aria-label="Profile Link Router"`;
const markSvg = svg("0 0 128 128", tile + mark("#fff"), label);
const smallSvg = svg("0 0 128 128", tile + mark("#fff", { small: true }), label);
// macOS app icons sit on an 824/1024 tile inside the canvas.
const appSvg = svg("-10.5 -10.5 149 149", tile + mark("#fff"), label);
// Menu-bar template: the same mark without its tile, black on transparency.
const menuBarSvg = svg("14 18 92 92", mark("#000"));
const lockupSvg = svg(
  "0 0 520 128",
  tile +
    mark("#fff") +
    `<text x="150" y="79" fill="#1d2025" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" font-size="44" font-weight="600" letter-spacing="-0.6">Profile Link Router</text>`,
  label,
);

function png(source: string, size: number) {
  return new Resvg(source, { fitTo: { mode: "width", value: size } }).render().asPng();
}

const write = (path: string, data: string | Uint8Array) => writeFile(join(root, path), data);

await write("resources/logo/logo-mark.svg", markSvg);
await write("resources/logo/logo-mark-small.svg", smallSvg);
await write("resources/logo/menu-bar-template.svg", menuBarSvg);
await write("resources/logo/logo-lockup.svg", lockupSvg);

await write("extension/icons/icon-16.png", png(smallSvg, 16));
for (const size of [32, 48, 128]) await write(`extension/icons/icon-${size}.png`, png(markSvg, size));
await write("landing/icon.png", png(markSvg, 256));
await write("native/tray-app/assets/menu-bar-template.png", png(menuBarSvg, 36));

const iconset = join(await mkdtemp(join(tmpdir(), "icons-")), "AppIcon.iconset");
await Bun.$`mkdir -p ${iconset}`;
for (const size of [16, 32, 128, 256, 512]) {
  await writeFile(join(iconset, `icon_${size}x${size}.png`), png(size === 16 ? smallSvg : appSvg, size));
  await writeFile(join(iconset, `icon_${size}x${size}@2x.png`), png(appSvg, size * 2));
}
await Bun.$`iconutil -c icns ${iconset} -o ${join(root, "resources/AppIcon.icns")}`;
await rm(join(iconset, ".."), { recursive: true });
