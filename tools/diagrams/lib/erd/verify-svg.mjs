import { parseSvgStrict } from '../common.mjs';
import { nodeId } from './dot.mjs';

const ROW_TOLERANCE = 7; // px; rows are ~20-24px tall, so <= 7px cannot spill onto a neighbouring row
const EDGE_TOLERANCE = 12; // px; terminal tip of tee/crow/diamond sits on the port cell boundary

function children(element, name) {
  const result = [];
  const walk = (node) => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      if (child.nodeName === name) result.push(child);
      walk(child);
    }
  };
  walk(element);
  return result;
}

const numbers = (text) => (text.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
const textOf = (element) => element.textContent ?? '';

function collectEdgeVertices(edgeGroup) {
  const pts = [];
  for (const p of children(edgeGroup, 'path')) {
    const nums = numbers(p.getAttribute('d') ?? '');
    for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  }
  for (const poly of [...children(edgeGroup, 'polygon'), ...children(edgeGroup, 'polyline')]) {
    const nums = numbers(poly.getAttribute('points') ?? '');
    for (let i = 0; i + 1 < nums.length; i += 2) pts.push([nums[i], nums[i + 1]]);
  }
  return pts;
}

/**
 * Static analysis of a rendered ERD SVG. For every expected connector it proves that the drawn
 * connector's parent-side tip lands on the referenced-key row of the parent table's right edge
 * and its child-side tip lands on the FK row of the child table's left edge, and that no
 * unexpected connector exists.
 *
 * @returns {{ problems: string[], checked: number }}
 */
export function verifyErdSvg(svg, connectors, label) {
  const problems = [];
  const doc = parseSvgStrict(svg, label);
  const groups = children(doc.documentElement, 'g');

  const nodes = new Map();
  for (const group of groups) {
    if (!/\bnode\b/.test(group.getAttribute('class') ?? '')) continue;
    const id = textOf(children(group, 'title')[0]);
    const points = children(group, 'polygon').flatMap((polygon) =>
      numbers(polygon.getAttribute('points') ?? ''),
    );
    const xs = points.filter((_, index) => index % 2 === 0);
    const rows = new Map();
    for (const text of children(group, 'text')) {
      if (Number(text.getAttribute('font-size')) === 12) {
        rows.set(textOf(text), Number(text.getAttribute('y')) - 3.6);
      }
    }
    nodes.set(id, {
      minX: Math.min(...xs),
      maxX: Math.max(...xs),
      rows,
    });
  }

  const drawn = new Map();
  for (const group of groups) {
    if (!/\bedge\b/.test(group.getAttribute('class') ?? '')) continue;
    if (children(group, 'path').length === 0) continue; // invisible layout edges
    drawn.set(group.getAttribute('id'), group);
  }

  for (const connector of connectors) {
    const edge = drawn.get(connector.id);
    const where = `${label} ${connector.id} ${connector.child.table}.${connector.child.column} -> ${connector.parent.table}.${connector.parent.column}`;
    if (!edge) {
      problems.push(`${where}: connector missing from SVG`);
      continue;
    }
    const portTitle = `${nodeId(connector.parent.table)}:${connector.parent.column}_e:e->${nodeId(connector.child.table)}:${connector.child.column}_w:w`;
    const tableTitle = `${nodeId(connector.parent.table)}:e->${nodeId(connector.child.table)}:w`;
    const title = textOf(children(edge, 'title')[0]).replace(/"/g, '');
    if (title !== portTitle && title !== tableTitle) {
      problems.push(
        `${where}: SVG connector is "${title}", expected "${tableTitle}" or "${portTitle}"`,
      );
    }

    const parentNode = nodes.get(nodeId(connector.parent.table));
    const childNode = nodes.get(nodeId(connector.child.table));
    if (!parentNode || !childNode) {
      problems.push(`${where}: endpoint table node missing`);
      continue;
    }
    const parentRow = parentNode.rows.get(connector.parent.column);
    const childRow = childNode.rows.get(connector.child.column);
    if (parentRow === undefined) problems.push(`${where}: parent column row not rendered`);
    if (childRow === undefined) problems.push(`${where}: child column row not rendered`);
    if (parentRow === undefined || childRow === undefined) continue;

    const vertices = collectEdgeVertices(edge);
    const dist = (pt, tx, ty) => Math.hypot(pt[0] - tx, pt[1] - ty);
    let nearestParent = vertices[0];
    let nearestChild = vertices[0];
    for (const pt of vertices) {
      if (dist(pt, parentNode.maxX, parentRow) < dist(nearestParent, parentNode.maxX, parentRow)) {
        nearestParent = pt;
      }
      if (dist(pt, childNode.minX, childRow) < dist(nearestChild, childNode.minX, childRow)) {
        nearestChild = pt;
      }
    }

    const checks = [
      [
        'starts at the right edge of the parent table',
        Math.abs(nearestParent[0] - parentNode.maxX) <= EDGE_TOLERANCE,
      ],
      ['starts on the referenced-key row', Math.abs(nearestParent[1] - parentRow) <= ROW_TOLERANCE],
      [
        'ends at the left edge of the child table',
        Math.abs(nearestChild[0] - childNode.minX) <= EDGE_TOLERANCE,
      ],
      ['ends on the FK row', Math.abs(nearestChild[1] - childRow) <= ROW_TOLERANCE],
    ];
    for (const [name, ok] of checks) {
      if (!ok) {
        problems.push(
          `${where}: tip does not ${name} (parent tip ${nearestParent[0].toFixed(1)},${nearestParent[1].toFixed(1)} vs ${parentNode.maxX.toFixed(1)},${parentRow.toFixed(1)}; child tip ${nearestChild[0].toFixed(1)},${nearestChild[1].toFixed(1)} vs ${childNode.minX.toFixed(1)},${childRow.toFixed(1)})`,
        );
      }
    }
  }

  const expected = new Set(connectors.map((connector) => connector.id));
  for (const id of drawn.keys()) {
    if (!expected.has(id)) problems.push(`${label}: unexpected connector ${id} drawn`);
  }
  return { problems, checked: connectors.length };
}
