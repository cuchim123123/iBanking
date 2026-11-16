import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { launchBrowser } from './browser.mjs';
import { DIAGRAMS_DIR, ROOT, finalizeSvg, readText } from './common.mjs';

const require = createRequire(`${ROOT}/package.json`);

export function mermaidVersion() {
  return JSON.parse(fs.readFileSync(require.resolve('mermaid/package.json'), 'utf8')).version;
}

/**
 * Render Mermaid sources to standalone SVG using the pinned local `mermaid` package in headless
 * Chromium. Labels are rendered as native SVG <text> (htmlLabels=false) so previews are
 * well-formed XML and render identically in <img>, GitHub and standalone viewers.
 *
 * @param {{ id: string, file: string }[]} jobs
 * @returns {Promise<Map<string, string>>} id -> svg
 */
export async function renderMermaid(jobs) {
  const config = JSON.parse(readText(path.join(DIAGRAMS_DIR, 'mermaid-config.json')));
  const bundle = require.resolve('mermaid/dist/mermaid.min.js');
  const browser = await launchBrowser();
  const results = new Map();
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
    await page.setContent('<!doctype html><html><body><div id="mount"></div></body></html>');
    await page.addScriptTag({ path: bundle });
    await page.evaluate((cfg) => {
      // eslint-disable-next-line no-undef
      window.mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', ...cfg });
    }, config);

    for (const job of jobs) {
      const definition = readText(job.file);
      const domId = `mmd-${job.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
      const svg = await page.evaluate(
        async ({ renderId, source }) => {
          // eslint-disable-next-line no-undef
          const { svg: rendered } = await window.mermaid.render(renderId, source);
          // eslint-disable-next-line no-undef
          document.getElementById('mount').innerHTML = '';
          return rendered;
        },
        { renderId: domId, source: definition },
      );
      if (/Syntax error|Parse error|Lexical error/i.test(svg)) {
        throw new Error(`Mermaid reported a syntax error in ${job.id}`);
      }
      // mermaid emits HTML-flavoured void tags even in SVG-label mode; normalise to XML.
      const xmlSafe = svg
        .replace(/<br\s*>/g, '<br/>')
        .replace(/&nbsp;/g, '&#160;')
        .replace(/<(img|hr|input)\b([^>]*[^/])>/g, '<$1$2/>');
      results.set(job.id, finalizeSvg(xmlSafe, job.id));
    }
  } finally {
    await browser.close();
  }
  return results;
}
