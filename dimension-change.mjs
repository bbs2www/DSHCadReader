import { canonicalHandle } from './geometry-edit.mjs';

export const dimensionChangesSchema = {
  type: 'array', minItems: 1, maxItems: 20,
  description: '按标注 Handle 或唯一原测量值改几何。独立视图用多项。单位沿用 DWG。',
  items: {
    type: 'object', additionalProperties: false,
    properties: {
      handle: { type: 'string', description: 'DIMENSION 的 Handle。' },
      geometryHandle: { type: 'string', description: '无标注时选 LINE、CIRCLE 或 ARC。圆和圆弧须指定 radius 或 diameter。' },
      oldValue: { type: 'number', description: '原始测量值，用于筛选或核对。' },
      newValue: { type: 'number', exclusiveMinimum: 0 },
      layer: { type: 'string' },
      kind: { type: 'string', enum: ['rotated', 'aligned', 'radius', 'diameter'] },
      keep: { type: 'string', enum: ['first', 'second', 'center'],
        description: '线性尺寸固定首端、末端或中点。默认 first。圆心始终固定。' },
    },
    required: ['newValue'],
  },
};

const tolerance = 1e-6;
const linear = new Set(['rotated', 'aligned']);
const radial = new Set(['diameter', 'radius']);
const near = (a, b) => Math.abs(a - b) <= tolerance;
const subtract = (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
const scale = (p, n) => ({ x: p.x * n, y: p.y * n, z: p.z * n });
const midpoint = (a, b) => scale(add(a, b), 0.5);
const length = p => Math.hypot(p.x, p.y, p.z);
const same = (a, b) => length(subtract(a, b)) <= tolerance;
const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;
const shapePoints = e => e.type === 'LINE' ? [e.start, e.end] : e.type === 'LWPOLYLINE' ? e.vertices : [];
const isRound = e => e.type === 'CIRCLE' || e.type === 'ARC';

function linearAxis(d) {
  if (d.kind === 'rotated') return { x: Math.cos(d.rotation), y: Math.sin(d.rotation), z: 0 };
  const diff = subtract(d.second, d.first);
  if (!near(diff.z, 0) || length(diff) <= tolerance) throw new Error('仅支持有效的平面线性端点。');
  return scale(diff, 1 / length(diff));
}

function select(entities, change) {
  const { handle, geometryHandle, oldValue, layer, kind, keep } = change;
  if (!Number.isFinite(change.newValue) || change.newValue <= 0
      || (oldValue !== undefined && !Number.isFinite(oldValue))
      || (keep !== undefined && !['first', 'second', 'center'].includes(keep))
      || (kind !== undefined && !linear.has(kind) && !radial.has(kind))
      || (layer !== undefined && (typeof layer !== 'string' || !layer.trim()))
      || [handle, geometryHandle].filter(value => value !== undefined).length > 1) {
    throw new Error('尺寸选择器或目标值无效。');
  }
  if (geometryHandle !== undefined) {
    const id = canonicalHandle(geometryHandle);
    const geometry = entities.find(e => e.handle === id);
    if (!geometry || (layer && geometry.layer.toLowerCase() !== layer.toLowerCase())) {
      throw new Error('未找到实体 ' + id);
    }
    if (geometry.type === 'LINE' && (!kind || kind === 'aligned')) {
      return { geometry, definition: { kind: 'aligned', first: geometry.start, second: geometry.end },
        measurement: length(subtract(geometry.end, geometry.start)) };
    }
    if (isRound(geometry) && radial.has(kind)) {
      return { geometry, definition: { kind }, measurement: geometry.radius * (kind === 'diameter' ? 2 : 1) };
    }
    throw new Error(id + ' 请指定 LINE 长度，或 CIRCLE/ARC 的 radius、diameter。');
  }
  if (handle === undefined && oldValue === undefined) throw new Error('请指定 handle、geometryHandle 或 oldValue。');
  const id = handle === undefined ? undefined : canonicalHandle(handle);
  const matches = entities.filter(e => e.type === 'DIMENSION' && (!id || e.handle === id)
    && (!layer || e.layer.toLowerCase() === layer.toLowerCase()) && (!kind || e.definition?.kind === kind)
    && (oldValue === undefined || near(e.measurement, oldValue)));
  if (matches.length !== 1) {
    return { status: matches.length ? 'ambiguous' : 'not_found', matched: matches.length,
      candidates: matches.slice(0, 8).map(e => ({
        handle: e.handle, value: e.measurement, kind: e.definition?.kind, layer: e.layer,
        at: e.definition?.linePoint ?? e.definition?.chordPoint,
      })) };
  }
  const dimension = matches[0];
  if (!dimension.definition) throw new Error(dimension.handle + ' 的标注类型缺少可编辑的几何定义。');
  return { dimension, definition: dimension.definition, measurement: dimension.measurement };
}

// Index shared vertices in model space; keep only exact proximity matches.
function pointIndex() {
  const buckets = new Map();
  const cell = p => [p.x, p.y, p.z].map(n => Math.floor(n / tolerance));
  return {
    add(point, value) {
      const key = cell(point).join(',');
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push({ point, value });
    },
    at(point) {
      const [x, y, z] = cell(point);
      const found = [];
      for (const dx of [-1, 0, 1]) for (const dy of [-1, 0, 1]) for (const dz of [-1, 0, 1]) {
        for (const item of buckets.get([x + dx, y + dy, z + dz].join(',')) ?? []) {
          if (same(point, item.point)) found.push(item.value);
        }
      }
      return found;
    },
  };
}

function lineShape([start, end]) {
  return { start, end };
}

function polyShape(vertices, source) {
  return { closed: source.closed, vertices: vertices.map((p, i) => ({ ...p, bulge: source.vertices[i].bulge })) };
}

function shapeOf(type, points, source) {
  return type === 'LINE' ? lineShape(points) : polyShape(points, source);
}

function stretch(lookup, selected, change) {
  const { first, second } = selected.definition;
  if (!near(first.z, second.z)) throw new Error('线性尺寸的两个端点须处于同一水平面。');
  const axis = linearAxis(selected.definition);
  const projected = dot(subtract(second, first), axis);
  if (near(projected, 0) || !near(Math.abs(projected), selected.measurement)) {
    throw new Error('标注与实际几何的投影值不一致。');
  }
  const a = lookup.at(first);
  const b = lookup.at(second);
  if (!a.length || !b.length) throw new Error('找不到标注定义点对应的 LINE/多段线顶点。请用实体 Handle 定位。');
  const connected = new Set();
  const pending = [selected.geometry ?? a[0]];
  for (let index = 0; index < pending.length; index++) {
    const e = pending[index];
    if (connected.has(e)) continue;
    connected.add(e);
    for (const point of shapePoints(e)) {
      for (const item of lookup.at(point)) if (!connected.has(item)) pending.push(item);
    }
  }
  if (!a.every(e => connected.has(e)) || !b.every(e => connected.has(e))) {
    throw new Error('标注跨越独立轮廓，需要明确指定各视图或部件的修改规则。');
  }
  const offset = scale(axis, Math.sign(projected) * (change.newValue - selected.measurement));
  const firstShare = change.keep === 'second' ? -1 : change.keep === 'center' ? -0.5 : 0;
  const move = p => {
    if (!near(p.z, first.z)) return p;
    const pos = dot(subtract(p, first), axis);
    if (near(pos, 0)) return add(p, scale(offset, firstShare));
    if (near(pos, projected)) return add(p, scale(offset, firstShare + 1));
    return p;
  };
  const edits = [];
  for (const entity of connected) {
    const originals = shapePoints(entity);
    const moved = originals.map(move);
    if (originals.every((point, i) => same(point, moved[i]))) continue;
    if (entity.type === 'LWPOLYLINE') {
      const count = originals.length;
      const segments = entity.closed ? count : count - 1;
      for (let i = 0; i < segments; i++) {
        if (!originals[i].bulge) continue;
        const next = (i + 1) % count;
        if (!same(subtract(moved[i], originals[i]), subtract(moved[next], originals[next]))) {
          throw new Error('轮廓 ' + entity.handle + ' 的弧段两端拉伸位移不一致，需要专用联动规则。');
        }
      }
    }
    if (entity.type === 'LINE' && same(...moved)) throw new Error(entity.handle + ' 在修改后成为零长度线。');
    edits.push({ handle: entity.handle, type: entity.type,
      before: shapeOf(entity.type, originals, entity), after: shapeOf(entity.type, moved, entity) });
  }
  return edits;
}

function mergeEdits(previous, next) {
  if (!previous || JSON.stringify(previous.after) === JSON.stringify(next.after)) return next;
  const { handle, type, before } = next;
  if (isRound(next)) throw new Error('多个目标对圆弧 ' + handle + ' 的要求冲突。');
  const offsets = [previous, next].map(edit => shapePoints({ type, ...edit.after }));
  const positions = shapePoints({ type, ...before }).map((point, index) => {
    const [a, b] = offsets.map(points => subtract(points[index], point));
    if (same(a, b)) return add(point, a);
    if (Math.abs(dot(a, b)) > tolerance * Math.max(length(a), length(b), 1)) {
      throw new Error('多个目标对 ' + handle + ' 的同向位移冲突。');
    }
    return add(point, add(a, b));
  });
  if (type === 'LINE' && same(...positions)) throw new Error(handle + ' 合并修改后成为零长度线。');
  return { ...next, after: shapeOf(type, positions, before) };
}

function circleSpec(definition, geometry) {
  const { kind, chordPoint, farChordPoint } = definition;
  if (geometry) return { center: geometry.center, radius: geometry.radius };
  const center = kind === 'diameter' ? midpoint(chordPoint, farChordPoint) : definition.center;
  return { center, radius: length(subtract(chordPoint, center)) };
}

function onCurve(entity, point) {
  const direction = subtract(point, entity.center);
  if (!near(direction.z, 0) || !near(length(direction), entity.radius)) return false;
  if (entity.type === 'CIRCLE') return true;
  const turn = 2 * Math.PI;
  const wrap = angle => (angle % turn + turn) % turn;
  const angle = wrap(Math.atan2(direction.y, direction.x) - entity.startAngle);
  return angle <= wrap(entity.endAngle - entity.startAngle) + 1e-9 || near(angle, turn);
}

function standardPlane(entity) {
  return !entity.normal || same(entity.normal, { x: 0, y: 0, z: 1 });
}

function resizeRound(entities, selected, change) {
  const { definition, geometry } = selected;
  const { center, radius } = circleSpec(definition, geometry);
  const matches = geometry ? [geometry] : entities.filter(e => isRound(e)
    && same(center, e.center) && near(radius, e.radius)
    && (!selected.dimension.associative || e.linkedDimensions?.includes(selected.dimension.handle)));
  if (matches.length !== 1) {
    throw new Error('圆弧几何候选 ' + matches.slice(0, 8).map(e => e.handle).join(', ')
      + '（共 ' + matches.length + ' 个）。请指定 geometryHandle。');
  }
  const entity = matches[0];
  const coincident = entities.find(e => e !== entity && isRound(e) && same(center, e.center) && near(radius, e.radius));
  if (coincident && entities.some(e => e.type === 'DIMENSION' && !e.associative && radial.has(e.definition?.kind)
      && same(center, circleSpec(e.definition).center) && near(radius, circleSpec(e.definition).radius))) {
    throw new Error('重合曲线 ' + entity.handle + '、' + coincident.handle + ' 共享非关联标注位置，需要明确标注归属。');
  }
  if (!standardPlane(entity)) throw new Error('圆弧 ' + entity.handle + ' 的法向量超出平面改尺寸支持范围。');
  const joints = entities.filter(e => shapePoints(e).some(p => onCurve(entity, p)));
  if (joints.length) throw new Error('圆弧边界连接 ' + joints.slice(0, 8).map(e => e.handle).join(', ')
    + '，需要明确连接件如何联动。');
  const before = { center: entity.center, radius: entity.radius,
    ...(entity.type === 'ARC' ? { startAngle: entity.startAngle, endAngle: entity.endAngle } : {}) };
  return { handle: entity.handle, type: entity.type, before,
    after: { ...before, radius: change.newValue / (definition.kind === 'diameter' ? 2 : 1) } };
}

function annotationPlan(entity, points, rounds, nativeLinks, overrideDisplayText = new Set()) {
  const { handle, definition: d, measurement } = entity;
  const planned = (newMeasurement, definition, translation) => {
    if (entity.dimensionText && !entity.dimensionText.includes('<>') && !overrideDisplayText.has(handle)) {
      const kindLabel = entity.associative ? '原生关联标注' : '几何联动标注（非原生关联）';
      throw new Error(`${kindLabel} ${handle} 的显示文字 "${entity.dimensionText}" 已覆盖实际测量值，请在 dimensions 中显式指定保留 <> 的 displayText。`);
    }
    if (entity.associative && !nativeLinks.has(handle)) {
      throw new Error('标注 ' + handle + ' 的原生关联未解析，无法核对自动联动。');
    }
    return { handle, expectedMeasurement: measurement, newMeasurement,
      ...(entity.associative ? {} : translation ? { translation } : { definition }) };
  };
  if (linear.has(d?.kind)) {
    const first = points.at(d.first)[0] ?? d.first;
    const second = points.at(d.second)[0] ?? d.second;
    if (same(first, d.first) && same(second, d.second)) return;
    const u = subtract(first, d.first);
    const v = subtract(second, d.second);
    if (same(u, v)) return planned(measurement, undefined, u);
    const axis = linearAxis(d);
    const value = d.kind === 'rotated' ? Math.abs(dot(subtract(second, first), axis)) : length(subtract(second, first));
    if (value <= tolerance) throw new Error('标注 ' + handle + ' 修改后成为零尺寸。');
    const newAxis = d.kind === 'rotated' ? axis : linearAxis({ ...d, first, second });
    const normal = a => ({ x: -a.y, y: a.x, z: 0 });
    const offset = dot(subtract(d.linePoint, d.first), normal(axis));
    const linePoint = add(first, scale(normal(newAxis), offset));
    return planned(value, { kind: d.kind, first, second, linePoint });
  }
  if (radial.has(d?.kind)) {
    const { center, radius } = circleSpec(d);
    const matches = rounds.filter(edit => same(edit.before.center, center) && near(edit.before.radius, radius));
    if (!matches.length) return;
    const round = matches[0];
    if (matches.some(edit => !same(edit.after.center, round.after.center) || !near(edit.after.radius, round.after.radius))) {
      throw new Error('标注 ' + handle + ' 对应多个目标不同的圆形实体，请显式指定标注修订。');
    }
    const factor = round.after.radius / radius;
    const move = point => add(round.after.center, scale(subtract(point, center), factor));
    const definition = d.kind === 'diameter'
      ? { kind: d.kind, chordPoint: move(d.chordPoint), farChordPoint: move(d.farChordPoint) }
      : { kind: d.kind, center: round.after.center, chordPoint: move(d.chordPoint) };
    return planned(round.after.radius * (d.kind === 'diameter' ? 2 : 1), definition);
  }
}

export function buildDimensionChanges(data, changes) {
  if (!Array.isArray(changes) || !changes.length || changes.length > 20
      || changes.some(change => !change || typeof change !== 'object')) {
    throw new Error('changes 须含 1 至 20 项尺寸。');
  }
  const { entities } = data;
  const selected = changes.map(change => select(entities, change));
  const unresolved = selected.flatMap((target, index) => target.status ? [{ index, ...target }] : []);
  if (unresolved.length) return { unresolved };
  const lookup = pointIndex();
  for (const entity of entities) for (const point of shapePoints(entity)) lookup.add(point, entity);
  const edits = new Map();
  for (const [index, target] of selected.entries()) {
    const change = changes[index];
    if (change.oldValue !== undefined && !near(change.oldValue, target.measurement)) throw new Error('几何原值与 oldValue 不一致。');
    if (near(change.newValue, target.measurement)) throw new Error('目标尺寸与现有测量值相同。');
    const kind = target.definition.kind;
    const group = linear.has(kind) ? stretch(lookup, target, change)
      : radial.has(kind) ? [resizeRound(entities, target, change)] : [];
    if (!group.length) throw new Error('目标尺寸缺少可安全修改的几何。');
    for (const edit of group) {
      edits.set(edit.handle, mergeEdits(edits.get(edit.handle), edit));
    }
  }
  const geometry = [...edits.values()];
  const dimensions = planAffectedDimensions(entities, geometry, { requireIsolatedLinear: true });
  const targets = selected.map((target, index) => {
    const handle = target.dimension?.handle ?? target.geometry.handle;
    const after = changes[index].newValue;
    if (target.dimension && !dimensions.some(edit => edit.handle === handle && near(edit.newMeasurement, after))) {
      throw new Error('目标标注 ' + handle + ' 与修改后的几何测量不一致。');
    }
    return { handle, kind: target.definition.kind, before: target.measurement, after };
  });
  return { geometry, dimensions, targets };
}

export function planAffectedDimensions(entities, geometry, { explicit = new Set(), overrideDisplayText = new Set(), requireIsolatedLinear = false } = {}) {
  const points = pointIndex();
  for (const { type, before, after } of geometry) {
    const positions = shapePoints({ type, ...after });
    for (const [i, original] of shapePoints({ type, ...before }).entries()) {
      const { x, y, z } = positions[i];
      if (!same(original, positions[i])) {
        const next = { x, y, z };
        if (points.at(original).some(p => !same(p, next))) throw new Error('共用轮廓端点的目标位置冲突。');
        points.add(original, next);
      }
    }
  }
  const rounds = geometry.filter(isRound);
  const connectedRound = requireIsolatedLinear && entities.find(entity => isRound(entity) && standardPlane(entity)
    && geometry.some(edit => shapePoints({ ...edit.before, type: edit.type })
      .some(p => onCurve(entity, p) && points.at(p).length)));
  if (connectedRound) throw new Error('拉伸边界连到圆弧 ' + connectedRound.handle + '，需要明确曲线联动规则。');
  const edited = new Set(geometry.map(edit => edit.handle));
  const nativeLinks = new Set(entities.filter(e => edited.has(e.handle)).flatMap(e => e.linkedDimensions ?? []));
  return entities.filter(e => e.type === 'DIMENSION' && !explicit.has(e.handle))
    .flatMap(entity => annotationPlan(entity, points, rounds, nativeLinks, overrideDisplayText) ?? []);
}
