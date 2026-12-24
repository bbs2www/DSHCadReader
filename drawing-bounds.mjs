const turn = 2 * Math.PI;
export const windowSchema = { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' },
  description: '窗口坐标顺序为 [minX,minY,maxX,maxY]。' };

export function validateWindow(window) {
  if (!Array.isArray(window) || window.length !== 4 || !window.every(Number.isFinite)
      || window[0] > window[2] || window[1] > window[3]) {
    throw new Error('window 须为有效的 [minX,minY,maxX,maxY]。');
  }
}

export function inWindow(box, window, mode) {
  return mode === 'contains'
    ? window[0] <= box[0] && window[1] <= box[1] && window[2] >= box[2] && window[3] >= box[3]
    : boxDistance(box, window) === 0;
}
const finite = Number.isFinite;
const wrap = value => (value % turn + turn) % turn;
const isPoint = p => p && finite(p.x) && finite(p.y);
export const planar = e => !e.normal || (Math.abs(e.normal.x) < 1e-9
  && Math.abs(e.normal.y) < 1e-9 && Math.abs(e.normal.z - 1) < 1e-9);

function addPoint(b, p) {
  if (!isPoint(p)) return b;
  return merge(b, [p.x, p.y, p.x, p.y]);
}

export function merge(a, b) {
  if (!a || !b) return a ?? b;
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
}

export function boxDistance(a, b) {
  return Math.hypot(Math.max(0, a[0] - b[2], b[0] - a[2]), Math.max(0, a[1] - b[3], b[1] - a[3]));
}

function arcBox(center, radius, start, length) {
  let result;
  for (const angle of [start, start + length, 0, Math.PI / 2, Math.PI, 1.5 * Math.PI]) {
    if (angle !== start && angle !== start + length && wrap(angle - start) > length + 1e-12) continue;
    result = addPoint(result, { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle) });
  }
  return result;
}

function polyBox(e) {
  const vertices = e.vertices;
  if (!Array.isArray(vertices) || !vertices.length || !vertices.every(isPoint)) return undefined;
  let result = vertices.reduce(addPoint, undefined);
  const segments = vertices.length - Number(!e.closed);
  for (let index = 0; index < segments; index++) {
    const a = vertices[index];
    const b = vertices[(index + 1) % vertices.length];
    if (!a.bulge) continue;
    if (!planar(e) || !finite(a.bulge)) return undefined;
    const dx = b.x - a.x, dy = b.y - a.y;
    const offset = (1 / a.bulge - a.bulge) / 4;
    const center = { x: (a.x + b.x) / 2 - dy * offset, y: (a.y + b.y) / 2 + dx * offset };
    const radius = Math.hypot(a.x - center.x, a.y - center.y);
    if (!isPoint(center) || !finite(radius)) return undefined;
    const start = a.bulge > 0 ? a : b;
    result = merge(result, arcBox(center, radius, Math.atan2(start.y - center.y, start.x - center.x),
      Math.abs(4 * Math.atan(a.bulge))));
  }
  return result;
}

export function extent(e) {
  if (e.type === 'HATCH' && Array.isArray(e.hatchBox) && e.hatchBox.length === 4 && e.hatchBox.every(finite)) {
    return e.hatchBox;
  }
  switch (e.type) {
    case 'LINE':
      return isPoint(e.start) && isPoint(e.end) ? addPoint(addPoint(undefined, e.start), e.end) : undefined;
    case 'CIRCLE':
      if (!isPoint(e.center) || !finite(e.radius) || e.radius <= 0) return undefined;
      if (!planar(e)) return undefined;
      return [e.center.x - e.radius, e.center.y - e.radius, e.center.x + e.radius, e.center.y + e.radius];
    case 'ARC':
      if (!isPoint(e.center) || !finite(e.radius) || e.radius <= 0 || !planar(e)
          || !finite(e.startAngle) || !finite(e.endAngle)) return undefined;
      return arcBox(e.center, e.radius, e.startAngle, wrap(e.endAngle - e.startAngle));
    case 'LWPOLYLINE':
      return polyBox(e);
    case 'TEXT':
    case 'MTEXT':
      return Array.isArray(e.textBox) && e.textBox.length === 4 && e.textBox.every(finite)
        ? e.textBox : addPoint(undefined, e.position);
    case 'INSERT':
      return Array.isArray(e.box) && e.box.length === 4 && e.box.every(finite)
        ? e.box : addPoint(undefined, e.position);
    case 'MULTILEADER': {
      let box = addPoint(undefined, e.position);
      for (const line of e.leaderLines ?? []) {
        for (const pt of line) box = addPoint(box, pt);
      }
      return box;
    }
    case 'VIEWPORT':
      if (!isPoint(e.center) || !finite(e.width) || !finite(e.height)) return undefined;
      return [e.center.x - e.width / 2, e.center.y - e.height / 2, e.center.x + e.width / 2, e.center.y + e.height / 2];
    case 'DIMENSION':
      return Array.isArray(e.box) && e.box.length === 4 && e.box.every(finite)
        ? e.box : Object.values(e.definition ?? {}).reduce(addPoint, undefined);
    default:
      return Array.isArray(e.box) && e.box.length === 4 && e.box.every(finite) ? e.box : undefined;
  }
}
