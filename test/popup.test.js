// Drives the real extension in Chromium against a local site.
import { after, before, beforeEach, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium } from 'playwright';

const extension = path.resolve(import.meta.dirname, '../extension');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'llmstxt-'));
const coverage = [];
const hits = [];
let server, origin, context, popupUrl, popup, pageErrors;

const html = (title, description = '') => `<html><head><title>${title}</title>
  <meta name="description" content="${description}"><style>x{}</style></head>
  <body><h1>${title}</h1><p><a href="/b">Next</a></p><img src="/i.png" alt="Pic">
  <pre><code class="language-js">const a = 1;</code></pre></body></html>`;
const urlset = (...locs) => `<urlset>${locs.map(l => `<url><loc>${l}</loc></url>`).join('')}</urlset>`;

const routes = {
  '/': () => html('Home', 'A test site.'),
  '/b': () => html('Page B'),
  '/sitemap.xml': () => urlset('/nested.xml', '/', '/broken'),
  '/nested.xml': () => urlset('/b', '/sitemap.xml'),
  '/empty.xml': () => urlset(),
  '/bad-page.xml': () => urlset('/', 'http://localhost:1/%3Cimg%20src=x%3E', '/b'),
  '/one.xml': () => urlset('/b'),
  '/index.xml': () => `<sitemapindex>${['/gone.xml', '/map?page=1', '/zipped.xml.gz', '/index.xml']
    .map(l => `<sitemap><loc>${l}</loc></sitemap>`).join('')}</sitemapindex>`,
  '/map?page=1': () => urlset('<![CDATA[/b]]>'),
  '/zipped.xml.gz': () => zlib.gzipSync(urlset('/')),
  '/odd.xml': () => urlset('/list?a=1&amp;b=2', '/list?a=2', '/b', '/b', 'mailto:a@b.c', '/missing', '/file.pdf', '/latin', '/unknown-charset', '/moved', '/meta'),
  '/two-gone.xml': () => urlset('/gone.xml', '/gone2.xml', '/b'),
  '/meta': () => Buffer.from('<meta charset="iso-8859-1"><base href="http://["><title>Ol\xe9</title><a href="x">X</a>', 'latin1'),
  '/list?a=1&b=2': () => html('List\n  [one]'),
  '/list?a=2': () => html(''),
  '/file.pdf': () => '%PDF-1',
  '/latin': () => Buffer.from(html('Caf\xe9'), 'latin1'),
  '/unknown-charset': () => html('Plain'),
  '/deep/page/': () => '<title>Deep</title><a href="next">Next</a>',
  '/markup': () => `<html><head><title>Markup</title><base href="/base/"></head><body>
    <p>Read the <a href="docs_(v2)">docs</a> <b>now</b> please. <a name="x">Anchor</a> <a href="http://[bad">Broken</a></p>
    <a href="card"><h3>Card</h3><p>Text</p></a>
    <p>Icon: <a href="icon" aria-label="Home"><svg></svg></a><a href="none"><svg></svg></a> <a href="tip" title="Tip"><svg></svg></a> <a href="t" title="Hidden">Shown</a></p>
    <p>Pic: <img src="p.png" alt="A\n pic"><img alt="no source"></p>
    <pre><code class="language-c++">if x:\n    y  = 1\n\`\`\`\n</code></pre>
    <pre>a_b<br>c</pre>
    <script type="application/ld+json">{"a": 1}</script><script>no()</script></body></html>`
};

before(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/broken') return req.socket.destroy();
    if (req.url === '/moved') return res.writeHead(302, { location: '/deep/page/' }).end();
    hits.push(req.url);
    const body = routes[req.url];
    const type = { '/file.pdf': 'application/pdf', '/latin': 'text/html; charset=iso-8859-1', '/unknown-charset': 'text/html; charset=nope' }[req.url];
    if (req.url === '/meta') return res.end(body());   // no Content-Type header
    res.writeHead(body ? 200 : 404, { 'content-type': type ?? (req.url.endsWith('.xml') ? 'text/xml' : 'text/html; charset=utf-8') });
    res.end(body?.());
  });
  await new Promise(resolve => server.listen(0, resolve));
  origin = `http://localhost:${server.address().port}`;
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  // Chrome derives an unpacked extension's id from its path.
  const id = crypto.createHash('sha256').update(extension).digest('hex').slice(0, 32)
    .replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)));
  popupUrl = `chrome-extension://${id}/popup.html`;
  await (await context.newPage()).goto(origin);
});

after(async () => {
  await context?.close();
  server?.close();
  fs.rmSync(profile, { recursive: true, force: true });
  reportCoverage();
});

async function openPopup(activeTab) {
  popup = await context.newPage();
  pageErrors = [];
  popup.on('pageerror', err => pageErrors.push(err.message));
  await popup.coverage.startJSCoverage();
  await popup.addInitScript(activeTab => {
    // The popup is a tab here, so point "the active tab" at the test site instead.
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = (_, callback) => {
      const tabs = activeTab
        ? Promise.resolve([activeTab])
        : query({}).then(all => all.filter(t => t.url?.startsWith('http://localhost')));
      return callback ? void tabs.then(callback) : tabs;
    };
    chrome.downloads.download = async ({ url, filename }) => {
      const zip = await JSZip.loadAsync(await (await fetch(url)).blob());
      const files = {};
      for (const f of Object.values(zip.files)) if (!f.dir) files[f.name] = await f.async('string');
      window.downloaded = { filename, files };
    };
    // Retry back-off would take 30s.
    const realTimeout = window.setTimeout;
    window.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms / 20, ...args);
  }, activeTab);
  await popup.goto(popupUrl);
}

beforeEach(() => openPopup());
afterEach(async () => {
  coverage.push(...await popup.coverage.stopJSCoverage());
  await popup.close();
  assert.deepEqual(pageErrors, []);
});

const text = selector => popup.locator(selector).innerText();
const phase = name => popup.waitForSelector(`#sitemap[data-phase="${name}"]`);
const scan = async url => {
  await popup.fill('#sitemap-url', url);
  await popup.press('#sitemap-url', 'Enter');
};

test('scans nested sitemaps into a ZIP and reports pages that failed', async () => {
  assert.equal(await popup.inputValue('#sitemap-url'), `${origin}/sitemap.xml`);
  assert.equal(await text('#zip-name'), 'localhost.zip');
  assert.equal(await popup.isVisible('#run'), false);

  await popup.click('#start-btn');
  await phase('done');
  const { filename, files } = await popup.evaluate(() => window.downloaded);
  assert.equal(filename, 'localhost.zip');
  assert.deepEqual(Object.keys(files).sort(), ['llms.txt', 'pages/b-llms.txt', 'pages/home-llms.txt']);
  assert.equal(files['llms.txt'],
    `# Page B\n\n## Pages\n\n* [Page B](${origin}/b)\n\n* [Home](${origin}/)`);
  assert.match(files['pages/home-llms.txt'], /^# Home\n\n> A test site\./);
  assert.match(files['pages/home-llms.txt'], new RegExp(`\\[Next\\]\\(${origin}/b\\)`));
  assert.match(files['pages/home-llms.txt'], /```js\nconst a = 1;\n```/);

  assert.equal(await text('#status-count'), '3 of 3');
  assert.match(await text('#status-note'), /2 pages converted\. 1 page couldn’t be converted/);
  assert.equal(await popup.getAttribute('#progress-container', 'aria-valuenow'), '100');
  assert.equal(await popup.locator('.log-entry.error').count(), 3);   // two retries, then the failure
  assert.equal(await popup.isEnabled('#start-btn'), true);
});

test('a clean scan says what to do next', async () => {
  await scan(`${origin}/one.xml`);
  await phase('done');
  assert.match(await text('#status-note'), /^1 page converted\. Upload/);
});

test('locks the form while a scan runs', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await popup.route('**/one.xml', async route => { await held; await route.continue(); });
  await scan(`${origin}/one.xml`);
  await phase('running');
  assert.equal(await popup.isDisabled('#start-btn'), true);
  assert.equal(await popup.isDisabled('#sitemap-url'), true);
  assert.equal(await popup.isVisible('#warning'), true);
  release();
  await phase('done');
  assert.equal(await popup.isVisible('#warning'), false);
});

test('asks for a URL when the field is empty, then clears the error', async () => {
  await scan('');
  assert.equal(await popup.getAttribute('#sitemap-url', 'aria-invalid'), 'true');
  assert.match(await text('#sitemap-hint'), /Enter your sitemap’s URL/);
  assert.equal(await text('#zip-name'), 'example.com.zip');
  await popup.fill('#sitemap-url', origin);
  assert.equal(await popup.getAttribute('#sitemap-url', 'aria-invalid'), 'false');
});

test('explains an unreadable sitemap', async () => {
  await scan(`${origin}/missing.xml`);
  await phase('failed');
  assert.equal(await text('#status-title'), 'Couldn’t read that sitemap');
  assert.equal(await text('#start-btn'), 'Try again');
});

test('waits and retries when the site limits requests', async () => {
  let calls = 0;
  await popup.route('**/one.xml', route => calls++
    ? route.continue()
    : route.fulfill({ status: 429, headers: { 'Retry-After': '1' } }));
  await scan(`${origin}/one.xml`);
  await phase('done');
  assert.match(await text('#log'), /HTTP 429.*retrying in 1s/);
});

const download = async () => {
  await phase('done');
  return popup.evaluate(() => window.downloaded.files);
};

test('reads indexes, CDATA and .gz sitemaps, and survives a missing one', async () => {
  await scan(`${origin}/index.xml`);
  assert.deepEqual(Object.keys(await download()).sort(), ['llms.txt', 'pages/b-llms.txt', 'pages/home-llms.txt']);
  assert.equal(await text('#status-note'),
    '2 pages converted. 1 nested sitemap couldn’t be read; see the red lines below.');
});

test('counts every nested sitemap it could not read', async () => {
  await scan(`${origin}/two-gone.xml`);
  await phase('done');
  assert.match(await text('#status-note'), /2 nested sitemaps couldn’t be read/);
});

test('handles awkward sitemap entries and pages', async () => {
  hits.length = 0;
  await scan(`${origin}/odd.xml`);
  const files = await download();
  assert.deepEqual(Object.keys(files).sort(), ['llms.txt', 'pages/b-llms.txt', 'pages/latin-llms.txt',
    'pages/list-2-llms.txt', 'pages/list-llms.txt', 'pages/meta-llms.txt', 'pages/moved-llms.txt', 'pages/unknown-charset-llms.txt']);
  assert.match(files['pages/latin-llms.txt'], /^# Café/);
  assert.match(files['pages/meta-llms.txt'], new RegExp(`^# Olé\\n\\n\\[X\\]\\(${origin}/x\\)`));
  assert.match(files['pages/moved-llms.txt'], new RegExp(`\\[Next\\]\\(${origin}/deep/page/next\\)`));
  assert.match(files['llms.txt'], /^# List \[one\]\n/);
  assert.ok(files['llms.txt'].includes(`* [List \\[one\\]](${origin}/list?a=1&b=2)`));
  assert.ok(files['llms.txt'].includes(`* [/list](${origin}/list?a=2)`));
  const log = await text('#log');
  assert.match(log, /Skipping mailto:a@b\.c/);
  assert.match(log, /missing: HTTP 404/);
  assert.match(log, /file\.pdf: Not a web page \(application\/pdf\)/);
  assert.equal(hits.length, new Set(hits).size, 'every address is requested once');
});

test('does not carry pages over from an earlier scan', async () => {
  await scan(`${origin}/index.xml`);
  await download();
  await popup.evaluate(() => { delete window.downloaded; });
  await scan(`${origin}/one.xml`);
  await popup.waitForFunction(() => window.downloaded);
  assert.deepEqual(Object.keys(await download()).sort(), ['llms.txt', 'pages/b-llms.txt']);
});

test('accepts an address without https and rejects other kinds', async () => {
  await popup.route('https://example.com/sitemap.xml', route => route.fulfill({ body: urlset(`${origin}/b`) }));
  await scan('example.com/sitemap.xml');
  await download();
  assert.equal(await popup.evaluate(() => window.downloaded.filename), 'example.com.zip');
  await scan('ftp://example.com/sitemap.xml');
  assert.match(await text('#sitemap-hint'), /That isn’t a web address/);
});

test('reports a download Chrome refuses', async () => {
  await popup.evaluate(() => { chrome.downloads.download = () => Promise.reject(new Error('blocked')); });
  await scan(`${origin}/one.xml`);
  await phase('failed');
  assert.match(await text('#log'), /blocked/);
});

test('keeps text, links and code intact', async t => {
  const site = context.pages().find(page => page.url().startsWith(origin));
  t.after(() => site.goto(origin));
  await site.goto(`${origin}/markup`);
  await popup.click('#tab-url');
  await popup.click('#convert-current-btn');
  await popup.waitForSelector('#copy-current-btn');
  assert.equal(await popup.textContent('#url-md'), `# Markup

Read the [docs](${origin}/base/docs_%28v2%29) **now** please. Anchor Broken

[Card Text](${origin}/base/card)

Icon: [Home](${origin}/base/icon) [Tip](${origin}/base/tip) [Shown](${origin}/base/t)

Pic: ![A pic](${origin}/base/p.png)

\`\`\`\`c++
if x:
    y  = 1
\`\`\`
\`\`\`\`

\`\`\`
a_b
c
\`\`\`

\`\`\`application/ld+json
{"a": 1}
\`\`\`

Human readable version: ${origin}/markup`);
});

test('explains a sitemap with no pages', async () => {
  await scan(`${origin}/empty.xml`);
  await phase('failed');
  assert.equal(await text('#status-title'), 'No pages found in this sitemap');
  assert.ok(await popup.evaluate(() => window.downloaded));
});

test('explains a scan that stops while building the ZIP', async () => {
  await popup.evaluate(() => { JSZip.prototype.generateAsync = () => Promise.reject(new Error('disk full')); });
  await scan(`${origin}/one.xml`);
  await phase('failed');
  assert.equal(await text('#status-title'), 'The scan stopped early');
  assert.match(await text('#log'), /disk full/);
});

test('counts a page that breaks during conversion, and logs URLs as text', async () => {
  await popup.evaluate(() => {
    const turndown = TurndownService.prototype.turndown;
    TurndownService.prototype.turndown = function (body) {
      if (body.textContent.includes('Page B')) throw new Error('<img src=x>');
      return turndown.call(this, body);
    };
  });
  await scan(`${origin}/bad-page.xml`);
  await phase('done');
  assert.match(await text('#status-note'), /1 page converted\. 2 pages couldn’t/);
  assert.match(await text('#log'), /<img src=x>/);
  assert.equal(await popup.locator('#log img').count(), 0);
});

test('converts the current page and copies it', async () => {
  await popup.click('#tab-url');
  assert.equal(await text('#page-title'), 'Home');
  assert.equal(await text('#page-url'), `${origin}/`);
  assert.equal(await popup.isVisible('#copy-current-btn'), false);
  await popup.click('#convert-current-btn');
  await popup.waitForSelector('#copy-current-btn');
  const markdown = await popup.textContent('#url-md');
  assert.match(markdown, /^# Home\n\n> A test site\./);
  assert.ok(markdown.endsWith(`Human readable version: ${origin}/`));
  assert.equal(await text('#md-size'), `${markdown.length} characters`);

  await popup.click('#copy-current-btn');
  await popup.waitForSelector('#copy-current-btn.copied');
  assert.equal(await popup.evaluate(() => navigator.clipboard.readText()), markdown);
  await popup.waitForSelector('#copy-current-btn:not(.copied)');
  assert.equal(await text('#copy-current-btn'), 'Copy Markdown');
});

test('shows an error for a page Chrome will not let it read', async () => {
  await popup.evaluate(() => { chrome.scripting.executeScript = () => Promise.reject(new Error('Cannot access page')); });
  await popup.click('#tab-url');
  await popup.click('#convert-current-btn');
  await popup.waitForSelector('#output.failed');
  assert.equal(await popup.textContent('#url-md'), 'Error: Cannot access page');
  assert.equal(await popup.isVisible('#copy-current-btn'), false);
});

test('copies each embed snippet, and says so when copying fails', async () => {
  await popup.click('#tab-embed');
  const buttons = popup.locator('[data-copy]');
  assert.equal(await buttons.count(), 4);
  for (let i = 0; i < 4; i++) {
    await buttons.nth(i).click();
    await popup.waitForSelector(`.snippet >> nth=${i} >> .copied`);
    assert.equal(await popup.evaluate(() => navigator.clipboard.readText()),
      await popup.locator('.snippet code').nth(i).textContent());
  }
  await popup.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new Error('denied'));
    window.labels = [];
    new MutationObserver(records => records.forEach(r => window.labels.push(r.target.textContent)))
      .observe(document.querySelector('[data-copy] .btn-label'), { childList: true });
  });
  await buttons.first().click();
  await popup.waitForFunction(() => window.labels.at(-1) === 'Copy');
  assert.ok((await popup.evaluate(() => window.labels)).includes('Failed to copy'));
});

test('links llms.txt as describedby and a page as alternate', async () => {
  const links = await popup.locator('.snippet code').evaluateAll(codes => codes
    .map(c => new DOMParser().parseFromString(c.textContent, 'text/html').querySelector('link'))
    .filter(Boolean).map(l => [l.rel, new URL(l.href).pathname]));
  assert.deepEqual(links, [['describedby', '/llms.txt'], ['alternate', '/path/to/llms-full.txt']]);
});

test('tabs work from the keyboard', async () => {
  const selected = () => popup.getAttribute('[role=tab][aria-selected=true]', 'data-tab');
  await popup.focus('#tab-sitemap');
  for (const [key, tab] of [['ArrowRight', 'url'], ['ArrowLeft', 'sitemap'], ['ArrowLeft', 'about'],
    ['ArrowRight', 'sitemap'], ['End', 'about'], ['Home', 'sitemap'], ['x', 'sitemap']]) {
    await popup.keyboard.press(key);
    assert.equal(await selected(), tab);
    assert.equal(await popup.isVisible(`#${tab}`), true);
  }
});

test('shows the version from the manifest', async () => {
  const { version } = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json')));
  await popup.click('#tab-about');
  assert.equal(await text('#version'), `Version ${version}`);
});

test('leaves the sitemap empty on pages that are not websites', async () => {
  for (const tab of [{ id: 1, url: 'chrome://settings/' }, { id: 1 }]) {
    coverage.push(...await popup.coverage.stopJSCoverage());
    await popup.close();
    await openPopup(tab);
    assert.equal(await popup.inputValue('#sitemap-url'), '');
    assert.match(await text('#sitemap-hint'), /Usually found at/);
    assert.equal(await popup.textContent('#page-title'), 'Current tab');
  }
});

// Lists the popup.js lines that no test ran.
function reportCoverage() {
  const runs = coverage.filter(c => c.url.endsWith('/popup.js'));
  if (!runs.length) return;
  const source = runs[0].source;
  const hit = new Uint8Array(source.length);
  for (const run of runs) {
    const local = new Uint8Array(source.length).fill(1);
    const ranges = run.functions.flatMap(f => f.ranges)
      .sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
    for (const r of ranges) local.fill(r.count ? 1 : 0, r.startOffset, r.endOffset);
    local.forEach((v, i) => { hit[i] |= v; });
  }
  let offset = 0;
  const missed = [];
  const lines = source.split('\n');
  lines.forEach((line, i) => {
    if (/\w/.test(line) && [...line].some((c, j) => /\w/.test(c) && !hit[offset + j])) missed.push(i + 1);
    offset += line.length + 1;
  });
  console.log(`popup.js: ${lines.length - missed.length}/${lines.length} lines covered; missed: ${missed.join(', ') || 'none'}`);
}
