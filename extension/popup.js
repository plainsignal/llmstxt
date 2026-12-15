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

  const zip = new JSZip();
  let totalCount = 0;
  let completedCount = 0;
  let failedCount = 0;
  const llmsTxtEntries = []; // Array to store entries for llms.txt

  // 1) Ask the service worker to boot the offscreen page if needed
  function ensureOffscreenInBackground() {
    return new Promise(resolve =>
      chrome.runtime.sendMessage({ action: 'ensureOffscreen' }, resolve)
    );
  }

  // 2) Fetch & parse a URL in offscreen, returning its rendered HTML
  function fetchAndParse(url) {
    return new Promise((resolve, reject) =>
      chrome.runtime.sendMessage({ action: 'fetchAndParse', url }, response => {
        if (response.error) reject(new Error(response.error));
        else resolve(response.html);
      })
    );
  }

  // 3) In your sitemap‐scan routine, replace fetchWithRetry / fetch(url).text() with:
  async function fetchPageContent(url) {
    try {
      // ensure we have an offscreen context
      await ensureOffscreenInBackground();
      // fetch + DOMParser in that hidden context
      return await fetchAndParse(url);
    } catch (e) {
      // fallback to raw fetch if offscreen fails
      const res = await fetch(url);
      return await res.text();
    }
  }

  async function startScan(url) {
    totalCount = 0;
    completedCount = 0;
    failedCount = 0;
    llmsTxtEntries.length = 0; // Clear previous entries
    zip.folder('pages');
    log('info', `Reading ${url}`);
    const urls = await collectUrls(url);
    totalCount = urls.length;
    statusTitle.textContent = 'Converting pages';
    updateProgress();

    let firstPageTitle = '';
    let firstPageDescription = '';

    for (const pageUrl of urls) {
      log('info', `Converting ${pageUrl}`);
      try {
        let html;
        try {
          html = await fetchPageContent(pageUrl);
        } catch (err) {
          log('error', `Error processing ${pageUrl}: ${err.message}`);
          failedCount++;
          updateProgress();
          continue;
        }
        let doc = new DOMParser().parseFromString(html, 'text/html');
        doc = pruneDoc(doc)
        const titleEl = doc.querySelector('title');
        const metaDescEl = doc.querySelector('meta[name="description"]');
        const titleText = titleEl?.textContent.trim() || '';
        const descText = metaDescEl?.getAttribute('content')?.trim() || '';

        // Capture title and description of the first page for llms.txt header
        if (completedCount === 0) {
          firstPageTitle = titleText;
          firstPageDescription = descText;
        }

        const slug = slugify(new URL(pageUrl).pathname);
        const md = generateMD(doc, pageUrl)

        const markdown = [
          titleText ? `# ${titleText}` : '',
          descText ? `> ${descText}` : '',
          md
        ].filter(Boolean).join('\n\n');

        zip.file(`pages/${slug}-llms.txt`, markdown); // Changed to 'pages' folder

        // Add entry for llms.txt
        llmsTxtEntries.push(`* [${titleText || new URL(pageUrl).pathname}](${pageUrl})`);

      } catch (err) {
        log('error', `Error processing ${pageUrl}: ${err.message}`);
        failedCount++;
      }
      completedCount++;
      updateProgress();
    }

    log('info', 'Building the ZIP');
    statusTitle.textContent = 'Building your ZIP';

    // Generate llms.txt content
    const llmsTxtContent = [
      firstPageTitle ? `# ${firstPageTitle}` : '',
      firstPageDescription ? `> ${firstPageDescription}` : '',
      '## Pages',
      ...llmsTxtEntries
    ].filter(Boolean).join('\n\n');

    zip.file('llms.txt', llmsTxtContent); // Add llms.txt to the root of the zip

    const blob = await zip.generateAsync({ type: 'blob' });
    const domain = new URL(url).hostname;
    const filename = `${domain}.zip`;
    const blobUrl = URL.createObjectURL(blob);
    chrome.downloads.download({ url: blobUrl, filename });
    log('success', 'Download started');
    return filename;
  }

  function generateMD(doc, pageUrl) {
    const turndownService = new TurndownService({
      headingStyle: 'atx',
      codeBlockStyle: 'fenced',
      fence: '```'     // this is the default, so you can omit it if you want
    });
    turndownService.addRule('jsonLd', {
      filter: node => {
        const name = node.nodeName.toLowerCase();
        const type = node.getAttribute('type') || '';
        return name === 'script' &&
          (type === 'application/ld+json' ||
            type === 'application/json+ld');
      },
      replacement: (content, node) => {
        const type = node.getAttribute('type');
        const json = node.textContent.trim();
        return `\n\`\`\`${type}\n${json}\n\`\`\`\n`;
      }
    });
    turndownService.addRule('fencedCodeBlock', {
      filter: 'pre',
      replacement: (content, node) => {
        const codeNode = node.querySelector('code');
        const codeText = codeNode ? codeNode.textContent : content;
        const langMatch = codeNode
          ? (codeNode.getAttribute('class') || '').match(/language-(\w+)/)
          : null;
        const lang = langMatch ? langMatch[1] : '';
        return `\`\`\`${lang}\n${codeText}\n\`\`\``;
      }
    });
    turndownService.addRule('absoluteLinks', {
      filter: 'a',
      replacement: (content, node) => {
        const href = node.getAttribute('href') || '';
        const full = new URL(href, pageUrl).href;
        return `[${content}](${full})`;
      }
    });
    turndownService.addRule('absoluteImages', {
      filter: 'img',
      replacement: (content, node) => {
        const src = node.getAttribute('src') || ''
        const full = new URL(src, pageUrl).href
        const alt = node.getAttribute('alt') || ''
        return `![${alt}](${full})`
      }
    })
    const md = turndownService.turndown(doc.body) + `\n\nHuman readable version: ${pageUrl}`;
    return md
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
    let host = '';
    try {
      host = new URL(sitemapIn.value.trim()).hostname;
    } catch (e) {
      // still typing
    }
    zipNameEl.textContent = `${host || 'example.com'}.zip`;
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
    setNote(failedCount
      ? `${pages(converted)} converted. ${pages(failedCount)} couldn’t be converted; see the red lines below.`
      : `${pages(converted)} converted. Upload the files to your site, then open Embed to link them.`);
  }

  // scan handler
  scanForm.addEventListener('submit', async e => {
    e.preventDefault();
    const url = sitemapIn.value.trim();
    if (!url) {
      setHint('Enter your sitemap’s URL to start.', true);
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
      let doc = new DOMParser().parseFromString(html, 'text/html');
      doc = pruneDoc(doc)

      const titleEl = doc.querySelector('title');
      const metaDescEl = doc.querySelector('meta[name="description"]');
      const titleText = titleEl?.textContent.trim() || '';
      const descText = metaDescEl?.getAttribute('content')?.trim() || '';

      const md = generateMD(doc, pageUrl)

      const markdown = [
        titleText ? `# ${titleText}` : '',
        descText ? `> ${descText}` : '',
        md
      ].filter(Boolean).join('\n\n');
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
    doc.querySelectorAll('style, script:not([type="application/ld+json"])')
      .forEach(el => el.remove());

    const walker = doc.createTreeWalker(
      doc.body,
      NodeFilter.SHOW_TEXT,
      null,
      false
    );
    let node;
    while (node = walker.nextNode()) {
      node.nodeValue = node.nodeValue
        .trim()               // remove leading/trailing
        .replace(/\t/g, ' ')  // tabs → spaces
        .replace(/ {2,}/g, ' '); // collapse multi-spaces
    }
    return doc
  }

  async function runInPage(tabId, func) {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId },
      func
    });
    return result;
  }

  async function collectUrls(sitemapUrl, seen = new Set()) {
    if (seen.has(sitemapUrl)) return [];
    seen.add(sitemapUrl);

    const res = await fetchWithRetry(sitemapUrl);
    const xml = await res.text();

    // grab all <loc>…</loc> entries
    const locs = Array.from(xml.matchAll(/<loc>([^<]+)<\/loc>/g), m => m[1].trim());
    const pageUrls = [];

    for (const loc of locs) {
      // resolve relative or absolute URL against the sitemap’s URL
      const resolvedUrl = new URL(loc, sitemapUrl).href;

      if (resolvedUrl.endsWith('.xml')) {
        // recurse into nested sitemap
        pageUrls.push(...await collectUrls(resolvedUrl, seen));
      } else {
        pageUrls.push(resolvedUrl);
      }
    }

    return pageUrls;
  }

  async function fetchWithRetry(url, attempt = 1) {
    try {
      const res = await fetch(url);
      if (res.status === 429) {
        const ra = parseInt(res.headers.get('Retry-After'));
        const wait = (!isNaN(ra) ? ra * 1000 : Math.min(2 ** attempt * 1000, 30000));
        log('error', `429 received, waiting ${wait / 1000}s`);
        await delay(wait);
        if (attempt < 5) return fetchWithRetry(url, attempt + 1);
        throw new Error('Max retries reached');
      }
      if (!res.ok) throw new Error(res.statusText);
      return res;
    } catch (err) {
      if (attempt < 5) {
        const wait = Math.min(2 ** attempt * 1000, 30000);
        log('error', `Error: ${err.message}, retrying in ${wait / 1000}s`);
        await delay(wait);
        return fetchWithRetry(url, attempt + 1);
      }
      throw err;
    }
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
    // pages that failed to load never reach completedCount, so count outcomes instead
    const handled = Math.min(llmsTxtEntries.length + failedCount, totalCount);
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
    return str
      .trim()                   // remove leading/trailing
      .replace(/\t/g, ' ')      // tabs → single space
      .replace(/ {2,}/g, ' ');  // collapse 2+ spaces to one
  }

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
});