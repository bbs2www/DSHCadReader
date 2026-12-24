import { canonicalHandle } from './edit-schemas.mjs';
import { extent, inWindow, validateWindow, windowSchema } from './drawing-bounds.mjs';

export const geometryRulesSchema = {
  type: 'array', minItems: 1, maxItems: 100,
  description: '按 Handle 或窗口筛选刚性平移一簇实体或局部拉伸（自动联动标注定义点，无需手算坐标）。传 window 时选内部端点或顶点，完全在窗口内的圆/圆弧/块自动整体平移；window 筛选默认跳过 ACAD_PROXY_ENTITY（需移动代理实体时显式传入 handles 或 types:["ACAD_PROXY_ENTITY"]）。',
  items: {
    type: 'object', additionalProperties: false, required: ['dx', 'dy'],
    properties: {
      handles: { type: 'array', minItems: 1, items: { type: 'string' } },
      types: { type: 'array', minItems: 1, items: { type: 'string' }, description: '省略 handles 时可按 DXF 类型筛选窗口内实体。' },
      excludeTypes: { type: 'array', minItems: 1, items: { type: 'string' }, description: '省略 handles 时排除指定 DXF 类型。' },
      layers: { type: 'array', minItems: 1, items: { type: 'string' }, description: '省略 handles 时可按图层筛选窗口内实体。' },
      excludeLayers: { type: 'array', minItems: 1, items: { type: 'string' }, description: '省略 handles 时排除指定图层（如跳过 7标注层）。' },
      dx: { type: 'number' }, dy: { type: 'number' }, window: windowSchema,
    },
  },
};

function selectPoint(point, window) {
  return !window || inWindow([point.x, point.y, point.x, point.y], window);
}

function samePoint(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z ?? 0) - (b.z ?? 0)) <= 1e-8;
}

function sumContainedRuleOffset(entity, rules, onMatch) {
  const box = extent(entity);
  let dx = 0, dy = 0;
  for (const rule of rules) {
    if (rule.window) {
      if (!box) throw new Error(entity.type + ' ' + entity.handle + ' 缺少有效范围，请使用无 window 的整体平移。');
      if (!inWindow(box, rule.window, 'contains')) {
        if (inWindow(box, rule.window, 'intersects')) {
          throw new Error(entity.type + ' ' + entity.handle + ' 部分跨越窗口边界，请使用整体平移或调整窗口。');
        }
        continue;
      }
    }
    onMatch(rule.index);
    dx += rule.dx;
    dy += rule.dy;
  }
  return { dx, dy };
}

function stringFilterSet(values, label, normalize) {
  if (values === undefined) return null;
  if (!Array.isArray(values) || !values.length || values.some(v => typeof v !== 'string' || !v.trim())) {
    throw new Error(`rules.${label} 须为非空字符串数组。`);
  }
  return new Set(values.map(v => normalize(v.trim())));
}

function applyRules(entity, rules, onMatch) {
  const move = point => {
    let x = point.x, y = point.y;
    for (const { dx, dy, window, index } of rules) {
      if (!selectPoint(point, window)) continue;
      onMatch(index);
      x += dx;
      y += dy;
    }
    return { ...point, x, y };
  };
  const { handle, type } = entity;
  let before, after;
  let changed = false;
  if (type === 'LINE') {
    before = { start: entity.start, end: entity.end };
    after = { start: move(entity.start), end: move(entity.end) };
    changed = !samePoint(before.start, after.start) || !samePoint(before.end, after.end);
  } else if (type === 'LWPOLYLINE') {
    before = { closed: entity.closed, vertices: entity.vertices };
    const movedVertices = entity.vertices.map(move);
    if (rules.some(rule => rule.window)) {
      const count = entity.vertices.length;
      const segments = entity.closed ? count : count - 1;
      for (let i = 0; i < segments; i++) {
        if (!entity.vertices[i].bulge) continue;
        const next = (i + 1) % count;
        const dx1 = movedVertices[i].x - entity.vertices[i].x;
        const dy1 = movedVertices[i].y - entity.vertices[i].y;
        const dx2 = movedVertices[next].x - entity.vertices[next].x;
        const dy2 = movedVertices[next].y - entity.vertices[next].y;
        if (Math.hypot(dx1 - dx2, dy1 - dy2) > 1e-8) {
          throw new Error(handle + ' 的弧段两端位移不一致，需要明确其目标几何。');
        }
      }
    }
    after = { ...before, vertices: movedVertices };
    changed = before.vertices.some((pt, i) => !samePoint(pt, movedVertices[i]));
  } else if (type === 'CIRCLE' || type === 'ARC') {
    const { dx, dy } = sumContainedRuleOffset(entity, rules, onMatch);
    before = { center: entity.center, radius: entity.radius,
      ...(type === 'ARC' ? { startAngle: entity.startAngle, endAngle: entity.endAngle } : {}) };
    after = { ...before, center: { ...entity.center, x: entity.center.x + dx, y: entity.center.y + dy } };
    changed = !samePoint(before.center, after.center);
  } else {
    throw new Error(handle + ' 的 ' + type + ' 类型暂不支持该移动规则。');
  }
  if (changed) return { handle, type, before, after };
}

export function resolveHatchWindow(entity, dx, dy, window, dissociate = false) {
  const { handle, hatchAssociative, hatchBox, hatchPolygons } = entity;
  const shouldDissociate = Boolean(dissociate && hatchAssociative);
  if (hatchAssociative && !dissociate) {
    throw new Error('HATCH ' + handle + ' 为关联填充，请通过 hatchBoundaryHandles 修改源边界，或在 hatches 中传 dissociate:true（或顶层 dissociateHatches:true）。');
  }
  if (!hatchBox) throw new Error('HATCH ' + handle + ' 需要可读取的填充边界。');
  if (!window) return { handle, x: dx, y: dy, ...(shouldDissociate ? { dissociate: true } : {}) };
  validateWindow(window);
  if (!hatchPolygons?.length) throw new Error('HATCH ' + handle + ' 局部拉伸仅支持闭合、直边填充轮廓。');
  const points = hatchPolygons.flat();
  const indices = points.flatMap((point, i) => selectPoint(point, window) ? [i] : []);
  if (!indices.length) return;
  return { handle, x: dx, y: dy, ...(indices.length === points.length ? {} : { indices }), ...(shouldDissociate ? { dissociate: true } : {}) };
}

export function resolveHatchSelection(entities, item, defaultDissociate = false) {
  const { handle: rawHandle, dx, dy, window, windowMode = 'contains', dissociate } = item ?? {};
  const allowDissociate = dissociate !== undefined ? Boolean(dissociate) : Boolean(defaultDissociate);
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    throw new Error('hatches 每项须提供有效的 dx、dy 位移。');
  }
  if (rawHandle !== undefined) {
    const handle = canonicalHandle(rawHandle);
    const entity = entities.find(e => e.handle === handle);
    if (entity?.type !== 'HATCH') throw new Error('在模型空间找不到 HATCH ' + handle + '。');
    const resolved = resolveHatchWindow(entity, dx, dy, window, allowDissociate);
    return resolved ? [resolved] : [];
  }
  if (window === undefined) {
    throw new Error('hatches 每项须提供 handle 或 window。');
  }
  validateWindow(window);
  if (windowMode !== 'contains' && windowMode !== 'intersects') {
    throw new Error('hatches.windowMode 须为 contains 或 intersects。');
  }
  const matched = entities.filter(e => e.type === 'HATCH' && e.hatchBox && inWindow(e.hatchBox, window, windowMode));
  if (!matched.length) {
    throw new Error(`在指定窗口内未找到可移动的 HATCH（windowMode: ${windowMode}）。`);
  }
  return matched.map(entity => resolveHatchWindow(entity, dx, dy, undefined, allowDissociate));
}

function planHatch(entity, rules, defaultDissociate = false) {
  if (rules.length > 1) throw new Error('HATCH ' + entity.handle + ' 一次只能指定一组位移。');
  const { dx, dy, window } = rules[0];
  return resolveHatchWindow(entity, dx, dy, window, defaultDissociate);
}

const generalMovableTypes = new Set(['INSERT', 'ACAD_PROXY_ENTITY', 'SPLINE', 'ELLIPSE', 'SOLID', 'POINT']);

export function buildRuleEdits(data, rules, { dissociateHatches = false } = {}) {
  if (!Array.isArray(rules) || !rules.length || rules.length > 100) throw new Error('rules 须含 1 至 100 条规则。');
  const selected = new Map();
  const entities = new Map(data.entities.map(entity => [entity.handle, entity]));
  for (const [index, rule] of rules.entries()) {
    const { handles, types, excludeTypes, layers, excludeLayers, dx, dy, window } = rule ?? {};
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) {
      throw new Error('规则须给出非零的二维位移。');
    }
    if (window !== undefined) validateWindow(window);
    let targetHandles;
    if (handles !== undefined) {
      if (!Array.isArray(handles) || !handles.length) throw new Error('rules.handles 须为非空数组。');
      targetHandles = [...new Set(handles.map(canonicalHandle))];
    } else if (window !== undefined) {
      const typeSet = stringFilterSet(types, 'types', s => s.toUpperCase());
      const excludeTypeSet = stringFilterSet(excludeTypes, 'excludeTypes', s => s.toUpperCase());
      const layerSet = stringFilterSet(layers, 'layers', s => s.toLowerCase());
      const excludeLayerSet = stringFilterSet(excludeLayers, 'excludeLayers', s => s.toLowerCase());
      const includeProxy = Boolean(typeSet?.has('ACAD_PROXY_ENTITY'));
      targetHandles = data.entities.filter(e => {
        if (e.type === 'DIMENSION' || e.type === 'HATCH') return false;
        if (e.type === 'ACAD_PROXY_ENTITY' && !includeProxy) return false;
        if (typeSet && !typeSet.has(e.type)) return false;
        if (excludeTypeSet?.has(e.type)) return false;
        if (layerSet && !layerSet.has(e.layer.toLowerCase())) return false;
        if (excludeLayerSet?.has(e.layer.toLowerCase())) return false;
        const box = extent(e);
        return box && inWindow(box, window, 'intersects');
      }).map(e => e.handle);
    } else {
      throw new Error('规则须提供 handles 或 window。');
    }
    for (const handle of targetHandles) {
      if (!entities.has(handle)) throw new Error('规则 ' + (index + 1) + ' 在模型空间中找不到 Handle ' + handle);
      if (!selected.has(handle)) selected.set(handle, []);
      selected.get(handle).push({ dx, dy, window, index });
    }
  }
  const geometry = [], hatches = [], textMoves = [], entityMoves = [];
  const matchedHandles = new Set();
  const matchedRules = new Set();
  for (const [handle, applicable] of selected) {
    const entity = entities.get(handle);
    const onMatch = index => {
      matchedRules.add(index);
      matchedHandles.add(handle);
    };
    if (entity.type === 'HATCH') {
      const hatch = planHatch(entity, applicable, dissociateHatches);
      if (hatch) {
        onMatch(applicable[0].index);
        hatches.push(hatch);
      }
    } else if (entity.type === 'TEXT' || entity.type === 'MTEXT') {
      const offset = applicable.filter(rule => selectPoint(entity.alignmentPoint ?? entity.position, rule.window))
        .reduce((sum, rule) => {
          onMatch(rule.index);
          return { dx: sum.dx + rule.dx, dy: sum.dy + rule.dy };
        }, { dx: 0, dy: 0 });
      if (offset.dx || offset.dy) textMoves.push({ handle, expectedText: entity.text, ...offset });
    } else if (generalMovableTypes.has(entity.type)) {
      const { dx, dy } = sumContainedRuleOffset(entity, applicable, onMatch);
      if (dx || dy) entityMoves.push({ handle, type: entity.type, dx, dy });
    } else {
      const edit = applyRules(entity, applicable, onMatch);
      if (edit) geometry.push(edit);
    }
  }
  const applied = new Set([...geometry, ...hatches, ...textMoves, ...entityMoves].map(edit => edit.handle));
  const unmatchedHandles = [...selected.keys()].filter(handle => !matchedHandles.has(handle));
  const unchangedHandles = [...matchedHandles].filter(handle => !applied.has(handle));
  const zeroMatchRules = rules.flatMap((_, index) => matchedRules.has(index) ? [] : [index + 1]);
  const warnings = [];
  if (unmatchedHandles.length) {
    warnings.push(`规则有 ${unmatchedHandles.length} 个候选实体未命中窗口端点/范围（未移动）：${unmatchedHandles.slice(0, 10).join(', ')}${unmatchedHandles.length > 10 ? ' ...' : ''}`);
  }
  if (unchangedHandles.length) {
    warnings.push(`规则有 ${unchangedHandles.length} 个命中实体净位移为零（未应用）：${unchangedHandles.slice(0, 10).join(', ')}${unchangedHandles.length > 10 ? ' ...' : ''}`);
  }
  if (zeroMatchRules.length) {
    warnings.push(`第 ${zeroMatchRules.join(', ')} 条规则未命中任何实体。`);
  }
  if (!applied.size) {
    const describe = handles => handles.length ? handles.slice(0, 20).join(', ') : '无';
    throw new Error('规则实际位移 0 个实体，批次未保存。未命中 Handle：' + describe(unmatchedHandles)
      + '。命中但净位移为零：' + describe(unchangedHandles) + '。');
  }
  return { geometry, hatches, textMoves, entityMoves, rulesSummary: {
    ruleCount: rules.length, requestedEntityCount: selected.size, matchedEntityCount: matchedHandles.size,
    appliedEntityCount: applied.size, unmatchedHandles, unchangedHandles, zeroMatchRules,
    ...(warnings.length ? { warnings } : {}),
  } };
}
