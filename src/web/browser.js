// Opens a web page in a real (headless) browser, for pages that fill
// themselves in with JavaScript.
//
// Many makers' verification pages arrive empty and fetch their answer after
// loading. Abbott's QR opens abbott.psverify.com, whose HTML says only
// "Verification in process…"; a script then asks the server and writes
// "This Product is GENUINE", the batch and the dates into the page. A plain
// fetch (link.js) never sees that, so for those pages the agent opens them the
// way a phone would.
//
// It uses the Chrome or Edge already installed (puppeteer-core downloads
// nothing). Set CHROME_PATH to choose one. With no browser, this is skipped.
//
// The link is a stranger's, like in link.js: every request the page makes is
// checked, and any to this machine or a private network is refused.

import dns from 'node:dns/promises';
import fs from 'node:fs';

import puppeteer from 'puppeteer-core';

import { isPrivate, pageText } from './link.js';

const TIMEOUT_MS = 15000;
const PLACES = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export const browserPath = (env = process.env) => env.CHROME_PATH || PLACES.find((p) => fs.existsSync(p)) || null;

// One browser for the whole server, started on first use.
let started = null;
function browser() {
  const path = browserPath();
  if (!path) return Promise.reject(new Error('no Chrome or Edge on this server'));
  started ??= puppeteer.launch({ executablePath: path, headless: true, args: ['--no-first-run', '--disable-extensions'] })
    .catch((err) => { started = null; throw err; });
  return started;
}

// May the page load this address? Web addresses on standard ports, never private ones.
async function allowed(address) {
  const url = new URL(address);
  if (url.protocol === 'data:') return true; // images inlined in the page
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  if (url.port && !['80', '443'].includes(url.port)) return false;
  const found = await dns.lookup(url.hostname.replace(/^\[|\]$/g, ''), { all: true }).catch(() => []);
  return found.length > 0 && !found.some((a) => isPrivate(a.address));
}

// Open the page, let its scripts run, do `act` on it (nothing, by default),
// and return what it then shows: { url, html, text }.
async function visit(address, act = async () => {}) {
  if (!(await allowed(address))) throw new Error('refusing to open this link');
  const page = await (await browser()).newPage();
  try {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      // Pictures, fonts and video are not needed to read the page.
      if (['image', 'media', 'font'].includes(req.resourceType())) return req.abort();
      allowed(req.url()).then((ok) => (ok ? req.continue() : req.abort())).catch(() => req.abort());
    });
    // Wait until the page has stopped asking for things: by then its answer is in.
    await page.goto(address, { waitUntil: 'networkidle0', timeout: TIMEOUT_MS }).catch((err) => {
      if (err.name !== 'TimeoutError') throw err; // a slow page still shows what it has
    });
    await act(page);
    const html = await page.content();
    return { url: page.url(), html, text: pageText(html) };
  } finally {
    await page.close().catch(() => {});
  }
}

export const renderPage = (address) => visit(address);

// A box where a batch number or code goes, and the button that submits it.
const BOX = /batch|lot|code|serial|verif|authentic|search/i;
const BUTTON = /verif|check|search|submit|authentic|find|go/i;
const settled = (page) => page.waitForNetworkIdle({ idleTime: 500, timeout: 8000 }).catch(() => {});

// Many makers have a "type your batch number" box instead of a list. Type
// `text` into that box, submit it, and return what the page shows afterwards.
export const typeIntoPage = (address, text) => visit(address, async (page) => {
  const boxes = [];
  for (const input of await page.$$('input[type="text"], input[type="search"], input:not([type]), textarea')) {
    if (await input.isVisible()) boxes.push({ input, about: await input.evaluate((el) => `${el.name} ${el.id} ${el.placeholder} ${el.getAttribute('aria-label') ?? ''}`) });
  }
  // The box that says it is for a batch or code, or else the first one on the page.
  const box = (boxes.find((b) => BOX.test(b.about)) ?? boxes[0])?.input;
  if (!box) throw new Error('this page has no box to type in');

  const words = () => page.evaluate(() => document.body.innerText);
  const before = await words();
  await box.type(text);
  await box.press('Enter');
  await settled(page);
  if ((await words()) !== before) return; // the page answered

  // Enter did nothing: press the page's verify or search button instead.
  for (const button of await page.$$('button, input[type="submit"], input[type="button"], a.btn')) {
    const label = await button.evaluate((el) => `${el.innerText ?? ''} ${el.value ?? ''}`);
    if (BUTTON.test(label) && (await button.isVisible())) {
      await button.click();
      await settled(page);
      return;
    }
  }
});

export async function closeBrowser() {
  if (started) await (await started).close().catch(() => {});
  started = null;
}
