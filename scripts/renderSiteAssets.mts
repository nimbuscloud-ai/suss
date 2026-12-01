#!/usr/bin/env node
/**
 * renderSiteAssets.mts: render docs/public/favicon.ico and docs/public/og.png
 * from docs/public/mark.svg, so the two raster assets stay derived from the
 * one vector mark instead of drifting as hand-edited PNGs.
 *
 * The favicon is the mark alone, rasterized at 16, 32 and 48 pixels and
 * packed into one .ico. The Open Graph image is the mark, the landing
 * page's headline and an excerpt of what `suss check` prints, composed as
 * a second SVG and rendered once. Both go through resvg, which needs its
 * own font files since it does not read the system font list here. Inter
 * is the only font the repository ships, so the excerpt is set in Inter
 * rather than the monospace face the landing page uses.
 *
 * Run with:
 *
 *   npx tsx scripts/renderSiteAssets.mts
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { Resvg } from "@resvg/resvg-js";
import pngToIco from "png-to-ico";
import { decompress as decompressWoff2 } from "wawoff2";

import { OG_EXCERPT, OG_HEADLINE } from "../docs/.vitepress/ogCard.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "docs", "public");

const MARK_SVG = fs.readFileSync(path.join(PUBLIC_DIR, "mark.svg"), "utf8");

// The vitepress default theme ships an Inter variable font, but only as a
// single roman weight axis with no dedicated 700 file, so resvg has nothing
// unambiguous to select. @fontsource/inter ships one static file per weight,
// but only as woff/woff2; resvg's bundled fontdb can only read bare sfnt
// (ttf/otf), so each file is decompressed to sfnt before resvg sees it.
const FONT_TMP_DIR = fs.mkdtempSync(
  path.join(os.tmpdir(), "suss-site-assets-"),
);

async function sfntFromWoff2(fontsourceFile: string): Promise<string> {
  const woff2 = fs.readFileSync(
    path.join(ROOT, "node_modules/@fontsource/inter/files", fontsourceFile),
  );
  const sfnt = await decompressWoff2(woff2);
  const outPath = path.join(
    FONT_TMP_DIR,
    fontsourceFile.replace(/\.woff2$/, ".ttf"),
  );
  fs.writeFileSync(outPath, sfnt);
  return outPath;
}

const INTER_BOLD = await sfntFromWoff2("inter-latin-700-normal.woff2");
const INTER_SEMIBOLD = await sfntFromWoff2("inter-latin-600-normal.woff2");
const INTER_REGULAR = await sfntFromWoff2("inter-latin-400-normal.woff2");

async function renderFavicon(): Promise<Buffer> {
  const pngs = [16, 32, 48].map((size) => {
    const resvg = new Resvg(MARK_SVG, {
      fitTo: { mode: "width", value: size },
      font: { loadSystemFonts: false },
    });
    return resvg.render().asPng();
  });

  return pngToIco(pngs);
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// The landing page's colors: the theme's text colors and brand blue on
// white for the headline, and the product frame's dark window below it.
const OG_COLORS = {
  text1: "#3c3c43",
  text2: "#67676c",
  brand: "#1f4fb8",
  stageTop: "#0b0e14",
  stageBottom: "#0f131b",
  window: "#11141a",
  windowBorder: "#262b35",
  windowText: "#d7dce4",
  windowMuted: "#7c8594",
  accent: "#7aa7ff",
};

/**
 * The card the landing page gets when it is shared: the mark, the
 * headline, and the error `suss check` prints in the landing page's
 * product frame, in a window that runs off the bottom edge. Slack and X
 * show the card about a third of this size, which is what sets the type
 * sizes.
 */
function renderOgImage(): Buffer {
  const width = 1200;
  const height = 630;
  const x = 80;
  const markSize = 56;
  const markY = 48;
  const headlineSize = 64;
  const stageY = 318;
  const windowY = stageY + 26;
  const windowPadding = 36;
  const lineHeight = 42;
  const excerptSize = 28;
  // The message lines and the consumer line sit two characters in under
  // the finding, as they do in the terminal.
  const indent = 2 * 0.6 * excerptSize;

  // Nest the mark's own <svg> so its viewBox, fill and stroke attributes
  // carry over untouched instead of being reconstructed by hand here.
  const nestedMark = MARK_SVG.replace(
    '<svg xmlns="http://www.w3.org/2000/svg"',
    `<svg xmlns="http://www.w3.org/2000/svg" x="${x - 6}" y="${markY}" width="${markSize}" height="${markSize}"`,
  );

  const textX = x + windowPadding;
  const firstBaseline = windowY + windowPadding + 22;
  const baseline = (row: number) => firstBaseline + row * lineHeight;
  const excerptLine = (row: number, body: string, attributes = "") =>
    `<text x="${textX}" y="${baseline(row)}" font-size="${excerptSize}" ${attributes}>${body}</text>`;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="stage" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${OG_COLORS.stageTop}"/>
      <stop offset="1" stop-color="${OG_COLORS.stageBottom}"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.5" cy="0" r="0.6" gradientTransform="matrix(1 0 0 1.3 0 0)">
      <stop offset="0" stop-color="#3c82f6" stop-opacity="0.24"/>
      <stop offset="1" stop-color="#3c82f6" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="window">
      <rect x="${x}" y="${windowY}" width="${width - 2 * x}" height="${height}" rx="16"/>
    </clipPath>
  </defs>
  <rect width="${width}" height="${height}" fill="#ffffff"/>
  ${nestedMark}
  <text x="${x + markSize + 8}" y="${markY + markSize / 2}" dominant-baseline="central" font-family="Inter" font-weight="700" font-size="36" fill="${OG_COLORS.text1}">suss</text>
  <g font-family="Inter" font-weight="700" font-size="${headlineSize}" letter-spacing="-2.2">
    <text x="${x - 3}" y="196" fill="${OG_COLORS.text1}">${escapeXml(OG_HEADLINE.first)}</text>
    <text x="${x - 3}" y="270" fill="${OG_COLORS.text2}"><tspan fill="${OG_COLORS.brand}">${escapeXml(OG_HEADLINE.name)}</tspan>${escapeXml(OG_HEADLINE.rest)}</text>
  </g>
  <rect y="${stageY}" width="${width}" height="${height - stageY}" fill="url(#stage)"/>
  <rect y="${stageY}" width="${width}" height="${height - stageY}" fill="url(#glow)"/>
  <rect x="${x}" y="${windowY}" width="${width - 2 * x}" height="${height}" rx="16" fill="${OG_COLORS.window}" stroke="${OG_COLORS.windowBorder}" stroke-width="2"/>
  <g clip-path="url(#window)" font-family="Inter" fill="${OG_COLORS.windowText}">
    ${excerptLine(0, escapeXml(OG_EXCERPT.command), `fill="${OG_COLORS.windowMuted}"`)}
    ${excerptLine(1, escapeXml(OG_EXCERPT.finding), 'font-weight="600"')}
    ${OG_EXCERPT.message
      .map((line, index) =>
        excerptLine(2 + index, escapeXml(line), `dx="${indent}"`),
      )
      .join("\n    ")}
    ${excerptLine(
      2 + OG_EXCERPT.message.length,
      `${escapeXml(OG_EXCERPT.consumerLabel)}<tspan fill="#ffffff" text-decoration="underline">${escapeXml(OG_EXCERPT.consumer)}</tspan>`,
      `dx="${indent}"`,
    )}
  </g>
</svg>`;

  const resvg = new Resvg(svg, {
    font: {
      loadSystemFonts: false,
      fontFiles: [INTER_BOLD, INTER_SEMIBOLD, INTER_REGULAR],
      defaultFontFamily: "Inter",
    },
  });

  return resvg.render().asPng();
}

fs.writeFileSync(path.join(PUBLIC_DIR, "favicon.ico"), await renderFavicon());
fs.writeFileSync(path.join(PUBLIC_DIR, "og.png"), renderOgImage());
fs.rmSync(FONT_TMP_DIR, { recursive: true, force: true });

console.log("Wrote docs/public/favicon.ico and docs/public/og.png");
