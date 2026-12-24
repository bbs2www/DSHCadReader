import { canonicalHandle } from './geometry-edit.mjs';
import { planar } from './drawing-bounds.mjs';

const isoA = [[841,1189],[594,841],[420,594],[297,420],[210,297],[148,210],
  [105,148],[74,105],[52,74],[37,52],[26,37]];
const isoB = [[1000,1414],[707,1000],[500,707],[353,500],[250,353],[176,250],
  [125,176],[88,125],[62,88],[44,62],[31,44]];
const ansi = [[8.5,11],[11,17],[17,22],[22,34],[34,44]];
const arch = [[9,12],[12,18],[18,24],[24,36],[36,48]];
const sizes = Object.fromEntries([
  ...isoA.map((size, i) => ['A' + i, size]),
  ...isoB.map((size, i) => ['B' + i, size]),
  ['JIS-B4', [257,364]], ['JIS-B5', [182,257]],
  ...ansi.map((size, i) => ['ANSI-' + 'ABCDE'[i], size.map(inches => inches * 25.4)]),
  ...arch.map((size, i) => ['ARCH-' + 'ABCDE'[i], size.map(inches => inches * 25.4)]),
  ['ARCH-E1', [30 * 25.4, 42 * 25.4]], ['ARCH-E2', [26 * 25.4, 38 * 25.4]], ['ARCH-E3', [27 * 25.4, 39 * 25.4]],
]);
const positive = { type: 'number', exclusiveMinimum: 0 };
const handle = { type: 'string', pattern: '^[0-9A-Fa-f]{1,16}$' };
const viewsSchema = {
  type: 'array', items: {
    type: 'object', properties: { handles: { type: 'array', minItems: 1, items: handle },
      dx: { type: 'number' }, dy: { type: 'number' } },
    required: ['handles', 'dx', 'dy'], additionalProperties: false,
  },
};
export const sheetFormatSchema = {
  type: 'object', additionalProperties: false,
  description: '模型空间矩形图幅转换。自动识别最大图框，等比放置内容并重开核验。可与 text、dimensionOverrides 同批。',
  properties: {
    size: { type: 'string', enum: Object.keys(sizes) },
    widthMm: positive, heightMm: positive,
    orientation: { type: 'string', enum: ['landscape', 'portrait', 'source'],
      description: '标准尺寸默认沿用源图方向。自定义尺寸默认按传入的宽高。' },
    frameHandle: handle,
    unitsPerMm: { ...positive, description: '每毫米对应的绘图单位数。毫米或无单位的图默认 1。' },
    factor: { ...positive, description: '可显式指定几何倍率。省略时自动选择可装入幅面的最大等比倍率。' },
    preserveDimensionValues: { type: 'boolean', default: true },
    skipProxyEntities: { type: 'boolean', description: '可选。为 true 时换幅缩放跳过 ACAD_PROXY_ENTITY（保持原样）。' },
    excludeLayers: { type: 'array', items: { type: 'string' }, description: '可选。换幅缩放时跳过指定图层上的实体。' },
    updateTitle: { type: 'boolean', default: true, description: '更新唯一匹配的图幅和比例单行文字。' },
    viewMoves: viewsSchema,
  },
};

const near = (a, b) => Math.abs(a - b) <= Math.max(1e-8, Math.abs(b) * 1e-12);
const finitePositive = value => Number.isFinite(value) && value > 0;

function rectangle(entity) {
  const vertices = entity?.vertices;
  if (entity?.type !== 'LWPOLYLINE' || !entity.closed || !planar(entity) || vertices?.length !== 4
      || vertices.some(point => point.bulge || !near(point.z, vertices[0].z))) return null;
  const xs = vertices.map(p => p.x), ys = vertices.map(p => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  const width = Math.max(...xs) - x, height = Math.max(...ys) - y;
  if (!(width > 1e-8 && height > 1e-8)) return null;
  const corners = new Set();
  for (let i = 0; i < 4; i++) {
    const p = vertices[i], next = vertices[(i + 1) % 4];
    if (near(p.x, next.x) === near(p.y, next.y)
        || (!near(p.x, x) && !near(p.x, x + width))
        || (!near(p.y, y) && !near(p.y, y + height))) return null;
    corners.add(String(near(p.x, x)) + String(near(p.y, y)));
  }
  if (corners.size !== 4) return null;
  return { entity, x, y, width, height, z: vertices[0].z };
}

function sourceFrame(data, handle, unitsPerMm) {
  if (handle !== undefined) {
    handle = canonicalHandle(handle);
    const found = rectangle(data.entities.find(e => e.handle === handle));
    if (!found) throw new Error('图框 ' + handle + ' 须为 WCS XY 平面的闭合矩形轻量多段线。');
    return found;
  }
  const candidates = data.entities.map(rectangle).filter(Boolean)
    .sort((a, b) => b.width * b.height - a.width * a.height);
  const [first, second] = candidates;
  if (!first || (second && near(first.width * first.height, second.width * second.height))) {
    throw new Error('未能唯一确定外图框，请传入矩形 frameHandle。');
  }
  const tolerances = [Math.max(1e-8, first.width * 1e-8), Math.max(1e-8, first.height * 1e-8)];
  const hasInnerBorder = second && (first.x < second.x + tolerances[0] && first.y < second.y + tolerances[1]
    && first.x + first.width > second.x + second.width - tolerances[0]
    && first.y + first.height > second.y + second.height - tolerances[1]
    && second.width / first.width > 0.8 && second.height / first.height > 0.8);
  const [short, long] = [first.width, first.height].sort((a, b) => a - b).map(value => value / unitsPerMm);
  const commonSize = Object.values(sizes).some(([a, b]) => Math.abs(short - a) < 1e-4 && Math.abs(long - b) < 1e-4);
  if (!hasInnerBorder && !commonSize) throw new Error('无法区分外框、内框和视图，请用 frameHandle 指定外框。');
  return first;
}

function placementMoves(data, frame, groups) {
  if (!Array.isArray(groups)) throw new Error('sheetFormat.viewMoves 须为数组。');
  const entities = new Set(data.entities.map(entity => entity.handle));
  const moves = new Map();
  for (const group of groups) {
    const { handles, dx, dy } = group ?? {};
    if (Object.keys(group ?? {}).some(key => !['handles','dx','dy'].includes(key))
        || !Array.isArray(handles) || !handles.length || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) {
      throw new Error('viewMoves 每组须提供 Handle 列表和非零 DX/DY 位移。');
    }
    for (const value of handles) {
      const handle = canonicalHandle(value);
      if (!entities.has(handle) || handle === frame || moves.has(handle)) {
        throw new Error('viewMoves 的 Handle 不存在、是图框或被重复选择：' + handle);
      }
      moves.set(handle, { handle, dx, dy });
    }
  }
  return [...moves.values()];
}

export function planSheetFormat(data, request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)
      || Object.keys(request).some(key => !Object.hasOwn(sheetFormatSchema.properties, key))) {
    throw new Error('sheetFormat 参数无效。');
  }
  const { size, widthMm, heightMm, orientation, frameHandle, unitsPerMm = [0, 4].includes(data.insunits) ? 1 : undefined,
    factor, preserveDimensionValues = true, skipProxyEntities, excludeLayers, updateTitle = true, viewMoves = [] } = request;
  if (!finitePositive(unitsPerMm)) throw new Error('当前图纸单位须显式提供 unitsPerMm。');
  if (orientation !== undefined && !['landscape','portrait','source'].includes(orientation)
      || typeof preserveDimensionValues !== 'boolean' || typeof updateTitle !== 'boolean') {
    throw new Error('图幅方向、标注补偿或标题栏选项无效。');
  }
  const standard = size !== undefined;
  const key = typeof size === 'string' ? size.trim().toUpperCase() : '';
  if (standard ? (!Object.hasOwn(sizes, key) || widthMm !== undefined || heightMm !== undefined)
    : (!finitePositive(widthMm) || !finitePositive(heightMm))) {
    throw new Error('请选择支持的标准 size，或同时提供自定义 widthMm 和 heightMm。');
  }
  const source = sourceFrame(data, frameHandle, unitsPerMm);
  let [width, height] = standard ? sizes[key] : [widthMm, heightMm];
  const direction = orientation ?? (standard ? 'source' : undefined);
  if (direction) {
    const landscape = direction === 'source' ? source.width >= source.height : direction === 'landscape';
    [width, height] = [landscape ? Math.max(width, height) : Math.min(width, height),
      landscape ? Math.min(width, height) : Math.max(width, height)];
  }
  const targetWidth = width * unitsPerMm, targetHeight = height * unitsPerMm;
  const fit = Math.min(targetWidth / source.width, targetHeight / source.height);
  const scale = factor ?? fit;
  if (!finitePositive(scale) || !finitePositive(fit) || scale > fit * (1 + 1e-12)) {
    throw new Error('缩放倍率无效或超出图幅可容纳的上限 ' + fit + '。');
  }
  const basePoint = { x: source.x + source.width / 2, y: source.y + source.height / 2, z: source.z };
  const vertices = source.entity.vertices.map(point => ({
    x: basePoint.x + (near(point.x, source.x) ? -0.5 : 0.5) * targetWidth,
    y: basePoint.y + (near(point.y, source.y) ? -0.5 : 0.5) * targetHeight,
    z: point.z, bulge: 0,
  }));
  const placements = placementMoves(data, source.entity.handle, viewMoves);
  return {
    modelScale: { factor: scale, basePoint, preserveDimensionValues,
      ...(skipProxyEntities ? { skipProxyEntities: true } : {}),
      ...(excludeLayers ? { excludeLayers } : {}) },
    sheetPlan: { frame: { handle: source.entity.handle, vertices }, placements },
    summary: {
      frameHandle: source.entity.handle, size: standard ? key : 'custom',
      sourceWidth: source.width, sourceHeight: source.height, widthMm: width, heightMm: height,
      unitsPerMm, factor: scale, movedEntityCount: placements.length,
    },
  };
}

export function sheetTitleEdits(data, request, summary, explicitText = []) {
  if (!Array.isArray(explicitText)) throw new Error('text 须为数组。');
  if (request.updateTitle === false) return { text: explicitText, titleNotes: [] };
  const text = [...explicitText];
  const explicit = new Set(text.map(edit => canonicalHandle(edit.handle)));
  const titleNotes = [];
  const update = (label, pattern, replacement) => {
    const candidates = data.entities.filter(e => e.type === 'TEXT' && pattern.test(e.text));
    if (candidates.length !== 1) {
      titleNotes.push(label + '匹配 ' + candidates.length + ' 条单行文字，可用 text 指定 Handle。');
      return;
    }
    const { handle, text: expectedText } = candidates[0];
    if (explicit.has(handle)) return;
    const newText = expectedText.replace(pattern, replacement);
    if (newText !== expectedText) text.push({ handle, expectedText, newText });
  };
  const format = summary.size === 'custom' ? summary.widthMm + '×' + summary.heightMm + ' mm' : summary.size;
  update('图幅', /^(\s*图幅\s*[:：]?\s*)(?:[AB]\d{1,2}|JIS[- ]B[45]|(?:ANSI|ARCH)[- ][A-E][123]?|[\d.]+\s*[x×]\s*[\d.]+\s*(?:mm)?)\s*$/iu,
    (_, prefix) => prefix + format);
  update('比例', /^(\s*比例\s*[:：]?\s*)([\d.]+)\s*[:：]\s*([\d.]+)\s*$/u, (original, prefix, numerator, denominator) => {
    const ratio = Number(numerator) / Number(denominator) * summary.factor;
    if (!finitePositive(ratio)) {
      titleNotes.push('无法计算标题栏比例，可用 text 明确指定。');
      return original;
    }
    const formatted = value => Number(value.toPrecision(8)).toString();
    return prefix + (ratio >= 1 ? formatted(ratio) + ':1' : '1:' + formatted(1 / ratio));
  });
  return { text, titleNotes };
}
