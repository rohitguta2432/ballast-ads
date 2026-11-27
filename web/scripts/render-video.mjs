// Render the /promo scene to an MP4, frame by frame.
// Usage: pnpm dev (in another terminal), then: PROMO_URL=http://localhost:3000/promo pnpm video [out.mp4]
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium } from "playwright";

const url = process.env.PROMO_URL ?? "http://localhost:3000/promo";
const out = resolve(process.argv[2] ?? "ballast-linkedin.mp4");
const fps = Number(process.env.FPS ?? 30);
const seconds = 15;
const frames = mkdtempSync(join(tmpdir(), "ballast-frames-"));

// Uses Playwright's bundled Chromium; falls back to CHROMIUM_PATH or an installed Google Chrome.
async function launch() {
  if (process.env.CHROMIUM_PATH) return chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
  try {
    return await chromium.launch();
  } catch {
    return chromium.launch({ channel: "chrome" });
  }
}

const browser = await launch();
try {
  const page = await browser.newPage({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1 });
  await page.goto(url, { waitUntil: "networkidle" });
  await page.waitForFunction(() => window.__promoReady === true);
  await page.evaluate(() => document.fonts.ready);
  // Hide the Next.js dev-mode badge if rendering against `next dev`.
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  const total = fps * seconds;
  for (let i = 0; i < total; i++) {
    await page.evaluate((t) => window.__setT(t), i / fps);
    await page.screenshot({ path: join(frames, `f_${String(i).padStart(4, "0")}.png`) });
    if (i % fps === 0) process.stdout.write(`\rframe ${i}/${total}`);
  }
  process.stdout.write(`\rframe ${total}/${total}\n`);
} finally {
  await browser.close();
}

execFileSync(
  "ffmpeg",
  ["-y", "-loglevel", "error", "-framerate", String(fps), "-i", join(frames, "f_%04d.png"), "-c:v", "libx264", "-preset", "slow", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", out],
  { stdio: "inherit" },
);
rmSync(frames, { recursive: true, force: true });
console.log(`wrote ${out}`);
