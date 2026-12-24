import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('./', import.meta.url));
const mount = '/preview/CataBull/';
const captureDir = process.env.CATABULL_QA_SCREENSHOTS;
const types = {
  '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (path.startsWith(mount)) {
    const file = path.slice(mount.length) + (path.endsWith('/') ? 'index.html' : '');
    try {
      const body = await readFile(join(root, file));
      response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'text/plain' });
      response.end(body);
      return;
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(error);
    }
  }
  response.writeHead(404).end();
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;

try {
  browser = await chromium.launch({ executablePath: process.env.CATABULL_CHROMIUM || undefined });
  console.log('Chromium ' + browser.version());
  if (captureDir) await mkdir(captureDir, { recursive: true });

  const tabs = [
    ['Jobs', 'jobs.html', 'Pipeline'], ['Discover', 'index.html', 'Discover'],
    ['Portals', 'search.html', 'Portals'], ['Analytics', 'analytics.html', 'Analytics'],
    ['Settings', 'settings.html', 'Settings'], ['Profile', 'profile.html', 'Profile'],
  ];
  const findings = [];
  const problems = [];

  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const demo = origin + mount + 'demo/';
    const local = (url) => url.startsWith(origin + '/');
    await page.route('**/*', (route) => route.request().url().startsWith(origin + '/')
      ? route.continue() : route.abort());
    page.on('response', (response) => {
      if (local(response.url()) && !response.ok()) problems.push(response.status() + ' ' + response.url());
    });
    page.on('requestfailed', (request) => {
      if (local(request.url()) || request.frame().url().startsWith(demo)) problems.push('Failed request ' + request.url());
    });
    page.on('pageerror', (error) => problems.push(page.url() + ' ' + error.message));

    async function checkWidth() {
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      if (scrollWidth > width) problems.push(width + 'px ' + new URL(page.url()).pathname + ' scroll width ' + scrollWidth);
    }

    await page.goto(origin + mount + 'architecture.html');
    await checkWidth();
    await page.goto(origin + mount);
    await checkWidth();
    const hero = page.locator('img[src="assets/hero-discover.png"]');
    await hero.evaluate((image) => image.decode());
    assert.equal(await hero.evaluate((image) => image.naturalWidth), 2880);
    await page.getByRole('link', { name: 'Open the Discover dashboard demo' }).click();
    const rail = page.getByRole('complementary', { name: 'Demo chat' });
    const toggle = page.getByRole('button', { name: 'Toggle demo chat' });
    const close = rail.getByRole('button', { name: 'Close chat' });

    const cdp = await page.context().newCDPSession(page);
    await cdp.send('DOM.enable');
    await cdp.send('CSS.enable');

    async function fontUsed(selector, family) {
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
      assert.ok(fonts.some((font) => font.familyName === family && font.isCustomFont && font.glyphCount > 0),
        family + ' was not rendered on ' + selector + ': ' + JSON.stringify(fonts));
    }

    const nav = page.getByRole('navigation', { name: 'Demo dashboard' });
    if (captureDir && width === 390) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(captureDir, 'discover-390-closed.png'), animations: 'disabled' });
    }
    for (const [label, href, heading] of tabs) {
      const link = nav.getByRole('link', { name: label, exact: true });
      const box = await link.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width, width + 'px ' + label + ' navigation is offscreen');
      await link.click();
      assert.equal(page.url(), demo + href);
      await page.getByRole('heading', { name: heading, exact: true }).waitFor();
      assert.equal(await link.getAttribute('aria-current'), 'page');
      await page.evaluate(() => document.fonts.ready);
      await fontUsed('.section-title', 'Fraunces');
      await fontUsed('.demo-banner span', 'Inter');
      await checkWidth();
      assert.equal(await toggle.getAttribute('aria-expanded'), String(width === 1440));
    }

    await nav.getByRole('link', { name: 'Discover' }).click();
    if (width === 390) {
      assert.equal(await rail.isVisible(), false);
      await toggle.click();
      await close.waitFor();
      await page.waitForFunction(() => document.activeElement?.id === 'chat-close', null, { timeout: 3000 });
    }
    if (captureDir) await page.screenshot({ path: join(captureDir, 'discover-' + width + '.png'), animations: 'disabled' });

    const finding = await rail.evaluate((element) => {
      const message = element.querySelector('[aria-label="Message"]');
      const below = (control) => Boolean(message && control
        && control.getBoundingClientRect().top >= message.getBoundingClientRect().bottom);
      return {
        headerActions: [...element.querySelectorAll('.rail-header-actions button')].map((button) => button.getAttribute('aria-label')),
        legacyToggle: Boolean(element.querySelector('.terminal-view-toggle')),
        agentBelow: below(element.querySelector('#agent-select')),
        modelBelow: below(element.querySelector('#chat-model')),
        railLeft: Math.round(element.getBoundingClientRect().left),
      };
    });
    console.log(width + 'px ' + JSON.stringify(finding));
    findings.push(finding);
    await checkWidth();

    const message = rail.getByRole('textbox', { name: 'Message' });
    await rail.getByRole('button', { name: 'Previous sessions' }).click();
    await rail.getByText('Saved sessions appear in the installed app.').waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await rail.getByText('Saved sessions appear in the installed app.').isVisible(), false);
    await rail.getByRole('button', { name: 'Skills' }).click();
    await rail.getByRole('button', { name: 'Evaluate a role' }).click();
    assert.equal(await message.inputValue(), 'Evaluate a role');
    await rail.getByRole('combobox', { name: 'Agent' }).selectOption({ label: 'Codex' });
    await rail.getByRole('combobox', { name: 'Model' }).selectOption({ label: 'Example model' });
    await message.press('Enter');
    await rail.getByRole('status').getByText('Demo message preview.', { exact: false }).waitFor();
    await rail.getByRole('button', { name: 'New chat' }).click();
    assert.equal(await rail.getByRole('combobox', { name: 'Agent' }).inputValue(), 'Claude');

    await close.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await toggle.evaluate((button) => document.activeElement === button), true);
    await toggle.click();
    await message.waitFor();

    let minimumContrast = Infinity;
    const theme = nav.getByRole('button', { name: 'Toggle theme' });
    for (const expected of ['dark', 'light']) {
      if (expected === 'light') await theme.click();
      assert.equal(await page.locator('html').getAttribute('data-theme'), expected);
      const buttons = [rail.getByRole('button', { name: 'Send' })];
      if (width === 1440) {
        buttons.push(page.getByRole('button', { name: 'Quick Scan' }),
          page.getByRole('button', { name: 'Deep Scan' }), page.getByRole('button', { name: 'Add to pipeline' }).first());
      }
      for (const button of buttons) {
        for (const hover of [false, true]) {
          if (hover) await button.hover();
          else await page.mouse.move(0, 0);
          const ratio = await button.evaluate(async (element) => {
            function luminance(rgb) {
              const channels = rgb.match(/\d+/g).slice(0, 3).map((value) => {
                const channel = Number(value) / 255;
                return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
              });
              return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
            }
            const style = getComputedStyle(element);
            // Reading the styles starts any pending transition before measuring.
            luminance(style.backgroundColor);
            await Promise.all(element.getAnimations().map((animation) => animation.finished));
            const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
            return (values[0] + 0.05) / (values[1] + 0.05);
          });
          minimumContrast = Math.min(minimumContrast, ratio);
          assert.ok(ratio >= 4.5, expected + ' ' + await button.innerText() + ' contrast ' + ratio.toFixed(2));
        }
      }
    }
    console.log(width + 'px minimum checked action contrast ' + minimumContrast.toFixed(2) + ':1');
    await close.click();
    await nav.getByRole('link', { name: 'Jobs' }).click();
    await theme.waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
    await page.getByRole('link', { name: 'Back to landing' }).click();
    assert.equal(page.url(), origin + mount + 'index.html');
    await page.close();
  }

  for (const finding of findings) {
    assert.deepEqual(finding.headerActions, ['New chat', 'Previous sessions', 'Close chat'], 'Expected the 1.5.0 compact chat header');
    assert.equal(finding.legacyToggle, false, 'Expected a chat-only rail');
    assert.ok(finding.agentBelow && finding.modelBelow, 'Expected Agent and Model below Message');
  }
  assert.equal(findings[1].railLeft, 0, 'Expected the mobile trigger to bring the chat rail onscreen');
  assert.deepEqual(problems, [], 'Unexpected errors, missing assets, or page overflow');
  console.log('Passed static subpath navigation, chat, local fonts, assets, contrast, and overflow checks.');
} finally {
  await browser?.close();
  await new Promise((resolve) => server.close(resolve));
}
