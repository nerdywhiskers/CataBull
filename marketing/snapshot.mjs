// Capture the static Discover fixture for the landing hero.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const demo = new URL('./demo/index.html', import.meta.url).href;
const output = fileURLToPath(new URL('./assets/hero-discover.png', import.meta.url));
const browser = await chromium.launch({
  executablePath: process.env.CATABULL_CHROMIUM || undefined,
  args: ['--allow-file-access-from-files'],
});

try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
    colorScheme: 'dark',
    reducedMotion: 'reduce',
  });
  const failures = [];
  page.on('requestfailed', (request) => failures.push(request.url()));
  page.on('pageerror', (error) => failures.push(error.message));
  await page.route(/^https?:/, (route) => {
    failures.push('Unexpected network asset ' + route.request().url());
    return route.abort();
  });

  await page.goto(demo);
  await page.getByRole('heading', { name: 'Discover', exact: true }).waitFor();
  await page.getByRole('complementary', { name: 'Demo chat' }).getByRole('textbox', { name: 'Message' }).waitFor();
  await page.locator('.discover-card').first().waitFor();

  const rendered = await page.evaluate(async () => {
    const faces = await Promise.all([
      document.fonts.load('600 24px Fraunces'),
      document.fonts.load('400 14px Inter'),
    ]);
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode()));
    return {
      fonts: faces.map(([face]) => face?.status),
      theme: document.documentElement.dataset.theme,
    };
  });
  assert.deepEqual(failures, [], 'Snapshot asset or page errors');
  assert.deepEqual(rendered, { fonts: ['loaded', 'loaded'], theme: 'dark' });
  await page.screenshot({ path: output, animations: 'disabled' });
  console.log('Wrote ' + output + ' (2880×1800, local Fraunces and Inter loaded)');
} finally {
  await browser.close();
}
