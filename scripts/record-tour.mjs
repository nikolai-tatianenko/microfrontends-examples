// Records the guided tour as docs/img/guided-tour.gif, so the README can show it without anyone running the app.
//   pnpm build && pnpm demo:tour
// Starts the production build (API on :4000, gateway on :8080) unless they are already up, walks the real tour
// in a real browser, and turns the video into a GIF with ffmpeg (a palette keeps the file small).
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const out = join(root, "docs/img/guided-tour.gif");
const base = "http://localhost:8080";
const SIZE = { width: 1280, height: 720 };
/** Time to read each step before pressing Next. */
const READ_MS = 2200;

const isUp = (url) =>
  fetch(url).then(
    (r) => r.ok,
    () => false,
  );

async function waitFor(url) {
  for (let i = 0; i < 60; i += 1) {
    if (await isUp(url)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} did not come up`);
}

const children = [];
async function ensure(url, command) {
  if (await isUp(url)) return;
  const child = spawn("node", [command], { cwd: root, stdio: "ignore" });
  children.push(child);
  await waitFor(url);
}

const video = mkdtempSync(join(tmpdir(), "tour-"));
try {
  await ensure("http://localhost:4000/healthz", "apps/api/dist/server.cjs");
  await ensure(`${base}/healthz`, "e2e/serve.mjs");

  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: SIZE,
    colorScheme: "light",
    recordVideo: { dir: video, size: SIZE },
  });
  const page = await context.newPage();
  const pause = (ms) => page.waitForTimeout(ms);
  const tip = page.locator("#react-joyride-portal");

  await page.goto(base);
  await tip.getByText("One shell, many apps").waitFor();
  await pause(READ_MS);
  for (let step = 1; step <= 4; step += 1) {
    await page.getByRole("button", { name: `Next (${step} of 5)` }).click();
    // The last two steps load another remote on demand.
    await pause(step >= 3 ? READ_MS + 1000 : READ_MS);
  }
  await page.getByRole("button", { name: "Finish" }).click();
  await pause(1200);

  await context.close();
  await browser.close();

  const [webm] = readdirSync(video).filter((f) => f.endsWith(".webm"));
  mkdirSync(join(root, "docs/img"), { recursive: true });
  const filters =
    "fps=10,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4";
  const ffmpeg = spawnSync(
    "ffmpeg",
    ["-y", "-loglevel", "error", "-i", join(video, webm), "-vf", filters, out],
    { stdio: "inherit" },
  );
  if (ffmpeg.status !== 0) throw new Error("ffmpeg failed");
  console.log(`wrote ${out}`);
} finally {
  for (const child of children) child.kill();
  rmSync(video, { recursive: true, force: true });
}
