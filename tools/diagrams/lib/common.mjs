import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOMParser } from '@xmldom/xmldom';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const DIAGRAMS_DIR = path.join(ROOT, 'docs', 'diagrams');
export const PREVIEWS_DIR = path.join(DIAGRAMS_DIR, 'previews');
export const TOOLS_DIR = path.join(ROOT, 'tools', 'diagrams');
export const CACHE_DIR = path.join(TOOLS_DIR, '.cache');
export const MANIFEST_PATH = path.join(PREVIEWS_DIR, 'manifest.json');

/** Canvas budget for readable previews (CSS px at 100% zoom). */
export const SIZE_BUDGET = { maxWidth: 1600, maxHeight: 2600 };

export function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}

export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha256File(file) {
  return sha256(fs.readFileSync(file));
}

/** Hash text independent of the checkout's line-ending conversion. */
export function sha256Text(file) {
  return sha256(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'));
}

export function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text.endsWith('\n') ? text : text + '\n', 'utf8');
}

/** Strict XML well-formedness check. Returns the parsed document or throws. */
export function parseSvgStrict(svg, label = 'svg') {
  const problems = [];
  const doc = new DOMParser({
    onError: (level, message) => {
      if (level !== 'warning') problems.push(message);
    },
  }).parseFromString(svg, 'image/svg+xml');
  if (problems.length > 0) {
    throw new Error(`${label} is not well-formed XML: ${problems[0]}`);
  }
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'svg') throw new Error(`${label} has no <svg> root element`);
  return doc;
}

export function svgSize(svg) {
  const viewBox = /viewBox="([\d.\-\s]+)"/.exec(svg);
  if (!viewBox) throw new Error('SVG has no viewBox');
  const [, , width, height] = viewBox[1].trim().split(/\s+/).map(Number);
  return { width: Math.round(width), height: Math.round(height) };
}

/**
 * Make an SVG self-contained for <img>/GitHub/standalone viewing:
 *  - explicit pixel width/height matching the viewBox,
 *  - opaque white background (dark-mode safe),
 *  - well-formed XML.
 */
export function finalizeSvg(svg, label) {
  let out = svg.replace(/^<\?xml[^>]*\?>\s*/, '');
  const { width, height } = svgSize(out);
  out = out.replace(/<svg\b([^>]*)>/, (match, attrs) => {
    const cleaned = attrs
      .replace(/\swidth="[^"]*"/, '')
      .replace(/\sheight="[^"]*"/, '')
      .replace(/\sstyle="[^"]*max-width[^"]*"/, '');
    const withNs = /xmlns:xlink=/.test(cleaned)
      ? cleaned
      : `${cleaned} xmlns:xlink="http://www.w3.org/1999/xlink"`;
    return `<svg${withNs} width="${width}" height="${height}">`;
  });
  if (!/<rect[^>]*data-diagram-background/.test(out)) {
    const viewBox = /viewBox="([\d.\-\s]+)"/.exec(out)[1].trim().split(/\s+/);
    out = out.replace(
      /(<svg\b[^>]*>)/,
      `$1<rect data-diagram-background="true" x="${viewBox[0]}" y="${viewBox[1]}" width="${viewBox[2]}" height="${viewBox[3]}" fill="#ffffff"/>`,
    );
  }
  parseSvgStrict(out, label);
  return out;
}
