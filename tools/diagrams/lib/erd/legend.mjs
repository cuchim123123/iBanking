/** SVG legend injected below a Graphviz ERD so notation is explained on the diagram itself. */

const TEXT = 'font-family="Arial, Helvetica, sans-serif" fill="#334155"';
const LINE = 'stroke="#334155" stroke-width="1.4" fill="none"';
const BADGES = [
  ['PK', '#b45309', 'primary key'],
  ['FK', '#1d4ed8', 'foreign key (enforced)'],
  ['UQ', '#047857', 'unique'],
  ['LR', '#c2410c', 'logical reference, no FK'],
  ['NULL', '#94a3b8', 'nullable'],
];

const bar = (x, y) => `<line x1="${x}" y1="${y - 6}" x2="${x}" y2="${y + 6}" ${LINE}/>`;
const circle = (x, y) =>
  `<circle cx="${x}" cy="${y}" r="4" fill="#fff" stroke="#334155" stroke-width="1.4"/>`;
const crow = (x, y) =>
  `<path d="M${x - 11},${y} L${x},${y - 6} M${x - 11},${y} L${x},${y} M${x - 11},${y} L${x},${y + 6}" ${LINE}/>`;

function sample(x, y, left, right, label) {
  const x1 = x + 64;
  let svg = `<line x1="${x}" y1="${y}" x2="${x1}" y2="${y}" ${LINE}/>`;
  svg += left === '1' ? bar(x + 5, y) + bar(x + 9, y) : bar(x + 5, y) + circle(x + 13, y);
  svg += right === '0..*' ? crow(x1, y) + circle(x1 - 17, y) : bar(x1 - 5, y) + circle(x1 - 13, y);
  svg += `<text x="${x1 + 10}" y="${y + 4}" font-size="11" ${TEXT}>${label}</text>`;
  return svg;
}

/**
 * @param {number} width available width (px)
 * @param {{ physical: boolean, logical: boolean }} kinds
 * @returns {{ svg: string, height: number }}
 */
export function legend(width, kinds) {
  let svg = `<g class="legend" data-legend="true">`;
  svg += `<line x1="0" y1="0" x2="${width}" y2="0" stroke="#cbd5e1" stroke-width="1"/>`;
  const y1 = 22;
  svg += `<text x="0" y="${y1}" font-size="11" font-weight="bold" ${TEXT}>Columns</text>`;
  let x = 70;
  for (const [badge, color, text] of BADGES) {
    svg += `<text x="${x}" y="${y1}" font-size="10" font-weight="bold" font-family="Arial, Helvetica, sans-serif" fill="${color}">${badge}</text>`;
    const badgeWidth = badge.length * 7 + 6;
    svg += `<text x="${x + badgeWidth}" y="${y1}" font-size="11" ${TEXT}>${text}</text>`;
    x += badgeWidth + text.length * 5.6 + 22;
  }
  let height = 34;
  if (kinds.physical || kinds.logical) {
    const y2 = 52;
    svg += `<text x="0" y="${y2 + 4}" font-size="11" font-weight="bold" ${TEXT}>Relationships</text>`;
    let sx = 96;
    if (kinds.physical) {
      svg += sample(sx, y2, '1', '0..*', 'one parent : zero or many children');
      sx += 270;
      svg += sample(sx, y2, '0..1', '0..1', 'optional one-to-one (unique FK)');
      sx += 262;
    }
    if (kinds.logical) {
      svg += `<line x1="${sx}" y1="${y2}" x2="${sx + 64}" y2="${y2}" stroke="#c2410c" stroke-width="1.4" stroke-dasharray="6 4"/>`;
      svg += `<path d="M${sx + 11},${y2 - 5} L${sx},${y2} L${sx + 11},${y2 + 5}" stroke="#c2410c" stroke-width="1.4" fill="none"/>`;
      svg += `<text x="${sx + 74}" y="${y2 + 4}" font-size="11" ${TEXT}>logical reference (not enforced)</text>`;
    }
    height = 66;
  }
  svg += '</g>';
  return { svg, height };
}

/** Append the legend below an existing finalized Graphviz SVG. */
export function appendLegend(svg, kinds) {
  const match = /viewBox="([\d.-]+) ([\d.-]+) ([\d.]+) ([\d.]+)"/.exec(svg);
  const [, minX, minY, w, h] = match.map(Number);
  const pad = 18;
  const width = Math.max(w, 900);
  const { svg: legendSvg, height } = legend(width - pad * 2, kinds);
  const totalHeight = h + height + 10;
  return svg
    .replace(match[0], `viewBox="${minX} ${minY} ${width} ${totalHeight}"`)
    .replace(
      /<\/svg>\s*$/,
      `<g transform="translate(${minX + pad} ${minY + h + 4})">${legendSvg}</g></svg>`,
    );
}
