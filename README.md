# LLMs.txt Generator

A Chrome extension that turns your website into Markdown that AI tools can read. It reads your `sitemap.xml`, converts each page it lists, and downloads everything as one ZIP: an `llms.txt` index plus a Markdown file for every converted page. You can also convert just the page you have open and copy the result.

---

## What You Get

The ZIP is named after your domain, for example `example.com.zip`:

```
example.com.zip
├── llms.txt                  index with the title and link of every converted page
└── pages/
    ├── home-llms.txt         one Markdown file per page
    └── pricing-llms.txt
```

## Key Features

- **Whole site**

  - Fills in `/sitemap.xml` for the site in your current tab. You can change it.
  - Follows nested sitemaps whose addresses end in `.xml`.
  - Shows a progress bar, a page count and a live log.
  - Skips pages that fail to load and tells you how many could not be converted.
  - Downloads the ZIP automatically when the scan finishes.

- **This page**

  - Converts the page as it is loaded in your tab, including content added by JavaScript (React, Vue and other single-page apps).
  - Copies the Markdown with one click.

- **Markdown output**

  - Puts `<title>` at the top as a `#` heading, followed by `<meta name="description">` as a `>` quote.
  - Keeps headings, lists, links, images and fenced code blocks.
  - Turns relative links and image addresses into full URLs.
  - Removes scripts and styles. JSON-LD is kept only by **This page**, and only when it is in the page body.

- **Embed tags**

  - Ready-to-copy tags that help AI tools find your files:

    ```html
    <link rel="alternate" type="text/markdown" href="https://example.com/llms.txt" title="LLM-friendly version">
    <meta name="llms-txt" content="https://example.com/llms.txt">
    ```

  - The same pair is included for `llms-full.txt`, for the full text of a single page. To use it, rename the page files or change the address in the tag to match.

- **Private**

  - Pages are converted in your browser. The extension downloads them directly from the website you scan, has no tracking, and sends nothing to us.

- **Easy to use**

  - Light and dark themes that follow your system, and tabs that work from the keyboard.

---

## How to Use It

1. Open your website and click the extension.
2. Check the sitemap address, then choose **Convert site and download**.
3. Keep the popup open until the download starts. Closing it stops the scan.
4. Review the files, upload them to your site, and add a tag from the **Embed** tab.

## Good to Know

- A whole-site scan reads the HTML your server sends and does not run JavaScript. If a page builds its content in the browser, open it and use **This page** instead.
- Text from buttons and menus can appear in the Markdown, so review the files before you publish them.
- Sitemap entries that are not `http(s)` links are tried and reported as failed.

## Development

Load the `extension` folder as an unpacked extension in `chrome://extensions`. Browser tests live in `test`:

```sh
cd test && npm install && npx playwright install chromium
make -C .. test
```

### Releasing

1. Raise `version` in `extension/manifest.json` and merge it to `main`. The **Release** workflow tests the extension and publishes a GitHub release.
2. Download `llmstxt-extension-v<version>.zip` from the [latest release](https://github.com/plainsignal/llmstxt/releases/latest).
3. Upload it in the [Chrome Web Store dashboard](https://chrome.google.com/webstore/devconsole) under **Package**.

## Related Content

- [AI,LLM,Bot Analytics - Measure LLM Visits To Your Web Content](https://plainsignal.com/ai-llm-bot-analytics)
- [llmstxt.org](https://llmstxt.org)

## License

Apache 2.0
