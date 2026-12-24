import { planar } from './drawing-bounds.mjs';

function endpoints(entity) {
  switch (entity.type) {
    case 'LINE':
      return [entity.start, entity.end];
    case 'LWPOLYLINE':
      return entity.closed ? [] : [entity.vertices?.[0], entity.vertices?.at(-1)];
    case 'ARC': {
      if (!planar(entity) || !entity.center || !(entity.radius > 0)) return [];
      const { x, y, z } = entity.center;
      return [entity.startAngle, entity.endAngle].map(angle =>
        ({ x: x + entity.radius * Math.cos(angle), y: y + entity.radius * Math.sin(angle), z }));
    }
    default:
      return [];
  }
}

const validPoint = point => point && [point.x, point.y, point.z].every(Number.isFinite);

function segments(entities) {
  const result = [];
  for (const e of entities) {
    if (e.type === 'LINE' && validPoint(e.start) && validPoint(e.end)) {
      result.push({ handle: e.handle, a: e.start, b: e.end,
        minX: Math.min(e.start.x, e.end.x), maxX: Math.max(e.start.x, e.end.x),
        minY: Math.min(e.start.y, e.end.y), maxY: Math.max(e.start.y, e.end.y) });
    } else if (e.type === 'LWPOLYLINE' && Array.isArray(e.vertices) && e.vertices.length >= 2) {
      const count = e.vertices.length;
      const segs = e.closed ? count : count - 1;
      for (let i = 0; i < segs; i++) {
        const a = e.vertices[i], b = e.vertices[(i + 1) % count];
        if (a.bulge || !validPoint(a) || !validPoint(b)) continue;
        result.push({ handle: e.handle, a, b,
          minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x),
          minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
      }
    }
  }
  return result;
}

function pointToSegmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = (b.z ?? 0) - (a.z ?? 0);
  const lenSq = dx * dx + dy * dy + dz * dz;
  if (lenSq <= 1e-18) return null;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy + ((p.z ?? 0) - (a.z ?? 0)) * dz) / lenSq;
  if (t <= 1e-6 || t >= 1 - 1e-6) return null;
  const px = a.x + t * dx, py = a.y + t * dy, pz = (a.z ?? 0) + t * dz;
  return Math.hypot(p.x - px, p.y - py, (p.z ?? 0) - pz);
}

export function findTJunctions(openEndpoints, entities, endpointTolerance = 1e-6) {
  const segs = segments(entities).sort((a, b) => a.minX - b.minX);
  const found = [];
  for (const ep of openEndpoints) {
    const p = ep.point;
    for (const seg of segs) {
      if (seg.minX - endpointTolerance > p.x) break;
      if (seg.maxX + endpointTolerance < p.x || seg.minY - endpointTolerance > p.y || seg.maxY + endpointTolerance < p.y) continue;
      if (seg.handle === ep.handle) continue;
      const dist = pointToSegmentDistance(p, seg.a, seg.b);
      if (dist !== null && dist <= endpointTolerance) {
        found.push({ endpoint: ep, hostHandle: seg.handle, distance: dist });
        break;
      }
    }
  }
  return found;
}

export function auditEndpoints(entities, { endpointTolerance = 1e-6, gapTolerance = 0.1, topologyKind = 'gaps' }) {
  if (!Number.isFinite(endpointTolerance) || endpointTolerance < 0
      || !Number.isFinite(gapTolerance) || gapTolerance <= endpointTolerance) {
    throw new Error('请指定 0 ≤ endpointTolerance < gapTolerance，单位沿用 DWG。');
  }
  if (!['gaps', 'open', 't_junctions'].includes(topologyKind)) throw new Error('topologyKind 须为 gaps、open 或 t_junctions。');
  const points = [];
  for (const entity of entities) {
    const ends = endpoints(entity);
    if (ends.length !== 2 || !ends.every(validPoint)) continue;
    ends.forEach((point, index) => points.push({ handle: entity.handle, layer: entity.layer,
      end: index === 0 ? 'start' : 'end', point }));
  }
  points.sort((a, b) => a.point.x - b.point.x);
  const joined = new Set();
  const near = [];
  let comparisons = 0;
  for (const [i, a] of points.entries()) {
    for (let j = i + 1; j < points.length; j++) {
      const b = points[j];
      const dx = b.point.x - a.point.x;
      if (dx > gapTolerance) break;
      if (++comparisons > 500_000) throw new Error('端点过于密集，请缩小 window 或 gapTolerance。');
      if (a.handle === b.handle) continue;
      const distance = Math.hypot(dx, b.point.y - a.point.y, b.point.z - a.point.z);
      if (distance <= endpointTolerance) {
        joined.add(i);
        joined.add(j);
      } else if (distance <= gapTolerance) {
        near.push({ i, j, distance });
      }
    }
  }
  const open = points.filter((_, i) => !joined.has(i));
  const tJunctions = findTJunctions(open, entities, endpointTolerance);
  const gaps = near.filter(({ i, j }) => !joined.has(i) && !joined.has(j));
  gaps.sort((a, b) => a.distance - b.distance);
  return {
    endpointTolerance, gapTolerance, topologyKind, checkedEndpoints: points.length,
    openEndpointCount: open.length, tJunctionCount: tJunctions.length, nearGapCount: gaps.length,
    tJunctions,
    findings: topologyKind === 'open' ? open
      : topologyKind === 't_junctions' ? tJunctions
      : gaps.map(({ i, j, distance }) => ({ first: points[i], second: points[j], distance })),
  };
}

export function verifyNoNewOpenEndpoints(before, after, endpointTolerance) {
  const options = { endpointTolerance, gapTolerance: Math.max(0.1, endpointTolerance * 2), topologyKind: 'open' };
  const initial = auditEndpoints(before, options);
  const result = auditEndpoints(after, options);
  const id = ({ handle, end }) => handle + ':' + end;
  const alreadyOpen = new Set(initial.findings.map(id));
  const introduced = result.findings.filter(endpoint => !alreadyOpen.has(id(endpoint)));
  if (introduced.length) throw new Error('重开后发现 ' + introduced.length + ' 个新增未配对端点：'
    + introduced.slice(0, 8).map(id).join(', ') + '。未发布 DWG。');
  const afterOpenSet = new Set(result.findings.map(id));
  const afterTJunctions = new Set(result.tJunctions.map(t => id(t.endpoint)));
  const detachedTJunctions = initial.tJunctions.filter(t => {
    const epId = id(t.endpoint);
    return afterOpenSet.has(epId) && !afterTJunctions.has(epId);
  });
  if (detachedTJunctions.length) {
    throw new Error('重开后发现 ' + detachedTJunctions.length + ' 个原 T 型搭接端点脱离：'
      + detachedTJunctions.slice(0, 8).map(t => id(t.endpoint) + '@' + t.hostHandle).join(', ') + '。未发布 DWG。');
  }
  return { checkedEndpoints: result.checkedEndpoints, beforeOpen: initial.openEndpointCount,
    afterOpen: result.openEndpointCount, introduced: 0,
    beforeTJunctions: initial.tJunctionCount, afterTJunctions: result.tJunctionCount, detachedTJunctions: 0 };
}
