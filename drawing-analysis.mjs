import { drawingEntityScope } from './drawing-inspect.mjs';
import { boxDistance, extent, merge, validateWindow, windowSchema } from './drawing-bounds.mjs';
import { auditEndpoints } from './drawing-topology.mjs';

const sections = ['summary', 'groups', 'members', 'layers', 'lines', 'radii', 'topology', 'diff', 'audit'];

export const analysisQuerySchema = {
  type: 'object', additionalProperties: false,
  properties: {
    section: { type: 'string', enum: sections, default: 'summary' },
    blockReference: { type: 'string', description: '可选。分析已导出的静态块定义，坐标为块局部坐标。' },
    excludeLayers: { type: 'array', items: { type: 'string' }, description: '排除图框、辅助线等指定图层。' },
    window: windowSchema,
    endpointTolerance: { type: 'number', minimum: 0, description: 'topology/diff 中端点视为相接的容差，默认 0.000001。' },
    gapTolerance: { type: 'number', exclusiveMinimum: 0, description: 'topology 查找疑似断缝的最大距离，默认 0.1。' },
    topologyKind: { type: 'string', enum: ['gaps', 'open', 't_junctions'], description: 'topology 返回疑似缝隙、所有未配对端点或 T 型搭接点。默认 gaps。' },
    diffKind: { type: 'string', enum: ['all', 'hatches', 'introduced_open', 'resolved_open', 'detached_tjunctions'], description: 'diff 分页查看的子项，默认 all。' },
    gap: { type: 'number', minimum: 0, description: '空间分组允许的外包框间距，单位沿用图纸。' },
    group: { type: 'integer', minimum: 1, description: 'members 使用 groups 返回的分组编号，须沿用同一筛选和 gap。' },
    orientation: { type: 'string', enum: ['horizontal', 'vertical', 'other'], description: '可选，lines 的方向筛选。' },
    offset: { type: 'integer', minimum: 0, default: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 20, default: 6 },
  },
};

const finite = Number.isFinite;
const rounded = value => Number(value.toPrecision(12));

function tally(map, key) {
  map.set(key, (map.get(key) ?? 0) + 1);
}

const byCount = (a, b) => b.count - a.count;
const outline = new Set(['LINE', 'CIRCLE', 'ARC', 'LWPOLYLINE']);
const directions = new Set(['horizontal', 'vertical', 'other']);

function clusterByBox(items, gap) {
  const sorted = items.slice().sort((a, b) => a.box[0] - b.box[0]);
  const roots = sorted.map((_, i) => i);
  const sizes = roots.map(() => 1);
  const root = index => {
    while (index !== roots[index]) {
      roots[index] = roots[roots[index]];
      index = roots[index];
    }
    return index;
  };
  let active = [];
  let comparisons = 0;
  for (const [i, item] of sorted.entries()) {
    active = active.filter(j => sorted[j].box[2] + gap >= item.box[0]);
    comparisons += active.length;
    if (comparisons > 2_000_000) return null;
    for (const j of active) {
      let a = root(i), b = root(j);
      if (a === b || boxDistance(sorted[j].box, item.box) > gap) continue;
      if (sizes[a] < sizes[b]) [a, b] = [b, a];
      roots[b] = a;
      sizes[a] += sizes[b];
    }
    active.push(i);
  }
  const groups = new Map();
  for (const [i, item] of sorted.entries()) {
    const key = root(i);
    if (!groups.has(key)) groups.set(key, { members: [], types: new Map() });
    const group = groups.get(key);
    group.members.push(item.e);
    group.box = merge(group.box, item.box);
    tally(group.types, item.e.type);
  }
  return [...groups.values()].sort((a, b) => b.members.length - a.members.length);
}

function lineSummary({ e, box }) {
  const dx = Math.abs(e.end.x - e.start.x), dy = Math.abs(e.end.y - e.start.y);
  const length = Math.hypot(dx, dy);
  const tolerance = length * 1e-6;
  return { handle: e.handle, layer: e.layer, orientation: dy <= tolerance ? 'horizontal' : dx <= tolerance ? 'vertical' : 'other',
    length: rounded(length), box: box.map(rounded) };
}

function radiusSummary(items) {
  const radii = new Map();
  for (const { e } of items) {
    if (!['CIRCLE', 'ARC'].includes(e.type) || !finite(e.radius) || e.radius <= 0) continue;
    const radius = Number(e.radius.toPrecision(9));
    const key = e.type + ':' + radius;
    if (!radii.has(key)) radii.set(key, { type: e.type, radius, diameter: rounded(2 * radius), count: 0, handles: [] });
    const entry = radii.get(key);
    entry.count++;
    if (entry.handles.length < 4) entry.handles.push(e.handle);
  }
  return [...radii.values()].sort(byCount);
}

function groupSummary(group, index) {
  return { group: index + 1, count: group.members.length, box: group.box.map(rounded),
    types: Object.fromEntries(group.types), handles: group.members.slice(0, 4).map(e => e.handle) };
}

function page(result, entries, offset, limit) {
  const maxResponseBytes = 4100;
  const response = { ...result, matched: entries.length, offset, requestedLimit: limit, returned: 0, nextOffset: null, items: [] };
  let byteBudgetHit = false;
  for (const item of entries.slice(offset, offset + limit)) {
    response.items.push(item);
    response.returned = response.items.length;
    if (Buffer.byteLength(JSON.stringify(response)) <= maxResponseBytes) continue;
    response.items.pop();
    response.returned = response.items.length;
    byteBudgetHit = true;
    break;
  }
  const consumed = offset + response.items.length;
  if (consumed < entries.length) response.nextOffset = consumed;
  if (byteBudgetHit) {
    response.truncated = true;
    response.truncationReason = 'response_size_limit';
    response.maxResponseBytes = maxResponseBytes;
  }
  return response;
}

function filterScope(data, query) {
  const { excludeLayers = [], window } = query;
  const { pool, blockReference } = drawingEntityScope(data, query.blockReference);
  const excluded = new Set(excludeLayers.map(layer => layer.toLowerCase()));
  const items = [], unavailable = new Map(), types = new Map(), layers = new Map();
  let count = 0, countWithoutBounds = 0;
  for (const e of pool) {
    if (excluded.has(e.layer.toLowerCase())) continue;
    const box = extent(e);
    if (!box) {
      tally(unavailable, e.type);
      countWithoutBounds++;
    }
    if (window && (!box || boxDistance(window, box) !== 0)) continue;
    count++;
    tally(types, e.type);
    if (!layers.has(e.layer)) layers.set(e.layer, { layer: e.layer, count: 0, countWithBounds: 0 });
    const layer = layers.get(e.layer);
    layer.count++;
    if (!box) continue;
    layer.countWithBounds++;
    layer.box = merge(layer.box, box);
    items.push({ e, box });
  }
  return { pool, blockReference, items, unavailable, types, layers, count, countWithoutBounds };
}

function diffDrawings(baselineData, targetData, query) {
  const { diffKind = 'all', offset = 0, limit = 12, endpointTolerance = 1e-6, gapTolerance = 0.1 } = query;
  if (!['all', 'hatches', 'introduced_open', 'resolved_open', 'detached_tjunctions'].includes(diffKind)) {
    throw new Error('diffKind 须为 all、hatches、introduced_open、resolved_open 或 detached_tjunctions。');
  }
  const beforeScope = filterScope(baselineData, query);
  const afterScope = filterScope(targetData, query);
  const beforeTopo = auditEndpoints(beforeScope.items.map(i => i.e), { endpointTolerance, gapTolerance, topologyKind: 'open' });
  const afterTopo = auditEndpoints(afterScope.items.map(i => i.e), { endpointTolerance, gapTolerance, topologyKind: 'open' });
  const keyOf = ep => ep.handle + ':' + ep.end;
  const beforeOpenMap = new Map(beforeTopo.findings.map(ep => [keyOf(ep), ep]));
  const afterOpenMap = new Map(afterTopo.findings.map(ep => [keyOf(ep), ep]));
  const introducedOpen = afterTopo.findings.filter(ep => !beforeOpenMap.has(keyOf(ep)));
  const resolvedOpen = beforeTopo.findings.filter(ep => !afterOpenMap.has(keyOf(ep)));
  const afterTJunctionSet = new Set(afterTopo.tJunctions.map(t => keyOf(t.endpoint)));
  const detachedTJunctions = beforeTopo.tJunctions.filter(t => afterOpenMap.has(keyOf(t.endpoint)) && !afterTJunctionSet.has(keyOf(t.endpoint)));

  const beforeHatches = new Map(beforeScope.items.filter(i => i.e.type === 'HATCH').map(i => [i.e.handle, i.e]));
  const afterHatches = new Map(afterScope.items.filter(i => i.e.type === 'HATCH').map(i => [i.e.handle, i.e]));
  const nearNum = (a, b) => a === b || (finite(a) && finite(b) && Math.abs(a - b) <= 1e-6);
  const sameBox = (a, b) => (!a && !b) || (Array.isArray(a) && Array.isArray(b) && a.length === 4 && a.every((v, i) => nearNum(v, b[i])));
  const changedHatches = [];
  const removedHatches = [];
  for (const [handle, prev] of beforeHatches) {
    const next = afterHatches.get(handle);
    if (!next) { removedHatches.push(handle); continue; }
    if (prev.hatchAssociative !== next.hatchAssociative || !sameBox(prev.hatchBox, next.hatchBox)
        || !nearNum(prev.hatchArea, next.hatchArea)) {
      const b0 = prev.hatchBox, b1 = next.hatchBox;
      changedHatches.push({
        handle,
        associative: prev.hatchAssociative === next.hatchAssociative ? next.hatchAssociative : { before: prev.hatchAssociative, after: next.hatchAssociative },
        ...(b0 && b1 ? {
          boxDelta: [rounded(b1[0] - b0[0]), rounded(b1[1] - b0[1]), rounded(b1[2] - b0[2]), rounded(b1[3] - b0[3])],
          boxAfter: b1.map(rounded),
        } : {}),
        ...(finite(prev.hatchArea) && finite(next.hatchArea) ? { areaBefore: rounded(prev.hatchArea), areaAfter: rounded(next.hatchArea) } : {}),
      });
    }
  }
  const addedHatches = [...afterHatches.keys()].filter(handle => !beforeHatches.has(handle));

  const summary = {
    baselineDrawing: baselineData.drawing,
    drawing: targetData.drawing,
    section: 'diff',
    diffKind,
    entityCountBefore: beforeScope.count,
    entityCountAfter: afterScope.count,
    topologyDiff: {
      beforeOpenCount: beforeTopo.openEndpointCount,
      afterOpenCount: afterTopo.openEndpointCount,
      introducedOpenCount: introducedOpen.length,
      resolvedOpenCount: resolvedOpen.length,
      beforeTJunctionCount: beforeTopo.tJunctionCount,
      afterTJunctionCount: afterTopo.tJunctionCount,
      detachedTJunctionCount: detachedTJunctions.length,
    },
    hatchDiff: {
      beforeCount: beforeHatches.size,
      afterCount: afterHatches.size,
      changedCount: changedHatches.length,
      addedCount: addedHatches.length,
      removedCount: removedHatches.length,
      addedHatches: addedHatches.slice(0, 20),
      removedHatches: removedHatches.slice(0, 20),
    },
  };

  if (diffKind === 'hatches') return page(summary, changedHatches, offset, limit);
  if (diffKind === 'introduced_open') return page(summary, introducedOpen, offset, limit);
  if (diffKind === 'resolved_open') return page(summary, resolvedOpen, offset, limit);
  if (diffKind === 'detached_tjunctions') return page(summary, detachedTJunctions, offset, limit);
  return {
    ...summary,
    introducedOpenSample: introducedOpen.slice(0, 8),
    resolvedOpenSample: resolvedOpen.slice(0, 8),
    detachedTJunctionsSample: detachedTJunctions.slice(0, 8),
    changedHatchesSample: changedHatches.slice(0, 8),
  };
}

function findOuterFrame(items) {
  let best = null;
  let bestArea = 0;
  for (const { e, box } of items) {
    if (e.type !== 'LWPOLYLINE' || !e.closed || !Array.isArray(e.vertices) || e.vertices.length !== 4
        || e.vertices.some(v => v.bulge)) continue;
    const xs = new Set(e.vertices.map(v => Number(v.x.toFixed(3))));
    const ys = new Set(e.vertices.map(v => Number(v.y.toFixed(3))));
    if (xs.size !== 2 || ys.size !== 2) continue;
    const area = (box[2] - box[0]) * (box[3] - box[1]);
    if (area > bestArea) {
      bestArea = area;
      best = { handle: e.handle, layer: e.layer, box };
    }
  }
  return best;
}

function auditDrawing(data, query, scope) {
  const { items, layers, count, countWithoutBounds } = scope;
  const allBox = items.reduce((acc, item) => merge(acc, item.box), undefined);
  const fullW = allBox ? allBox[2] - allBox[0] : 0;
  const fullH = allBox ? allBox[3] - allBox[1] : 0;

  const proxyByLayer = new Map();
  const proxyByClass = new Map();
  const proxySample = [];
  let degenerateBoxCount = 0;
  let proxyCount = 0;
  const mirroredTexts = [];

  for (const { e, box } of items) {
    if (e.type === 'ACAD_PROXY_ENTITY') {
      proxyCount++;
      tally(proxyByLayer, e.layer);
      tally(proxyByClass, e.originalClassName || e.originalDxfName || 'unknown');
      const isDegenerate = fullW > 0 && fullH > 0
        && (box[2] - box[0]) >= fullW * 0.75 && (box[3] - box[1]) >= fullH * 0.75;
      if (isDegenerate) degenerateBoxCount++;
      if (proxySample.length < 15) {
        proxySample.push({
          handle: e.handle, layer: e.layer,
          ...(e.originalClassName ? { originalClassName: e.originalClassName } : {}),
          ...(e.applicationDescription ? { applicationDescription: e.applicationDescription } : {}),
          box: box.map(rounded),
          ...(isDegenerate ? { degenerateBox: true } : {}),
        });
      }
    }
    if (e.type === 'TEXT' && (e.mirroredInX || e.mirroredInY)) {
      mirroredTexts.push({ handle: e.handle, type: 'TEXT', layer: e.layer, text: e.text,
        mirroredInX: Boolean(e.mirroredInX), mirroredInY: Boolean(e.mirroredInY), position: e.position });
    }
    if (e.type === 'INSERT') {
      if (e.isMirrored || (e.scale && e.scale.x * e.scale.y < 0)) {
        mirroredTexts.push({ handle: e.handle, type: 'INSERT', layer: e.layer, blockName: e.blockName,
          scale: e.scale, position: e.position });
      }
      for (const att of e.attributes ?? []) {
        if (att.mirroredInX || att.mirroredInY) {
          mirroredTexts.push({ handle: e.handle, attributeHandle: att.handle, type: 'INSERT_ATTRIBUTE',
            layer: e.layer, blockName: e.blockName, tag: att.tag, text: att.text,
            mirroredInX: Boolean(att.mirroredInX), mirroredInY: Boolean(att.mirroredInY), position: att.position });
        }
      }
    }
  }

  const frame = findOuterFrame(items);
  let outsideFrame = null;
  if (frame) {
    const tol = 1.0;
    const fb = frame.box;
    const outByLayer = new Map();
    const outByType = new Map();
    const outHandles = [];
    let outCount = 0;
    for (const { e, box } of items) {
      if (e.handle === frame.handle) continue;
      if (box[0] < fb[0] - tol || box[1] < fb[1] - tol || box[2] > fb[2] + tol || box[3] > fb[3] + tol) {
        outCount++;
        tally(outByLayer, e.layer);
        tally(outByType, e.type);
        if (outHandles.length < 20) outHandles.push(e.handle);
      }
    }
    outsideFrame = {
      frameHandle: frame.handle, frameLayer: frame.layer, frameBox: fb.map(rounded),
      count: outCount, byLayer: Object.fromEntries(outByLayer), byType: Object.fromEntries(outByType),
      sampleHandles: outHandles,
    };
  }

  const topo = auditEndpoints(items.map(i => i.e), query);
  const usedLayerSet = new Set([...layers.keys()].map(l => l.toLowerCase()));
  const unusedLayers = (data.layers ?? []).filter(l => !usedLayerSet.has(l.name.toLowerCase())).map(l => l.name);
  const offOrFrozenLayers = (data.layers ?? []).filter(l => l.off || l.frozen).map(l => l.name);

  return {
    drawing: data.drawing,
    section: 'audit',
    entityCount: count,
    missingBoundsInScope: countWithoutBounds,
    proxies: {
      count: proxyCount,
      degenerateBoxCount,
      byLayer: Object.fromEntries(proxyByLayer),
      byClass: Object.fromEntries(proxyByClass),
      sample: proxySample,
    },
    mirroredTexts: {
      count: mirroredTexts.length,
      items: mirroredTexts.slice(0, 20),
    },
    outsideFrame,
    topology: {
      openEndpointCount: topo.openEndpointCount,
      nearGapCount: topo.nearGapCount,
      tJunctionCount: topo.tJunctionCount,
    },
    layers: {
      totalLayers: data.layers?.length ?? 0,
      usedLayerCount: layers.size,
      unusedLayers: unusedLayers.slice(0, 30),
      offOrFrozenLayers,
    },
  };
}

export function validateAnalysisQuery(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) throw new Error('analysis 须为对象。');
  const { section = 'summary', offset = 0, limit = 6, excludeLayers = [], window, orientation, group } = query;
  if (!sections.includes(section) || (orientation !== undefined && !directions.has(orientation))
      || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20
      || !Array.isArray(excludeLayers) || excludeLayers.some(layer => typeof layer !== 'string')) {
    throw new Error('analysis 的 section、orientation、分页或图层参数无效。');
  }
  if (window !== undefined) validateWindow(window);
  if (query.gap !== undefined && (!finite(query.gap) || query.gap < 0)) throw new Error('gap 须为有限非负数。');
  return { section, offset, limit, excludeLayers, window, orientation, group };
}

export function analyzeDrawing(data, query = {}, baselineData) {
  const { section, offset, limit, orientation, group } = validateAnalysisQuery(query);
  if (section === 'diff') {
    if (!baselineData) throw new Error('section="diff" 须提供 baselineDwgPath 或 baselineJsonPath。');
    return diffDrawings(baselineData, data, query);
  }
  const scope = filterScope(data, query);
  if (section === 'audit') return auditDrawing(data, query, scope);
  const { blockReference, items, unavailable, types, layers, count, countWithoutBounds } = scope;
  const base = { drawing: data.drawing, coordinates: blockReference === undefined ? 'WCS_XY' : 'block_definition_XY',
    ...(blockReference === undefined ? {} : { blockReference }), section };
  if (section === 'topology') {
    if (baselineData) return diffDrawings(baselineData, data, { ...query, diffKind: query.diffKind ?? (query.topologyKind === 't_junctions' ? 'detached_tjunctions' : 'all') });
    const { findings, tJunctions: _, ...audit } = auditEndpoints(items.map(item => item.e), query);
    return page({ ...base, ...audit, missingBoundsInScope: countWithoutBounds }, findings, offset, limit);
  }
  const byLayer = [...layers.values()].sort(byCount).map(row => ({ ...row, box: row.box?.map(rounded) }));
  if (section === 'layers') return page(base, byLayer, offset, limit);
  const lines = items.filter(item => item.e.type === 'LINE').map(lineSummary)
    .filter(line => !orientation || line.orientation === orientation).sort((a, b) => b.length - a.length);
  if (section === 'lines') return page(base, lines, offset, limit);
  const radii = radiusSummary(items);
  if (section === 'radii') return page(base, radii, offset, limit);
  const geometry = items.filter(item => outline.has(item.e.type));
  const sizes = geometry.map(({ box }) => Math.max(box[2] - box[0], box[3] - box[1])).sort((a, b) => a - b);
  const gap = query.gap ?? rounded((sizes[Math.floor(sizes.length / 2)] ?? 0) / 5);
  const groups = clusterByBox(geometry, gap);
  const clusterInfo = { gap, grouping: 'XY_bbox_proximity', ...(groups ? { groupCount: groups.length }
    : { groupingSkipped: '实体过于密集，请缩小 window 或调整 gap。' }) };
  if (section === 'groups') return page({ ...base, ...clusterInfo }, groups?.map(groupSummary) ?? [], offset, limit);
  if (section === 'members') {
    if (!groups || !Number.isSafeInteger(group) || group < 1 || group > groups.length) throw new Error('请使用 groups 返回的有效分组编号。');
    return page({ ...base, ...clusterInfo, group }, groups[group - 1].members.map(e => ({
      handle: e.handle, layer: e.layer, type: e.type,
    })), offset, limit);
  }
  return { ...base, entityCount: count, types: Object.fromEntries(types),
    missingBoundsInScope: countWithoutBounds, missingBoundsByType: Object.fromEntries(unavailable),
    geometryCount: geometry.length, geometryBox: geometry.reduce((bounds, item) => merge(bounds, item.box), undefined)?.map(rounded),
    layerCount: layers.size, layers: byLayer.slice(0, 6),
    ...(byLayer.length > 6 ? { layersTruncated: true } : {}),
    ...clusterInfo, groups: groups?.slice(0, 4).map(groupSummary),
    longestLines: ['horizontal', 'vertical'].flatMap(dir => lines.filter(line => line.orientation === dir).slice(0, 2)),
    radii: radii.slice(0, 5) };
}
