import { canonicalHandle } from './edit-schemas.mjs';
import { extent, inWindow, validateWindow, windowSchema } from './drawing-bounds.mjs';

const textArray = { type: 'array', items: { type: 'string' } };
const queryFields = ['handle', 'type', 'layer', 'colorIndex', 'linetype', 'box', 'textBox', 'text', 'position',
  'start', 'end', 'center', 'radius', 'startAngle', 'endAngle', 'closed', 'vertices',
  'measurement', 'associative', 'dimensionStyle', 'dimensionLinearScale', 'dimensionText', 'definition', 'textPosition', 'linkedDimensions',
  'attributes', 'leaderLines', 'blockName', 'scale', 'isMirrored',
  'mirroredInX', 'mirroredInY', 'originalClassName', 'originalDxfName', 'applicationDescription', 'proxyFlags', 'graphicsMetafileType',
  'hatchAssociative', 'hatchLoops', 'hatchPattern', 'hatchBox', 'hatchArea', 'hatchBoundaryHandles', 'height', 'textStyle', 'rotation', 'alignmentPoint'];
const commonQueryProperties = {
  types: { ...textArray, description: 'DXF 类型，如 ["DIMENSION"] 或 ["LINE","CIRCLE"]。' },
  handles: textArray,
  layer: { type: 'string' },
  window: windowSchema,
  windowMode: { type: 'string', enum: ['intersects', 'contains'], description: '按二维外包范围筛选，默认 intersects。' },
  blockReference: { type: 'string', description: '此前读图时导出过的块参照 Handle。' },
  offset: { type: 'integer', minimum: 0, default: 0 },
};
const vertexQueryProperties = {
  vertexOffset: { type: 'integer', minimum: 0, default: 0, description: '单个 LWPOLYLINE 内的顶点索引。翻实体页用 offset。' },
  vertexLimit: { type: 'integer', minimum: 1, maximum: 200, default: 12 },
};
export const drawingQuerySchema = {
  description: '按类型、Handle、图层或块筛选。用 offset=上次的 nextOffset 翻实体页。按模式限制单页 limit：完整实体 1–20、指定 fields 1–200、handlesOnly:true 1–500。',
  oneOf: [
    {
      title: '完整实体模式（limit 上限 20）',
      type: 'object',
      properties: {
        ...commonQueryProperties,
        ...vertexQueryProperties,
        handlesOnly: { type: 'boolean', const: false },
        limit: { type: 'integer', minimum: 1, maximum: 20, default: 6, description: '完整实体单页条数（1–20，默认 6）。' },
      },
      additionalProperties: false,
    },
    {
      title: '字段投影模式（limit 上限 200）',
      type: 'object',
      properties: {
        ...commonQueryProperties,
        ...vertexQueryProperties,
        handlesOnly: { type: 'boolean', const: false },
        fields: { type: 'array', items: { type: 'string', enum: queryFields },
          description: '缩小结果，只返回所选字段和 Handle。' },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 6, description: '字段投影单页条数（1–200，默认 6；仍受 4.7 KB 字节分页保护）。' },
      },
      required: ['fields'],
      additionalProperties: false,
    },
    {
      title: '仅句柄模式（limit 上限 500）',
      type: 'object',
      properties: {
        ...commonQueryProperties,
        handlesOnly: { type: 'boolean', const: true, description: '仅返回匹配的 Handle 数组，大幅减少批量取数翻页次数。' },
        limit: { type: 'integer', minimum: 1, maximum: 500, default: 200, description: '仅句柄单页条数（1–500，默认 200）。' },
      },
      required: ['handlesOnly'],
      additionalProperties: false,
    },
  ],
};

function boundedInteger(value, min, max, label) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} 须为 ${min} 到 ${max} 的整数。`);
  }
}

function strings(values, label) {
  if (!Array.isArray(values) || values.some(value => typeof value !== 'string' || !value.trim())) {
    throw new Error(`${label} 须为非空字符串组成的数组。`);
  }
  return values;
}

function compactEntity(entity, vertexOffset, vertexLimit) {
  const result = { ...entity };
  if (result.hatchPolygons) {
    result.hatchPolygonVertexCounts = result.hatchPolygons.map(loop => loop.length);
    delete result.hatchPolygons;
  }
  if (Array.isArray(entity.vertices)) {
    result.vertices = entity.vertices.slice(vertexOffset, vertexOffset + vertexLimit);
    result.vertexCount = entity.vertices.length;
    result.vertexOffset = vertexOffset;
    result.nextVertexOffset = vertexOffset + vertexLimit < entity.vertices.length
      ? vertexOffset + vertexLimit : null;
  }
  for (const key of ['text', 'dimensionText']) {
    if (typeof entity[key] === 'string' && entity[key].length > 480) {
      result[key] = entity[key].slice(0, 480);
      result[key + 'Truncated'] = true;
    }
  }
  return result;
}

export function drawingEntityScope(data, reference) {
  const validScope = data?.scope === 'model_space_top_level_only' || (typeof data?.scope === 'string' && data.scope.startsWith('layout:'));
  if (!validScope || !Array.isArray(data.entities)
      || !Array.isArray(data.layers) || data.entityCount !== data.entities.length
      || typeof data.drawing !== 'string') {
    throw new Error('请选择 CAD 工具导出的图纸 JSON。');
  }
  const blockReference = reference === undefined ? undefined : canonicalHandle(reference);
  const pool = blockReference === undefined ? data.entities : data.blockDefinitions?.[blockReference]?.entities;
  if (!Array.isArray(pool)) throw new Error(`导出文件里没有块 ${blockReference}。可通过 read 的 blockReferences 重新导出。`);
  return { pool, blockReference };
}

export function validateInspectQuery(query = {}) {
  if (!query || typeof query !== 'object' || Array.isArray(query)) {
    throw new Error('query 须为对象。');
  }
  const {
    types = [], handles = [], layer, blockReference, handlesOnly = false, offset = 0,
    limit = handlesOnly ? 200 : 6, window, windowMode, fields,
    vertexOffset = 0, vertexLimit = 12,
  } = query;
  if (typeof handlesOnly !== 'boolean') throw new Error('handlesOnly 须为布尔值。');
  if (handlesOnly && fields !== undefined) {
    throw new Error('query 的 handlesOnly:true 与 fields 互斥。三种查询模式请三选一：完整实体(不传 fields/handlesOnly，上限 20)、字段投影(仅传 fields，上限 200)、仅句柄(仅传 handlesOnly:true，上限 500)。');
  }
  const maxLimit = handlesOnly ? 500 : fields !== undefined ? 200 : 20;
  boundedInteger(offset, 0, Number.MAX_SAFE_INTEGER, 'offset');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxLimit) {
    const hint = maxLimit === 20
      ? '（完整实体上限 20；传 fields 上限 200，handlesOnly:true 上限 500）'
      : maxLimit === 200
        ? '（传 fields 时上限 200；如需单页最多 500 请设 handlesOnly:true）'
        : '';
    throw new Error(`limit 须为 1 到 ${maxLimit} 的整数${hint}。`);
  }
  boundedInteger(vertexOffset, 0, Number.MAX_SAFE_INTEGER, 'vertexOffset');
  boundedInteger(vertexLimit, 1, 200, 'vertexLimit');
  if (layer !== undefined && (typeof layer !== 'string' || !layer.trim())) throw new Error('layer 须为图层名称。');
  if (windowMode !== undefined && (!window || !['intersects', 'contains'].includes(windowMode))) {
    throw new Error('windowMode 须与 window 一起使用。');
  }
  if (window !== undefined) validateWindow(window);
  const fieldAliases = { displayText: 'dimensionText', boundingBox: 'box', bbox: 'box' };
  let normalizedFields = fields;
  if (fields !== undefined) {
    normalizedFields = strings(fields, 'fields').map(key => fieldAliases[key] ?? key);
    const invalid = normalizedFields.filter(key => !queryFields.includes(key));
    if (invalid.length) {
      const extraHints = { layerName: 'layer', textString: 'text', contents: 'text' };
      const hints = invalid.filter(k => extraHints[k]).map(k => `${k}→${extraHints[k]}`);
      const hintStr = hints.length ? `（建议替换：${hints.join('、')}）` : '';
      throw new Error(`fields 包含不支持的字段：${invalid.join(', ')}${hintStr}。有效字段：${queryFields.join(', ')}。`);
    }
  }
  const dxfTypes = new Set(strings(types, 'types').map(type => type.trim().toUpperCase()));
  const entityHandles = new Set(strings(handles, 'handles').map(canonicalHandle));
  if (blockReference !== undefined) canonicalHandle(blockReference);
  return {
    dxfTypes, entityHandles, layer, blockReference, handlesOnly, offset, limit,
    window, windowMode, fields: normalizedFields, vertexOffset, vertexLimit,
  };
}

export function inspectDrawing(data, query = {}) {
  const {
    dxfTypes, entityHandles, layer, blockReference, handlesOnly, offset, limit,
    window, windowMode, fields, vertexOffset, vertexLimit,
  } = validateInspectQuery(query);
  const { pool, blockReference: block } = drawingEntityScope(data, blockReference);
  const candidates = pool.filter(entity => (!dxfTypes.size || dxfTypes.has(entity.type))
    && (!entityHandles.size || entityHandles.has(entity.handle))
    && (layer === undefined || entity.layer.toLowerCase() === layer.toLowerCase()));
  let missingBounds = 0;
  const found = window === undefined ? candidates : candidates.filter(entity => {
    const box = extent(entity);
    if (!box) missingBounds++;
    return box && inWindow(box, window, windowMode);
  });
  if (vertexOffset !== 0 && (found.length !== 1 || found[0].type !== 'LWPOLYLINE')) {
    throw new Error('vertexOffset 只用于一个 LWPOLYLINE 的顶点分页。翻实体页，请把上次的 nextOffset 填入 query.offset。');
  }
  const maxResponseBytes = 4700;
  if (handlesOnly) {
    const result = {
      drawing: data.drawing, ...(block === undefined ? {} : { blockReference: block }),
      matched: found.length, offset, requestedLimit: limit, returned: 0, nextOffset: null, handles: [],
      ...(window === undefined ? {} : { window, windowMode: windowMode ?? 'intersects', missingBounds }),
    };
    let byteBudgetHit = false;
    for (const entity of found.slice(offset, offset + limit)) {
      result.handles.push(entity.handle);
      result.returned = result.handles.length;
      if (Buffer.byteLength(JSON.stringify(result)) > maxResponseBytes) {
        result.handles.pop();
        result.returned = result.handles.length;
        byteBudgetHit = true;
        break;
      }
    }
    const consumed = offset + result.handles.length;
    if (consumed < found.length) result.nextOffset = consumed;
    if (byteBudgetHit) {
      result.truncated = true;
      result.truncationReason = 'response_size_limit';
      result.maxResponseBytes = maxResponseBytes;
    }
    return result;
  }
  const result = {
    drawing: data.drawing, ...(block === undefined ? {} : { blockReference: block }),
    matched: found.length, offset, requestedLimit: limit, returned: 0, nextOffset: null, entities: [],
    ...(window === undefined ? {} : { window, windowMode: windowMode ?? 'intersects', missingBounds }),
  };
  let byteBudgetHit = false;
  for (const entity of found.slice(offset, offset + limit)) {
    let item = compactEntity(entity, vertexOffset, vertexLimit);
    if (fields !== undefined) {
      const selected = { handle: entity.handle };
      for (const key of fields) selected[key] = (key === 'box' ? extent(entity) : item[key]) ?? null;
      if (fields.includes('text') && item.textTruncated) selected.textTruncated = true;
      item = selected;
    }
    result.entities.push(item);
    result.returned = result.entities.length;
    // Stay below Harness's tool-result pruning threshold even after JSON framing.
    if (Buffer.byteLength(JSON.stringify(result)) > maxResponseBytes) {
      result.entities.pop();
      if (result.entities.length === 0) {
        result.entities.push({ handle: entity.handle, type: entity.type, layer: entity.layer,
          truncated: true, hint: '缩小 vertexLimit 或读取原始导出文件。' });
      }
      result.returned = result.entities.length;
      byteBudgetHit = true;
      break;
    }
  }
  const consumed = offset + result.entities.length;
  if (consumed < found.length) result.nextOffset = consumed;
  if (byteBudgetHit) {
    result.truncated = true;
    result.truncationReason = 'response_size_limit';
    result.maxResponseBytes = maxResponseBytes;
  }
  return result;
}
