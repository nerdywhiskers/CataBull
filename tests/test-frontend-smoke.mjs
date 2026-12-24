#!/usr/bin/env node

/**
 * test-frontend-smoke.mjs — Headless render check for the dashboard.
 *
 * Boots `npm run dashboard` on a random port, points a Playwright
 * Chromium at it, and confirms:
 *   - the HTML page returns 200
 *   - no JS errors during initial render
 *   - no Content-Security-Policy violations (they show up as console
 *     errors with type "error")
 *   - the script bundle and the marked/DOMPurify vendor files load
 *
 * CI doesn't have a populated workspace, so the dashboard renders the
 * onboarding flow rather than the full app. The smoke test still
 * exercises every piece of the page that breaks easiest:
 * security middleware, static asset serving, CSP, font loading, and
 * the module bundle.
 *
 * Usage:
 *   node test-frontend-smoke.mjs
 *
 * Exits 0 on success, 1 on failure. Designed to be invoked from a
 * GitHub Actions workflow.
 */

import { spawn } from 'child_process';
import { join } from 'path';
import { chromium } from 'playwright';

const PORT = 20_000 + Math.floor(Math.random() * 10_000); // 20000–29999
const BOOT_DEADLINE_MS = 30_000;
const PAGE_SETTLE_MS = 1500;

let pass = 0;
let fail = 0;
function ok(msg)  { console.log(`  ✅ ${msg}`); pass++; }
function bad(msg) { console.log(`  ❌ ${msg}`); fail++; }

function waitForBoot(server, port, deadlineMs) {
  // server.mjs prints this line only after it binds the port.
  const readyLine = `\n  CataBull dashboard running at http://localhost:${port}\n`;
  let output = '';
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      server.stdout.off('data', onOutput);
      server.off('exit', onExit);
      server.off('error', finish);
      if (error) reject(error);
      else resolve();
    };
    const onOutput = (chunk) => {
      output += chunk;
      if (output.includes(readyLine)) finish();
      else output = output.slice(-readyLine.length);
    };
    const onExit = (code, signal) => finish(new Error(`server exited before binding (${signal || 'code ' + code})`));
    const timer = setTimeout(() => finish(new Error(`server did not boot within ${deadlineMs}ms`)), deadlineMs);
    server.stdout.on('data', onOutput);
    server.once('exit', onExit);
    server.once('error', finish);
  });
}


const longModel = 'fixture/' + 'long-model-name-'.repeat(8) + 'preview';
const customModel = 'fixture/' + 'custom-id-'.repeat(18) + 'v2';

async function seedDashboard(page) {
  const calls = [];
  const role = { company: 'Northstar Labs', role: 'Product Designer', url: 'https://example.test/job', relevance: 4 };
  const fixture = {
    '/profile': { profile: { candidate: { full_name: 'Jamie Example' } } },
    '/applications': { applications: [], pending: [role], discover: [] },
    '/portals': { portals: { tracked_companies: [{ name: role.company }], queries: [] } },
    '/scan/status': { running: false },
  };
  let agents = ['codex', 'claude'];
  await page.route('**/api/v1/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.slice('/api/v1'.length);
    if (path === '/terminal/agents') return route.fulfill({ json: { agents } });
    if (path === '/terminal/models') {
      const models = url.searchParams.get('agent') === 'codex' ? [longModel] : [];
      return route.fulfill({ json: { models } });
    }
    if (path === '/terminal/run') {
      calls.push(route.request().postDataJSON());
      return route.fulfill({ json: { ok: true, output: 'Reply from the test route.' } });
    }
    return route.fulfill({ json: fixture[path] || {} });
  });
  await page.evaluate(() => {
    sessionStorage.setItem('catabull-onboarding-bypass', '1');
    localStorage.setItem('catabull-terminal-view', 'raw');
    localStorage.setItem('catabull-contextual-scoring', '0');
    const id = 'fixture-conversation';
    localStorage.setItem('catabull-chat-current-session-record', id);
    localStorage.setItem('catabull-chat-session-records', JSON.stringify([{
      id, title: 'Review a portfolio', agent: 'codex', model: '', updatedAt: Date.now(),
      messages: [
        { role: 'user', text: 'Can you help me tailor my portfolio for this role?' },
        { role: 'assistant', agent: 'codex', text: 'Start with a project that shows how you tested a design decision.' },
      ],
    }]));
  });
  return { calls, disableAgents: () => { agents = []; } };
}


// Accumulate translucent fills over their ancestors and apply element
// opacity to both the text and the fill. The fixture uses flat colors.
async function readContrast(locator) {
  return locator.evaluate(async el => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const color = value => {
      const [r, g, b, alpha = 1] = value.match(/[\d.]+/g).map(Number);
      return [r, g, b, alpha];
    };
    const mix = (overlay, backdrop, alpha = overlay[3]) =>
      backdrop.map((channel, i) => overlay[i] * alpha + channel * (1 - alpha));
    const layers = [];
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      layers.unshift(color(getComputedStyle(parent).backgroundColor));
    }
    const backdrop = layers.reduce((base, layer) => mix(layer, base), [255, 255, 255]);
    const style = getComputedStyle(el);
    const fill = mix(color(style.backgroundColor), backdrop);
    const ink = mix(color(style.color), fill);
    const luminance = rgb => rgb.reduce((sum, value, i) => {
      const channel = value / 255;
      return sum + [0.2126, 0.7152, 0.0722][i] *
        (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4);
    }, 0);
    const a = luminance(mix(ink, backdrop, Number(style.opacity)));
    const b = luminance(mix(fill, backdrop, Number(style.opacity)));
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
}

async function checkButton(page, theme, name, { icon = false } = {}) {
  const button = page.getByRole('button', { name: new RegExp('^(?:[+✦]\\s*)?' + name + '$') });
  await button.waitFor();
  await page.mouse.move(1, 1);
  const normal = await readContrast(button);
  await button.hover();
  const hover = await readContrast(button);
  const result = theme + ' ' + name + ' contrast (normal ' + normal.toFixed(2) + ', hover ' + hover.toFixed(2) + ')';
  (await button.isEnabled() && await button.evaluate(el => el.matches(':hover')) && normal >= 4.5 && hover >= 4.5 ? ok : bad)(result);
  if (icon && theme === 'light') {
    const usesIcon = await button.locator('svg[aria-hidden="true"]').evaluateAll(icons =>
      icons.some(svg => svg.getBoundingClientRect().width > 0 &&
        svg.querySelector('path, line, polyline, rect, circle') &&
        (svg.getAttribute('stroke') === 'currentColor' || svg.getAttribute('fill') === 'currentColor')));
    (usesIcon ? ok : bad)(name + ' has a visible SVG that supplements its accessible name');
  }
}

async function checkRailGeometry(page, label) {
  const result = await page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const rail = box('#terminal-drawer');
    const composer = box('#chat-composer');
    const input = box('#chat-composer-input');
    const agent = box('#agent-select');
    const model = box('#chat-model');
    const firstMessage = box('#chat-messages article');
    const controlBounds = ['#chat-composer-input', '#chat-model', '#agent-select', '#chat-skills', '#chat-composer-send']
      .every(selector => box(selector).left >= rail.left && box(selector).right <= rail.right + 1);
    const noSpill = ['#terminal-drawer', '#chat-pane', '#chat-composer'].every(selector => {
      const el = document.querySelector(selector);
      return el.scrollWidth <= el.clientWidth + 1;
    });
    return {
      width: rail.width, header: box('.terminal-drawer-header').height,
      inset: firstMessage.top - rail.top, composer: Math.round(composer.height),
      pickerGap: Math.round(agent.top - input.bottom), pickerAlignment: Math.abs(agent.top - model.top),
      bounded: controlBounds && noSpill && rail.right <= innerWidth + 1 && Math.abs(innerHeight - rail.bottom) <= 1,
    };
  });
  (result.header <= 48 && result.inset <= 60 && result.composer <= 175 && result.pickerGap >= 0 &&
    result.pickerGap <= 12 && result.pickerAlignment <= 2 && result.bounded ? ok : bad)(
    label + ' rail geometry ' + JSON.stringify(result));
}


async function checkSeededDashboard(page, fixture) {
  page.setDefaultTimeout(5000);
  const agent = page.getByRole('combobox', { name: 'Agent', exact: true });
  const model = page.getByRole('combobox', { name: 'Model', exact: true });
  const custom = page.getByRole('textbox', { name: 'Custom model ID' });
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  const history = page.getByRole('button', { name: 'Previous sessions' });
  const entry = page.getByRole('button', { name: /Review a portfolio/ });
  const openRail = page.locator('#terminal-toggle');
  const rail = page.locator('#terminal-drawer');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const draft = 'Draft for this conversation';
  const screenshotDir = process.env.CATABULL_SMOKE_SCREENSHOT_DIR;
  const screenshot = async name => {
    if (screenshotDir) await page.screenshot({ path: join(screenshotDir, name + '.png') });
  };

  await model.selectOption(longModel);
  await page.getByRole('button', { name: 'Applied', exact: true }).waitFor();
  await checkRailGeometry(page, '1440×900 desktop');
  const reply = page.locator('#chat-messages .assistant p').first();
  (await readContrast(reply) >= 4.5 ? ok : bad)('assistant reply is readable on the light-mode rail');
  await screenshot('desktop-light-1440x900');
  const more = page.getByTitle('More actions');
  await more.press('Enter');
  const editRole = page.getByRole('button', { name: 'Edit role', exact: true });
  await editRole.waitFor();
  const menuBounds = await editRole.boundingBox();
  (menuBounds.x >= 0 && menuBounds.x + menuBounds.width < 1440 ? ok : bad)(
    'pending role overflow opens within the viewport');
  await more.press('Enter');
  const grip = await page.locator('#terminal-resize-handle').boundingBox();
  const before = await rail.boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 90, grip.y + grip.height / 2);
  await page.mouse.up();
  const after = await rail.boundingBox();
  (after.width < before.width && after.width >= 280 ? ok : bad)('drag resizes the docked rail to ' + after.width + ' px');
  await checkRailGeometry(page, 'resized desktop');

  for (const theme of ['light', 'dark']) {
    if (await page.locator('html').getAttribute('data-theme') !== theme) await page.locator('#theme-toggle').click();
    await page.locator('[data-view="pipeline"]').click();
    await checkButton(page, theme, 'Applied', { icon: true });
    await page.locator('.pending-check').check();
    await checkButton(page, theme, 'Mark Applied', { icon: true });
    await page.locator('.pending-check').uncheck();
    await page.locator('[data-view="discover"]').click();
    await checkButton(page, theme, 'Search Keywords', { icon: true });
    await checkButton(page, theme, 'Quick Scan', { icon: true });
    await checkButton(page, theme, 'Deep Scan');
    await checkButton(page, theme, 'Send');
    await checkButton(page, theme, 'Skills', { icon: true });
    await page.locator('[data-view="portals"]').click();
    await checkButton(page, theme, 'Add Company', { icon: true });
  }

  await message.fill(draft);
  await page.locator('#chat-new-btn').click();
  (await message.inputValue() === '' ? ok : bad)('New chat starts with an empty draft');
  await history.press('Enter');
  await entry.waitFor();
  await page.keyboard.press('Escape');
  (await entry.isHidden() && await history.evaluate(el => el === document.activeElement) ? ok : bad)(
    'Escape closes History and returns focus to its trigger');
  if (await entry.isHidden()) await history.click();
  await entry.click();
  (await message.inputValue() === draft && await model.inputValue() === longModel ? ok : bad)(
    'History restores the draft and full catalog model ID');

  await page.locator('[data-view="pipeline"]').click();
  await page.setViewportSize({ width: 320, height: 640 });
  await rail.waitFor({ state: 'hidden' });
  (await page.evaluate(() => localStorage.getItem('catabull-terminal-open')) !== 'false' ? ok : bad)(
    'crossing the mobile breakpoint keeps the desktop preference');
  await openRail.click();
  await rail.waitFor();
  await checkRailGeometry(page, '320×640 mobile');
  await message.focus();
  await page.keyboard.press('Tab');
  const agentFocused = await agent.evaluate(el => el === document.activeElement);
  await page.keyboard.press('Tab');
  (agentFocused && await model.evaluate(el => el === document.activeElement && el.matches(':focus-visible') &&
    getComputedStyle(el).outlineStyle === 'solid') ? ok : bad)('Tab reaches Agent and Model with a visible focus ring');
  ((await model.getAttribute('title') || '').includes(longModel) ? ok : bad)(
    'the selected catalog name remains available in full');
  await screenshot('mobile-dark-320x640');
  await history.click();
  await entry.waitFor();
  const menu = await page.locator('#chat-session-menu').boundingBox();
  (menu && menu.x >= 0 && menu.x + menu.width <= 321 && menu.y >= 0 && menu.y + menu.height <= 641 ? ok : bad)(
    'History stays inside the mobile viewport with a long model ID');
  await page.keyboard.press('Escape');
  await message.fill('Example');
  await page.locator('#chat-skills').click();
  const skill = page.getByRole('option', { name: /catabull interview-prep/ });
  await skill.waitFor();
  const popover = await page.locator('#chat-command-suggestions').boundingBox();
  (popover && popover.x >= 0 && popover.x + popover.width <= 321 && popover.y >= 0 && popover.y + popover.height <= 641 ? ok : bad)(
    'Skills stays inside the mobile viewport');
  await skill.click();
  (await message.inputValue() === '/catabull interview-prep Example' && fixture.calls.length === 0 ? ok : bad)(
    'Skills inserts into the draft without submitting');

  await agent.selectOption('claude');
  (await model.inputValue() === '' && await model.locator('option').count() === 2 ? ok : bad)(
    'a provider with no catalog offers CLI default and custom entry');
  await model.selectOption('*');
  (await custom.evaluate(el => el === document.activeElement) ? ok : bad)('custom entry receives focus');
  await message.fill('Fixture prompt');
  await custom.fill(customModel);
  await custom.press('Home');
  await screenshot('mobile-dark-custom-model-320x640');
  await custom.fill('--invalid');
  await send.click();
  (await custom.evaluate(el => !el.validity.valid) && fixture.calls.length === 0 && await message.inputValue() === 'Fixture prompt' ? ok : bad)(
    'invalid custom model blocks the request and retains the prompt');
  await custom.fill(customModel);
  const customBounds = await custom.boundingBox();
  (customBounds.x >= 0 && customBounds.x + customBounds.width <= 320 ? ok : bad)(
    'custom ID entry stays within the mobile rail');
  await send.click();
  await page.getByText('Reply from the test route.', { exact: true }).waitFor();
  const [{ agent: sentAgent, model: sentModel, prompt } = {}] = fixture.calls;
  (fixture.calls.length === 1 && sentAgent === 'claude' && sentModel === customModel && prompt === 'Fixture prompt' ? ok : bad)(
    'browser sent the exact agent, custom ID and prompt to the mocked terminal route');

  await page.reload();
  await rail.waitFor({ state: 'hidden' });
  await openRail.click();
  (await agent.inputValue() === 'claude' && await model.inputValue() === customModel ? ok : bad)(
    'reopened mobile rail restores the agent and custom ID');
  await page.getByRole('button', { name: 'Close chat' }).click();
  await rail.waitFor({ state: 'hidden' });
  fixture.disableAgents();
  await page.reload();
  await openRail.click();
  (await agent.isDisabled() && await model.isDisabled() &&
    await agent.locator('option:checked').textContent() === 'No agent found' ? ok : bad)(
    'no installed agents leaves both selectors disabled');
}

console.log(`\n🌐 frontend smoke test (port ${PORT})\n`);

const server = spawn(process.execPath, ['start.mjs'], {
  env: { ...process.env, PORT: String(PORT), CI: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});

// Stream server output to stdout so a failure is debuggable from the
// CI log. Prefix each line so it's obvious which side it came from.
server.stdout.on('data', (chunk) => process.stdout.write('[server] ' + chunk));
server.stderr.on('data', (chunk) => process.stderr.write('[server!] ' + chunk));

const cleanup = async (code) => {
  try { server.kill('SIGTERM'); } catch {}
  await new Promise(resolve => setTimeout(resolve, 500));
  try { server.kill('SIGKILL'); } catch {}
  process.exit(code);
};
process.on('SIGINT', () => cleanup(130));

try {
  await waitForBoot(server, PORT, BOOT_DEADLINE_MS);
  ok(`server up on :${PORT}`);
} catch (err) {
  bad(`server failed to boot: ${err.message}`);
  await cleanup(1);
}

let browser;
try {
  browser = await chromium.launch();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // Initial nav + settle.
  const response = await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  if (response?.status() !== 200) throw new Error(`expected HTTP 200, got ${response?.status() ?? 'no response'}`);
  await page.waitForTimeout(PAGE_SETTLE_MS);

  // Either the onboarding container or the dashboard container should
  // end up visible. Either path proves the JS module graph executed.
  const visibility = await page.evaluate(() => {
    const onb = document.getElementById('onboarding-container');
    const dash = document.getElementById('dashboard-container');
    const css = (el) => el ? getComputedStyle(el).display : 'missing';
    return { onboarding: css(onb), dashboard: css(dash) };
  });
  const oneVisible = visibility.onboarding !== 'none' || visibility.dashboard !== 'none';
  if (oneVisible) {
    ok(`a container rendered (onboarding=${visibility.onboarding}, dashboard=${visibility.dashboard})`);
  } else {
    bad(`neither container rendered: ${JSON.stringify(visibility)}`);
  }

  // Verify the Ink & Iris design tokens in both modes without changing the
  // app's persisted theme preference. Font binaries are supplied separately.
  const design = await page.evaluate(() => {
    const root = document.documentElement;
    const read = (name) => getComputedStyle(root).getPropertyValue(name).trim();
    const light = { base: read('--base'), primary: read('--primary'), display: read('--font-display') };
    root.dataset.theme = 'light';
    const lightMode = { base: read('--base'), text: read('--text'), primary: read('--primary'), display: read('--font-display') };
    root.dataset.theme = 'dark';
    const darkMode = { base: read('--base'), text: read('--text'), primary: read('--primary'), accent: read('--primary-soft') };
    root.removeAttribute('data-theme');
    return { initial: light, light: lightMode, dark: darkMode };
  });
  if (design.dark.accent === '#C8B6FF') ok('lavender accent on navy');
  else bad('expected lavender accent');
  if (design.light.base === '#F8F5ED' && design.light.primary === '#294BDE' && design.light.display.includes('Fraunces')) {
    ok('light theme uses ivory, cobalt, and Fraunces tokens');
  } else {
    bad(`light theme tokens incorrect: ${JSON.stringify(design.light)}`);
  }
  if (design.dark.base === '#102342' && design.dark.primary === '#294BDE') {
    ok('dark theme retains navy canvas and cobalt actions');
  } else {
    bad(`dark theme tokens incorrect: ${JSON.stringify(design.dark)}`);
  }

  // Module dependencies must be on `window` for the app to function —
  // both marked (Markdown parsing) and DOMPurify (Markdown sanitization).
  // If either is undefined, the index.html lost its <script> tag or the
  // vendor file failed to ship.
  const hasMarked = await page.evaluate(() => typeof marked !== 'undefined');
  const hasPurify = await page.evaluate(() => typeof DOMPurify !== 'undefined');
  if (hasMarked)  ok('marked loaded'); else bad('marked NOT loaded');
  if (hasPurify)  ok('DOMPurify loaded'); else bad('DOMPurify NOT loaded');

  // The isolated server supplies assets and the initial onboarding page.
  // All API calls after the fixture is loaded are intercepted in Chromium.
  const fixture = await seedDashboard(page);
  await page.reload();
  await page.waitForSelector('#chat-skills', { timeout: 10_000 });
  if (await page.locator('#terminal, #terminal-view-raw, script[src*=xterm]').count()) bad('raw terminal still mounted');
  else ok('chat-only rail ignores saved terminal mode');
  await checkSeededDashboard(page, fixture);

  if (consoleErrors.length === 0) {
    ok('no console errors');
  } else {
    bad(`console errors: ${consoleErrors.length}`);
    for (const e of consoleErrors) console.log('       •', e);
  }

  if (pageErrors.length === 0) {
    ok('no uncaught page errors');
  } else {
    bad(`uncaught page errors: ${pageErrors.length}`);
    for (const e of pageErrors) console.log('       •', e);
  }

  await browser.close();
} catch (err) {
  bad(`smoke test crashed: ${err.message}`);
  try { await browser?.close(); } catch {}
}

console.log(`\n${'='.repeat(50)}`);
console.log(`📊 ${pass} passed, ${fail} failed`);
await cleanup(fail > 0 ? 1 : 0);
