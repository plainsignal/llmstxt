// popup.js
document.addEventListener('DOMContentLoaded', () => {
  // log types that get an icon; plain progress lines stay quiet
  const LOG_ICONS = { success: 'check', error: 'alert' };

  const warningEl = document.getElementById('warning');
  const spinnerEl = document.getElementById('spinner');
  const logEl = document.getElementById('log');
  const startBtn = document.getElementById('start-btn');
  const sitemapIn = document.getElementById('sitemap-url');
  const convertBtn = document.getElementById('convert-current-btn');
  const urlMdEl = document.getElementById('url-md');
  const urlSpinner = document.getElementById('url-spinner');
  const copyBtn = document.getElementById('copy-current-btn');
  const sitemapPanel = document.getElementById('sitemap');
  const scanForm = document.getElementById('scan-form');
  const hintEl = document.getElementById('sitemap-hint');
  const zipNameEl = document.getElementById('zip-name');
  const statusTitle = document.getElementById('status-title');
  const statusCount = document.getElementById('status-count');
  const statusNote = document.getElementById('status-note');
  const outputEl = document.getElementById('output');
  const mdSizeEl = document.getElementById('md-size');

  let totalCount = 0;
  let failedCount = 0;
  let failedSitemaps = 0;
  const llmsTxtEntries = []; // Array to store entries for llms.txt

  async function startScan(url) {
    const zip = new JSZip();   // a fresh one per scan, so sites never mix
    const usedNames = new Set();
    totalCount = 0;
    failedCount = 0;
    failedSitemaps = 0;
    llmsTxtEntries.length = 0; // Clear previous entries
    log('info', `Reading ${url}`);
    const urls = [...new Set(await collectUrls(url))];
    totalCount = urls.length;
    statusTitle.textContent = 'Converting pages';
    updateProgress();

    let firstPage = null;   // gives llms.txt its heading

    for (const pageUrl of urls) {
      log('info', `Converting ${pageUrl}`);
      try {
        const res = await fetchWithRetry(pageUrl, 3);
        const type = res.headers.get('Content-Type') || 'text/html';
        if (!/^\s*(text\/|application\/xhtml)/i.test(type)) throw new Error(`Not a web page (${type})`);

        // after a redirect, relative links belong to the final address
        const page = convertPage(await readText(res), pageUrl, res.url);
        firstPage ??= page;

        const { pathname } = new URL(pageUrl);
        zip.file(`pages/${uniqueName(slugify(pathname), usedNames)}-llms.txt`, page.markdown);
        const label = (page.title || pathname).replace(/[[\]\\]/g, '\\$&');
        llmsTxtEntries.push(`* [${label}](${escapeUrl(pageUrl)})`);
      } catch (err) {
        log('error', `Error processing ${pageUrl}: ${err.message}`);
        failedCount++;
      }
      updateProgress();
    }

    log('info', 'Building the ZIP');
    statusTitle.textContent = 'Building your ZIP';

    // Generate llms.txt content
    const llmsTxtContent = [
      firstPage?.title ? `# ${firstPage.title}` : '',
      firstPage?.description ? `> ${firstPage.description}` : '',
      '## Pages',
      ...llmsTxtEntries
    ].filter(Boolean).join('\n\n');

    zip.file('llms.txt', llmsTxtContent); // Add llms.txt to the root of the zip

    const blob = await zip.generateAsync({ type: 'blob' });
    const filename = `${new URL(url).hostname}.zip`;
    await chrome.downloads.download({ url: URL.createObjectURL(blob), filename });
    log('success', 'Download started');
    return filename;
  }

  // HTML → { title, description, markdown }. Links resolve against baseUrl.
  function convertPage(html, pageUrl, baseUrl = pageUrl) {
    const doc = pruneDoc(new DOMParser().parseFromString(html, 'text/html'));
    const title = normalizeWhitespace(doc.querySelector('title')?.textContent || '');
    const description = normalizeWhitespace(
      doc.querySelector('meta[name="description"]')?.getAttribute('content') || '');
    const base = resolveUrl(doc.querySelector('base[href]')?.getAttribute('href') || '', baseUrl) || baseUrl;
    const markdown = [
      title ? `# ${title}` : '',
      description ? `> ${description}` : '',
      generateMD(doc, base),
      `Human readable version: ${pageUrl}`
    ].filter(Boolean).join('\n\n');
    return { title, description, markdown };
  }

  // Absolute URL, or '' when the page has a malformed one
  function resolveUrl(href, base) {
    try {
      return new URL(href, base).href;
    } catch (e) {
      return '';
    }
  }

  // Parentheses would end a Markdown link early
  function escapeUrl(url) {
    return url.replace(/\(/g, '%28').replace(/\)/g, '%29');
  }

  function fenced(lang, text) {
    // the fence must be longer than any run of backticks inside it
    const longest = Math.max(2, ...(text.match(/`+/g) || []).map(run => run.length));
    const fence = '`'.repeat(longest + 1);
    return `\n\n${fence}${lang}\n${text}\n${fence}\n\n`;
  }

  function generateMD(doc, baseUrl) {
    const turndownService = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced' });
    turndownService.addRule('jsonLd', {
      filter: 'script',   // pruneDoc leaves only JSON-LD scripts
      replacement: (content, node) => fenced(node.getAttribute('type'), node.textContent.trim())
    });
    turndownService.addRule('fencedCodeBlock', {
      filter: 'pre',
      replacement: (content, node) => {
        const classes = `${node.className} ${node.querySelector('code')?.className || ''}`;
        const lang = classes.match(/\blanguage-(\S+)/)?.[1] || '';
        return fenced(lang, node.textContent.replace(/^\n|\s+$/g, ''));
      }
    });
    turndownService.addRule('absoluteLinks', {
      filter: 'a',
      replacement: (content, node) => {
        // a link may wrap a whole card; Markdown link text has to stay on one line
        const text = content.replace(/^#{1,6} /gm, '').trim().replace(/\s*\n\s*/g, ' ');
        const full = node.hasAttribute('href') ? resolveUrl(node.getAttribute('href'), baseUrl) : '';
        return text && full ? `[${text}](${escapeUrl(full)})` : text;
      }
    });
    turndownService.addRule('absoluteImages', {
      filter: 'img',
      replacement: (content, node) => {
        const src = node.getAttribute('src');
        const full = src ? resolveUrl(src, baseUrl) : '';
        const alt = normalizeWhitespace(node.getAttribute('alt') || '');
        return full ? `![${alt}](${escapeUrl(full)})` : '';
      }
    });
    return turndownService.turndown(doc.body);
  }

  // Tab switching
  const tabEls = [...document.querySelectorAll('.tab')];

  function selectTab(tab) {
    document.querySelectorAll('.tab, .tab-content').forEach(x => x.classList.remove('active'));
    tabEls.forEach(t => {
      t.setAttribute('aria-selected', String(t === tab));
      t.tabIndex = t === tab ? 0 : -1;
    });
    tab.classList.add('active');
    document.getElementById(tab.dataset.tab).classList.add('active');
  }

  tabEls.forEach((tab, i) => {
    tab.addEventListener('click', () => selectTab(tab));
    tab.addEventListener('keydown', e => {
      const target = {
        ArrowRight: tabEls[(i + 1) % tabEls.length],
        ArrowLeft: tabEls.at(i - 1),
        Home: tabEls[0],
        End: tabEls.at(-1)
      }[e.key];
      if (!target) return;
      e.preventDefault();
      selectTab(target);
      target.focus();
    });
  });

  document.getElementById('version').textContent = `Version ${chrome.runtime.getManifest().version}`;

  chrome.tabs.query({ active: true, currentWindow: true }, async tabs => {
    const currentUrl = tabs[0].url;
    let sitemapValue = '';

    try {
      const urlObj = new URL(currentUrl);
      // only auto-fill if it's an HTTP(S) page
      if (urlObj.protocol === 'http:' || urlObj.protocol === 'https:') {
        sitemapValue = `${urlObj.origin}/sitemap.xml`;
        setHint('Filled in from your current tab. Change it if your sitemap is somewhere else.');
      }
    } catch (e) {
      // malformed URL? leave sitemapValue ''
    }
    sitemapIn.value = sitemapValue;
    updateZipName();
    document.getElementById('page-title').textContent = tabs[0].title || 'Current tab';
    document.getElementById('page-url').textContent = currentUrl || '';
  });

  sitemapIn.addEventListener('input', () => {
    updateZipName();
    if (hintEl.classList.contains('error')) setHint('Usually found at /sitemap.xml on your site.');
  });

  function setHint(text, isError = false) {
    hintEl.textContent = text;
    hintEl.classList.toggle('error', isError);
    sitemapIn.setAttribute('aria-invalid', String(isError));
  }

  // Name the ZIP in the preview the way the download will be named
  function updateZipName() {
    const url = parseSitemapUrl(sitemapIn.value);
    zipNameEl.textContent = `${url ? new URL(url).hostname : 'example.com'}.zip`;
  }

  // Accepts "example.com/sitemap.xml" too. Returns '' unless it is a web address.
  function parseSitemapUrl(input) {
    const text = input.trim();
    const url = resolveUrl(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    return /^https?:/.test(url) ? url : '';
  }

  function setPhase(phase) {
    const running = phase === 'running';
    sitemapPanel.dataset.phase = phase;
    startBtn.disabled = running;
    sitemapIn.disabled = running;
    startBtn.querySelector('.btn-label').textContent =
      running ? 'Converting…' : phase === 'failed' ? 'Try again' : 'Convert site and download';
    show(warningEl, running ? 'block' : 'none');
    show(spinnerEl, running ? 'block' : 'none');
  }

  function setNote(text) {
    statusNote.textContent = text;
    statusNote.hidden = !text;
  }

  const pages = n => `${n} ${n === 1 ? 'page' : 'pages'}`;

  function showResult(filename) {
    if (!totalCount) {
      setPhase('failed');
      statusTitle.textContent = 'No pages found in this sitemap';
      setNote(`${filename} was still downloaded, but it has no pages. Check that the URL points to an XML sitemap.`);
      return;
    }
    setPhase('done');
    statusTitle.textContent = `${filename} is downloading`;
    const converted = totalCount - failedCount;
    const problems = [
      failedCount ? `${pages(failedCount)} couldn’t be converted` : '',
      failedSitemaps ? `${failedSitemaps} nested ${failedSitemaps === 1 ? 'sitemap' : 'sitemaps'} couldn’t be read` : ''
    ].filter(Boolean).join(' and ');
    setNote(problems
      ? `${pages(converted)} converted. ${problems}; see the red lines below.`
      : `${pages(converted)} converted. Upload the files to your site, then open Embed to link them.`);
  }

  // scan handler
  scanForm.addEventListener('submit', async e => {
    e.preventDefault();
    const url = parseSitemapUrl(sitemapIn.value);
    if (!url) {
      setHint(sitemapIn.value.trim()
        ? 'That isn’t a web address. Try something like https://example.com/sitemap.xml.'
        : 'Enter your sitemap’s URL to start.', true);
      sitemapIn.focus();
      return;
    }
    setHint(hintEl.textContent);
    logEl.textContent = '';
    setNote('');
    statusTitle.textContent = 'Reading your sitemap';
    statusCount.textContent = '';
    setPhase('running');
    try {
      showResult(await startScan(url));
    } catch (err) {
      console.error('Scan failed', err);
      log('error', `Scan stopped: ${err.message}`);
      setPhase('failed');
      statusTitle.textContent = totalCount ? 'The scan stopped early' : 'Couldn’t read that sitemap';
      setNote(totalCount
        ? 'Nothing was downloaded. Try again.'
        : 'Open the URL in a tab to check that it loads, then try again.');
    }
  });

  convertBtn.addEventListener('click', async () => {
    show(urlSpinner);
    show(copyBtn, 'none');
    urlMdEl.textContent = '';
    mdSizeEl.textContent = '';
    outputEl.classList.remove('failed');
    outputEl.classList.add('converting');
    convertBtn.disabled = true;

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const pageUrl = tab.url;
      // grab the full HTML from the page
      const html = await runInPage(tab.id, () => document.documentElement.outerHTML);
      const { markdown } = convertPage(html, pageUrl);
      urlMdEl.textContent = markdown;
      mdSizeEl.textContent = `${markdown.length.toLocaleString()} characters`;
      show(copyBtn, 'flex');   // only once there is something to copy
    }
    catch (err) {
      outputEl.classList.add('failed');
      urlMdEl.textContent = `Error: ${err.message}`;
    }
    finally {
      show(urlSpinner, 'none');
      outputEl.classList.remove('converting');
      convertBtn.disabled = false;
    }
  });

  async function copyWithFeedback(btn, text) {
    const label = btn.querySelector('.btn-label');
    btn.dataset.label ??= label.textContent;
    try {
      await navigator.clipboard.writeText(text);
      btn.classList.add('copied');
      label.textContent = 'Copied!';
    } catch (err) {
      console.error('Copy failed', err);
      label.textContent = 'Failed to copy';
    }
    // revert after 2s, counted from the latest click
    clearTimeout(btn.revertTimer);
    btn.revertTimer = setTimeout(() => {
      btn.classList.remove('copied');
      label.textContent = btn.dataset.label;
    }, 2000);
  }

  copyBtn.addEventListener('click', () => copyWithFeedback(copyBtn, urlMdEl.textContent));

  document.querySelectorAll('[data-copy]').forEach(btn => {
    const code = btn.closest('.snippet').querySelector('code');
    btn.addEventListener('click', () => copyWithFeedback(btn, code.textContent));
  });

  function pruneDoc(doc) {
    doc.querySelectorAll('style, script:not([type="application/ld+json"], [type="application/json+ld"])')
      .forEach(el => el.remove());
    // textContent skips <br>, which would join lines of code
    doc.querySelectorAll('pre br').forEach(br => br.replaceWith('\n'));
    // icon-only links: use the name screen readers announce
    doc.querySelectorAll('a[aria-label], a[title]').forEach(a => {
      if (a.textContent.trim() || a.querySelector('img')) return;
      a.textContent = a.getAttribute('aria-label') || a.getAttribute('title');
    });
    return doc;
  }

  async function runInPage(tabId, func) {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func
    });
    return result;
  }

  async function collectUrls(sitemapUrl, seen = new Set()) {
    seen.add(sitemapUrl);
    const xml = await readText(await fetchWithRetry(sitemapUrl));
    const isIndex = /<(\w+:)?sitemapindex[\s>]/.test(xml);
    const pageUrls = [];

    for (const [, loc] of xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)) {
      // resolve relative or absolute URL against the sitemap’s URL
      const url = resolveUrl(decodeXml(loc), sitemapUrl);
      if (!/^https?:/.test(url)) {
        log('info', `Skipping ${loc.trim()}: not a web page address`);
      } else if (!isIndex && !/\.xml(\.gz)?$/i.test(new URL(url).pathname)) {
        pageUrls.push(url);
      } else if (!seen.has(url)) {
        try {
          pageUrls.push(...await collectUrls(url, seen));
        } catch (err) {
          // one broken nested sitemap should not cost the rest of the site
          log('error', `Couldn’t read nested sitemap ${url}: ${err.message}`);
          failedSitemaps++;
        }
      }
    }

    return pageUrls;
  }

  // Text of a <loc>: unwraps CDATA and decodes entities such as &amp;
  function decodeXml(text) {
    const cdata = text.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
    if (cdata) return cdata[1].trim();
    return new DOMParser().parseFromString(text, 'text/html').documentElement.textContent.trim();
  }

  // Response body as text: unpacks .gz files and honours the page’s own charset
  async function readText(res) {
    let bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
      const unzipped = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      bytes = new Uint8Array(await new Response(unzipped).arrayBuffer());
    }
    const declared = /(?:charset|encoding)\s*=\s*["']?([\w-]+)/i;
    const head = new TextDecoder('latin1').decode(bytes.slice(0, 1024));
    const charset = (res.headers.get('Content-Type') || '').match(declared)?.[1]
      || head.match(declared)?.[1]
      || 'utf-8';
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch (e) {
      return new TextDecoder().decode(bytes);   // unknown charset name
    }
  }

  // Retries network errors, 429 and 5xx. Other 4xx answers will not change.
  async function fetchWithRetry(url, maxAttempts = 5) {
    for (let attempt = 1; ; attempt++) {
      let error;
      let retry = true;
      let wait = Math.min(2 ** attempt * 1000, 30000);
      try {
        const res = await fetch(url);
        if (res.ok) return res;
        error = new Error(`HTTP ${res.status} ${res.statusText}`.trim());
        retry = res.status === 429 || res.status >= 500;
        const retryAfter = parseInt(res.headers.get('Retry-After'));
        if (retryAfter >= 0) wait = Math.min(retryAfter * 1000, 60000);
      } catch (err) {
        error = err;
      }
      if (!retry || attempt >= maxAttempts) throw error;
      log('error', `${error.message}, retrying in ${wait / 1000}s`);
      await delay(wait);
    }
  }

  // Pages such as /list?page=1 and /list?page=2 share a path, so number the repeats
  function uniqueName(name, used) {
    let unique = name;
    for (let n = 2; used.has(unique); n++) unique = `${name}-${n}`;
    used.add(unique);
    return unique;
  }

  function slugify(path) {
    return path.replace(/\/+$|^\//g, '')
      .split('/')
      .map(s => s || 'home')
      .join('-')
      .replace(/[^\w\-]/g, '-')
      .toLowerCase();
  }

  function updateProgress() {
    const handled = llmsTxtEntries.length + failedCount;
    const pct = totalCount ? Math.round((handled / totalCount) * 100) : 0;
    document.getElementById('progress-bar').style.width = pct + '%';
    document.getElementById('progress-container').setAttribute('aria-valuenow', pct);
    statusCount.textContent = totalCount ? `${handled} of ${totalCount}` : '';
  }

  function log(type, msg) {
    const entry = document.createElement('div');
    entry.className = `log-entry ${type}`;
    if (LOG_ICONS[type]) {
      entry.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-${LOG_ICONS[type]}" /></svg>`;
    }
    const text = document.createElement('span');
    text.textContent = msg;   // sitemap URLs are untrusted: never parse them as HTML
    entry.appendChild(text);
    logEl.appendChild(entry);
    logEl.scrollTop = logEl.scrollHeight;
  }

  function show(el, v = 'block') { if (el) el.style.display = v; }

  function normalizeWhitespace(str) {
    return str.trim().replace(/\s+/g, ' ');
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
});