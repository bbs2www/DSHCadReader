import { hopperBlockReference, verifyHopperResize } from './hopper.mjs';
import { verifyNoNewOpenEndpoints } from './drawing-topology.mjs';
import {
  additionMeasurement, blockAttributesSchema, canonicalHandle, clonesSchema, definitionFields,
  dimensionOverridesSchema, dimStyleSchema, ltscaleSchema, matches, matchesMeasurement, modelScaleSchema, newPolarArraysSchema, numberSchema, objectSchema, pointSchema,
  positiveSchema, sameAnchor, shapeFields, standardLineweightsMm, translateSchema,
} from './edit-schemas.mjs';
import {
  acceptAutomaticDefpoints, checkDetachedLineDimensions, verifyAdditions, verifyAssociatedHatches,
  verifyAutomaticDimensions, verifyBlockAttributes, verifyClones, verifyDeletedEntities,
  verifyDeletedHatches, verifyDetachedHatches, verifyDrawingSettings, verifyDrawingTransform, verifyEntityMoves,
  verifyExplodedEntities, verifyGeometry, verifyHatches, verifyNewGeometry, verifyNewLayers, verifyTextChanges, verifyTitleEdits,
} from './edit-verify.mjs';

export {
  addDimensionsTool, blockAttributesSchema, canonicalHandle, clonesSchema, deleteEntitiesSchema,
  deleteHatchesSchema, deleteLinesSchema, detachHatchesSchema, dimensionOverridesSchema, dimStyleSchema, explodeEntitiesSchema, geometryTool,
  hatchesSchema, ltscaleSchema, modelScaleSchema, newGeometrySchema, newLayersSchema, newLinesSchema,
  newTextsSchema, newTextStylesSchema, textChangeSchema, textMovesSchema, translateSchema,
} from './edit-schemas.mjs';
export { verifyTextChanges } from './edit-verify.mjs';

const singleLine = value => typeof value === 'string' && value.trim() && !/[\r\n\0]/.test(value);
const validName = value => typeof value === 'string' && !!value.trim();
const symbolName = value => typeof value === 'string' && !!value.length && value.length <= 255
  && value.trim() === value && !/[<>/\\":;?*|=\x00-\x1f]/.test(value);

function requireShape(shape, schema, label) {
  if (schema.type === 'object') {
    if (!shape || typeof shape !== 'object' || Array.isArray(shape)) {
      throw new Error(`${label} 须为对象。`);
    }
    const missing = schema.required.filter(key => !Object.hasOwn(shape, key));
    const extra = Object.keys(shape).filter(key => !Object.hasOwn(schema.properties, key));
    if (missing.length || extra.length) {
      const parts = [];
      if (missing.length) parts.push(`缺少字段: ${missing.join(', ')}`);
      if (extra.length) parts.push(`不支持额外字段: ${extra.join(', ')}`);
      parts.push(`允许字段: ${Object.keys(schema.properties).join(', ')}`);
      throw new Error(`${label} 参数不完整或有额外字段（${parts.join('；')}）。`);
    }
    for (const [key, value] of Object.entries(shape)) requireShape(value, schema.properties[key], `${label}.${key}`);
  } else if (schema.type === 'array') {
    if (!Array.isArray(shape) || shape.length < schema.minItems) throw new Error(`${label} 顶点不足。`);
    for (const value of shape) requireShape(value, schema.items, label);
  } else if (schema.type === 'number') {
    if (!Number.isFinite(shape) || (schema.exclusiveMinimum !== undefined && shape <= schema.exclusiveMinimum)
        || (schema.minimum !== undefined && shape < schema.minimum)) {
      throw new Error(`${label} 数值无效。`);
    }
  } else if (schema.type === 'integer') {
    if (!Number.isInteger(shape) || (schema.minimum !== undefined && shape < schema.minimum)
        || (schema.maximum !== undefined && shape > schema.maximum)) {
      throw new Error(`${label} 整数无效。`);
    }
  } else if (typeof shape !== schema.type) {
    throw new Error(`${label} 类型无效。`);
  }
}

export function validateTextChange({ handle, expectedText, newText }) {
  if (typeof expectedText !== 'string' || typeof newText !== 'string' || !newText.length
      || /[\r\n\0]/.test(newText) || newText === expectedText) {
    throw new Error('请提供完整原文及与原文不同的非空单行新文字。');
  }
  return { handle: canonicalHandle(handle), expectedText, newText };
}

function validateTarget(type, before, after, handle) {
  if (matches(before, after)) throw new Error(`${handle} 的目标几何与原值相同。`);
  if (type === 'LWPOLYLINE' && before.vertices.length !== after.vertices.length) {
    throw new Error(`${handle} 的顶点数须保持。`);
  }
  validateCurve(type, after, handle);
}

function validateCurve(type, after, handle) {
  if (type === 'ARC') {
    const { startAngle, endAngle } = after;
    if ([startAngle, endAngle].some(angle => angle < 0 || angle >= 2 * Math.PI)
        || matches(startAngle, endAngle)) throw new Error(`${handle} 的 ARC 角度无效。`);
  }
  if (type === 'LWPOLYLINE') {
    const { vertices, closed } = after;
    if (closed && vertices.length < 3) {
      throw new Error(`${handle} 的闭合轮廓至少需要三个顶点。`);
    }
    for (let index = 0; index < vertices.length - Number(!closed); index++) {
      const { x, y, z } = vertices[index];
      if (matches({ x, y, z }, vertices[(index + 1) % vertices.length])) {
        throw new Error(`${handle} 的轮廓包含重合相邻顶点。`);
      }
    }
  }
}

function validateNewGeometry(entry, index, legacy = false) {
  const label = `新增${legacy ? '直线' : '几何'} ${index + 1}`;
  const { type = legacy ? 'LINE' : undefined, layer, linetype, ...shape } = entry ?? {};
  if (!Object.hasOwn(shapeFields, type) || (legacy && Object.hasOwn(entry, 'type'))) {
    throw new Error(label + ' 支持 LINE、CIRCLE、ARC 和 LWPOLYLINE。');
  }
  requireShape(shape, objectSchema(shapeFields[type]), label);
  for (const name of [layer, linetype]) {
    if (name !== undefined && !symbolName(name)) throw new Error(label + ' 的图层或线型名称无效。');
  }
  if (type === 'LWPOLYLINE' && shape.closed && shape.vertices.length >= 3) {
    const first = shape.vertices[0];
    const last = shape.vertices[shape.vertices.length - 1];
    if (sameAnchor(first, last) && Math.abs(last.bulge) <= 1e-9) {
      shape.vertices = shape.vertices.slice(0, -1);
    }
  }
  validateCurve(type, shape, label);
  if (type === 'LINE' && ((legacy ? !matches(shape.start.z, shape.end.z) : Math.abs(shape.start.z - shape.end.z) > 1e-8)
      || sameAnchor(shape.start, shape.end))) {
    throw new Error(label + ' 须在同一 XY 平面且长度非零。');
  }
  if (type === 'LWPOLYLINE' && shape.vertices.some(vertex => Math.abs(vertex.z - shape.vertices[0].z) > 1e-8)) {
    throw new Error(label + ' 的顶点须在同一 XY 平面。');
  }
  return { type, ...shape, layer, linetype };
}

function validateDefinition(definition, handle) {
  if (!definition || !Object.hasOwn(definitionFields, definition.kind)) {
    throw new Error(`${handle} 的标注类型须为 rotated、aligned、diameter 或 radius。`);
  }
  const { kind, ...points } = definition;
  requireShape(points, objectSchema(Object.fromEntries(definitionFields[kind].map(key => [key, pointSchema]))), handle);
}

function snapCardinalAngle(angle) {
  if (angle === undefined) return undefined;
  const quarter = Math.round(angle / (Math.PI / 2));
  const cardinal = quarter * (Math.PI / 2);
  return Math.abs(angle - cardinal) <= 1e-5 ? cardinal : angle;
}

function readDimensionRotation(inputDefinition, topRotation, label) {
  const { rotation: definitionRotation, ...definition } = inputDefinition ?? {};
  if ([topRotation, definitionRotation].some(value =>
    value !== undefined && (definition.kind !== 'rotated' || !Number.isFinite(value)))) {
    throw new Error(label + ' 只有 rotated 支持 rotation，须使用有限的弧度数值。');
  }
  const snappedTop = snapCardinalAngle(topRotation);
  const snappedDef = snapCardinalAngle(definitionRotation);
  if (snappedTop !== undefined && snappedDef !== undefined && !matches(snappedTop, snappedDef)) {
    throw new Error(label + ' 的 rotation 与 definition.rotation 不一致，请只提供一个旋转角。');
  }
  return { definition: inputDefinition === undefined ? undefined : definition, rotation: snappedTop ?? snappedDef };
}

function normalizeAdditionDefinition(definition, label) {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) return definition;
  if (definition.kind === 'diameter' && definition.chordPoint === undefined && definition.farChordPoint === undefined
      && (definition.center !== undefined || definition.diameter !== undefined || definition.radius !== undefined)) {
    const { kind, center, diameter, radius, angle = Math.PI / 4, ...extra } = definition;
    if (Object.keys(extra).length) {
      throw new Error(`${label} 不支持额外字段: ${Object.keys(extra).join(', ')}；简写模式允许字段: center, diameter(或 radius), angle。`);
    }
    requireShape(center, pointSchema, `${label}.center`);
    if ((diameter === undefined) === (radius === undefined)) {
      throw new Error(`${label} 直径简写须在 diameter 与 radius 中二选一。`);
    }
    const r = diameter !== undefined ? diameter / 2 : radius;
    requireShape(r, positiveSchema, `${label}.${diameter !== undefined ? 'diameter' : 'radius'}`);
    if (!Number.isFinite(angle)) throw new Error(`${label}.angle 须为有限弧度值。`);
    const dx = r * Math.cos(angle), dy = r * Math.sin(angle);
    return {
      kind,
      chordPoint: { x: center.x + dx, y: center.y + dy, z: center.z },
      farChordPoint: { x: center.x - dx, y: center.y - dy, z: center.z },
    };
  }
  if (definition.kind === 'radius' && definition.chordPoint === undefined && definition.radius !== undefined) {
    const { kind, center, radius, angle = Math.PI / 4, ...extra } = definition;
    if (Object.keys(extra).length) {
      throw new Error(`${label} 不支持额外字段: ${Object.keys(extra).join(', ')}；简写模式允许字段: center, radius, angle。`);
    }
    requireShape(center, pointSchema, `${label}.center`);
    requireShape(radius, positiveSchema, `${label}.radius`);
    if (!Number.isFinite(angle)) throw new Error(`${label}.angle 须为有限弧度值。`);
    return {
      kind,
      center,
      chordPoint: { x: center.x + radius * Math.cos(angle), y: center.y + radius * Math.sin(angle), z: center.z },
    };
  }
  return definition;
}

function validateAddition(addition, index) {
  const { definition: inputDefinition, expectedMeasurement, rotation: topRotation, leaderLength, layer, style, displayText } = addition;
  const label = `新增标注 ${index + 1}`;
  if (displayText !== undefined && (typeof displayText !== 'string' || displayText.length > 128 || /[\r\n\0\\{}]/.test(displayText)
      || (displayText !== '' && (displayText.match(/<>/g) ?? []).length !== 1))) {
    throw new Error(label + ' 的 displayText 无效：须为单行字符串且包含一个 <> 占位符（例如 "8-<>"），或传空字符串。');
  }
  const { definition: rawDefinition, rotation: explicitRotation } = readDimensionRotation(inputDefinition, topRotation, label);
  const definition = normalizeAdditionDefinition(rawDefinition, label);
  validateDefinition(definition, label);
  requireShape(expectedMeasurement, positiveSchema, label);
  const { kind, ...points } = definition;
  const rotation = explicitRotation !== undefined
    ? explicitRotation
    : (kind === 'rotated' && matches(definition.first.x, definition.second.x) && !matches(definition.first.y, definition.second.y)
      ? Math.PI / 2 : 0);
  const z = Object.values(points)[0].z;
  if (Object.values(points).some(point => !matches(z, point.z))) throw new Error(label + ' 定义点须位于同一 WCS XY 平面。');
  if (leaderLength !== undefined && (!['diameter', 'radius'].includes(kind)
      || !Number.isFinite(leaderLength) || leaderLength < 0)) throw new Error(label + ' 引线长度无效。');
  for (const name of [layer, style]) {
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) throw new Error(label + ' 图层或样式名称无效。');
  }
  const measured = additionMeasurement(definition, rotation);
  if (!matchesMeasurement(expectedMeasurement, measured) || measured <= 1e-8) {
    let hint = '；请核对定义点或旋转角弧度';
    if (kind === 'rotated') {
      if (matches(Math.sin(rotation), 0) && matches(definition.first.x, definition.second.x) && !matches(definition.first.y, definition.second.y)) {
        hint = '；检测到竖直定义点且 rotation=0，垂直标注请传 rotation=1.5707963267948966 (π/2)';
      } else if (matches(Math.cos(rotation), 0) && matches(definition.first.y, definition.second.y) && !matches(definition.first.x, definition.second.x)) {
        hint = '；检测到水平定义点且 rotation=π/2，水平标注请传 rotation=0';
      }
    }
    const extra = kind === 'rotated' ? `（kind=rotated, rotation=${rotation}${hint}）` : `（kind=${kind}）`;
    throw new Error(`${label} 定义点得到的测量值 ${measured} 与预期 ${expectedMeasurement} 不符${extra}。`);
  }
  return {
    definition, expectedMeasurement, rotation, leaderLength: leaderLength ?? 0, layer, style,
    ...(displayText !== undefined ? { displayText } : {}),
  };
}

function validateHandleOperations(groups) {
  const operations = new Map();
  for (const [kind, edits] of Object.entries(groups)) {
    for (const { handle } of edits) {
      const previous = operations.get(handle);
      if (previous && !(previous === 'text' && kind === 'textMoves')) {
        throw new Error('Handle ' + handle + ' 的操作冲突：' + previous + ' 与 ' + kind + '。');
      }
      operations.set(handle, previous ? previous + '+' + kind : kind);
    }
  }
  return operations.keys();
}

function validateDimensionOverride(input, index) {
  const label = 'dimensionOverrides ' + (index + 1);
  requireShape(input, dimensionOverridesSchema.items, label);
  const { all, handles, layer, kinds, linearScale, displayText, fixedText } = input;
  if ((all !== true && handles === undefined && layer === undefined && kinds === undefined)
      || (all !== undefined && (all !== true || handles !== undefined || layer !== undefined || kinds !== undefined))) {
    throw new Error(label + ' 须指定 handles、layer、kinds，或单独用 all:true 选择全部标注。');
  }
  if (handles !== undefined && (!handles.length || new Set(handles.map(canonicalHandle)).size !== handles.length)
      || (layer !== undefined && !validName(layer))
      || (kinds !== undefined && (!kinds.length || kinds.some(kind => !Object.hasOwn(definitionFields, kind))))) {
    throw new Error(label + ' 的标注筛选条件无效。');
  }
  if ((linearScale === undefined && displayText === undefined && fixedText === undefined)
      || (displayText !== undefined && fixedText !== undefined)
      || (displayText !== undefined && (displayText.length > 128 || /[\r\n\0\\{}]/.test(displayText)
        || (displayText !== '' && (displayText.match(/<>/g) ?? []).length !== 1)))
      || (fixedText !== undefined && (fixedText.length > 128 || (fixedText !== '' && (!singleLine(fixedText) || /[<>\\{}]/.test(fixedText)))))) {
    throw new Error(label + ' 须提供比例或合法的显示文字。displayText 用一个 <>，固定文字用 fixedText。');
  }
  return { handles: handles?.map(canonicalHandle), layer, kinds, linearScale, displayText: displayText ?? fixedText };
}

export function planDimensionAdditions(dimensions) {
  if (!Array.isArray(dimensions) || dimensions.length === 0) throw new Error('请提供至少一个新标注。');
  return planGeometryEdit({ newDimensions: dimensions });
}

export function hydrateGeometry(data, geometry) {
  return geometry.map(edit => {
    if (edit.before !== undefined) return edit;
    const handle = canonicalHandle(edit.handle);
    const pool = edit.blockReference === undefined
      ? data.entities : data.blockDefinitions?.[canonicalHandle(edit.blockReference)]?.entities;
    const entity = pool?.find(item => item.handle === handle);
    if (entity?.type !== edit.type || !Object.hasOwn(shapeFields, edit.type)) {
      throw new Error('Handle ' + handle + ' 的源图类型或作用域与 geometry 不符，无法自动读取 before。');
    }
    return { ...edit, before: Object.fromEntries(Object.keys(shapeFields[edit.type]).map(key => [key, entity[key]])) };
  });
}

function validateTransformExclusivity({
  translate, modelScale, sheetPlan, dimensionOverrides, geometry, dimensions, hatches,
  textMoves, deleteLines, topologyTolerance, hopperUpperDiameter,
}) {
  const hasLocalEdits = [geometry, dimensions, hatches, textMoves, deleteLines].some(list => list.length)
    || topologyTolerance !== undefined || hopperUpperDiameter !== undefined;
  if (translate !== undefined) {
    requireShape(translate, translateSchema, 'translate');
    if (!translate.dx && !translate.dy) throw new Error('translate 须提供非零位移。');
    if (modelScale !== undefined || sheetPlan || hasLocalEdits) {
      throw new Error('translate 请与缩放、换幅及局部坐标编辑分批提交。');
    }
  }
  if (modelScale !== undefined) {
    requireShape(modelScale, modelScaleSchema, 'modelScale');
    if (modelScale.factor === 1 && !sheetPlan) throw new Error('modelScale.factor 须与 1 不同。');
    if (hasLocalEdits) {
      throw new Error('modelScale 支持同批新增实体、文字替换和 dimensionOverrides。坐标型既有实体编辑请分批。');
    }
  }
  if (dimensionOverrides.length && (geometry.length || dimensions.length || hatches.length)) {
    throw new Error('dimensionOverrides 请与局部几何及 dimensions 编辑分批使用。');
  }
}

function validateTextStylesAndLabels(newTextStyles, newTexts) {
  const titleStyles = newTextStyles.map(({ name, font }, index) => {
    const label = `新增文字样式 ${index + 1}`;
    if (typeof name !== 'string' || name.trim() !== name || !/^[\p{L}\p{M}\p{N} _$-]{1,255}$/u.test(name)) {
      throw new Error(label + ' 的 name 无效，可使用中文、字母、数字、内部空格及 $ _ -。');
    }
    if (typeof font !== 'string' || font.trim() !== font || !/^[^\\/:*?"<>|\x00-\x1f]+\.(ttf|ttc|shx)$/i.test(font)) {
      throw new Error(label + ' 的 font 须是字体文件名，例如 simsun.ttc，不带目录。');
    }
    return { name, font };
  });
  if (new Set(titleStyles.map(style => style.name.toLowerCase())).size !== titleStyles.length) {
    throw new Error('新增文字样式名称不能重复。');
  }
  const labels = newTexts.map(({ text, position, height, layer, style, rotation = 0 }) => {
    requireShape(position, pointSchema, '新增文字位置');
    requireShape(height, positiveSchema, '新增文字高度');
    if (!singleLine(text) || !Number.isFinite(rotation)
        || [layer, style].some(name => name !== undefined && !validName(name))) {
      throw new Error('新增文字须提供非空单行内容、有效旋转弧度及可选的样式和图层。');
    }
    return { text, position, height, layer, style, rotation };
  });
  return { titleStyles, labels };
}

function validateLayerAdditions(newLayers) {
  const validWeights = new Set(standardLineweightsMm);
  const records = newLayers.map(entry => {
    const { name, linetype = 'Continuous', colorIndex = 7, lineweightMm, ...extra } = entry ?? {};
    if (Object.keys(extra).length || !symbolName(name) || !symbolName(linetype)
        || ['bylayer', 'byblock'].includes(linetype.toLowerCase())
        || !Number.isInteger(colorIndex) || colorIndex < 1 || colorIndex > 255
        || (lineweightMm !== undefined && !validWeights.has(lineweightMm))) {
      throw new Error('新增图层须提供有效 name、具体线型、1 至 255 的 ACI 颜色索引及可选的 ISO/GB/T 标准线宽 lineweightMm（如 0.25、0.5、0.7）。');
    }
    return { name, linetype, colorIndex, ...(lineweightMm !== undefined ? { lineweightMm } : {}) };
  });
  if (new Set(records.map(layer => layer.name.toLowerCase())).size !== records.length) {
    throw new Error('新增图层名称不能重复。');
  }
  return records;
}

function validateBlockAttributeEdits(blockAttributes) {
  return blockAttributes.map((item, index) => {
    const label = `块属性修改 ${index + 1}`;
    requireShape(item, blockAttributesSchema.items, label);
    if (!validName(item.tag) || item.newText === item.expectedText || /[\r\n\0]/.test(item.newText)) {
      throw new Error(label + ' 的 tag、expectedText 或 newText 无效。');
    }
    return {
      blockReference: canonicalHandle(item.blockReference),
      ...(item.handle ? { handle: canonicalHandle(item.handle) } : {}),
      tag: item.tag, expectedText: item.expectedText, newText: item.newText,
    };
  });
}

function validateCloneEdits(clone) {
  return clone.map((item, index) => {
    const label = `实体复制 ${index + 1}`;
    requireShape(item, clonesSchema.items, label);
    if (!item.dx && !item.dy && !item.rotation && !item.mirrorLine) {
      throw new Error(label + ' 须提供非零位移、旋转或镜像轴。');
    }
    if (item.mirrorLine && sameAnchor(item.mirrorLine.start, item.mirrorLine.end)) {
      throw new Error(label + ' 的镜像轴起终点不能重合。');
    }
    return {
      handles: item.handles.map(canonicalHandle),
      dx: item.dx, dy: item.dy,
      rotation: item.rotation ?? 0,
      ...(item.basePoint ? { basePoint: item.basePoint } : {}),
      ...(item.mirrorLine ? { mirrorLine: item.mirrorLine } : {}),
    };
  });
}

function expandPolarArrays(newPolarArrays) {
  const expanded = [];
  newPolarArrays.forEach((item, index) => {
    const label = `圆周孔阵 ${index + 1}`;
    requireShape(item, newPolarArraysSchema.items, label);
    const {
      center, pcd, holeDiameter, count, startAngle = 0,
      layer, linetype, includePitchCircle = false, includeCenterlines = false,
      centerlineLayer, centerlineLinetype = 'CENTER',
    } = item;
    if (!Number.isInteger(count) || count < 1 || count > 360) {
      throw new Error(label + ' 的 count 须为 1 至 360 的整数。');
    }
    const clLayer = centerlineLayer ?? layer;
    const clLine = { ...(clLayer !== undefined ? { layer: clLayer } : {}), linetype: centerlineLinetype };
    const holeProps = { ...(layer !== undefined ? { layer } : {}), ...(linetype !== undefined ? { linetype } : {}) };
    const pitchR = pcd / 2;
    const holeR = holeDiameter / 2;
    const clHalf = holeDiameter * 0.7;
    if (includePitchCircle) {
      expanded.push({ type: 'CIRCLE', center, radius: pitchR, ...clLine });
    }
    for (let i = 0; i < count; i++) {
      const theta = startAngle + (2 * Math.PI * i) / count;
      const cx = center.x + pitchR * Math.cos(theta);
      const cy = center.y + pitchR * Math.sin(theta);
      expanded.push({ type: 'CIRCLE', center: { x: cx, y: cy, z: center.z }, radius: holeR, ...holeProps });
      if (includeCenterlines) {
        expanded.push(
          { type: 'LINE', start: { x: cx - clHalf, y: cy, z: center.z }, end: { x: cx + clHalf, y: cy, z: center.z }, ...clLine },
          { type: 'LINE', start: { x: cx, y: cy - clHalf, z: center.z }, end: { x: cx, y: cy + clHalf, z: center.z }, ...clLine },
        );
      }
    }
  });
  return expanded;
}

export function planGeometryEdit({
  geometry = [], dimensions = [], newDimensions = [], text = [], hopperUpperDiameter, newLines = [],
  newGeometry = [], newPolarArrays = [], newLayers = [],
  hatches = [], deleteHatches = [], detachHatches = [], deleteEntities = [], explodeEntities = [], topologyTolerance, newTexts = [], newTextStyles = [], textMoves = [], entityMoves = [], deleteLines = [],
  blockAttributes = [], clone = [],
  modelScale, dimensionOverrides = [], translate, dimStyle, ltscale,
  ...rest
}, { autoLinkedDimensions = false, sheetPlan } = {}) {
  const namedLists = {
    geometry, dimensions, newDimensions, text, newLines, newGeometry, newPolarArrays, newLayers,
    hatches, deleteHatches, detachHatches, deleteEntities, explodeEntities,
    newTexts, newTextStyles, textMoves, entityMoves, deleteLines,
    dimensionOverrides, blockAttributes, clone,
  };
  const badLists = Object.entries(namedLists)
    .filter(([, value]) => !Array.isArray(value))
    .map(([key, value]) => `${key}(实际为 ${value === null ? 'null' : typeof value})`);
  if (badLists.length) {
    throw new Error(`edit 参数类型错误，以下字段须为数组：${badLists.join('、')}。`);
  }
  if (modelScale === undefined && translate === undefined && dimStyle === undefined && ltscale === undefined
      && Object.values(namedLists).every(list => list.length === 0)) {
    const wrapperKeys = new Set(['action', 'dwgPath', 'outputPath', 'inPlace', 'overwrite', 'compact', 'preview', 'rules', 'sheetFormat', 'dissociateHatches']);
    const unknownKeys = Object.keys(rest).filter(key => rest[key] !== undefined && !wrapperKeys.has(key));
    const unknownHint = unknownKeys.length
      ? `（检测到未识别的参数：${unknownKeys.join('、')}，请核对字段名如 newLayers/newTexts/newLines/newGeometry/newDimensions）`
      : '';
    throw new Error(`请提供至少一项几何、图层、样式、文字或标注操作${unknownHint}。`);
  }
  if (ltscale !== undefined) {
    requireShape(ltscale, positiveSchema, 'ltscale');
  }
  let normalizedDimStyle;
  if (dimStyle !== undefined) {
    requireShape(dimStyle, dimStyleSchema, 'dimStyle');
    const styleKeys = ['textHeight', 'arrowSize', 'extensionOffset', 'extensionExtend', 'textGap', 'decimals', 'scale', 'textInsideHorizontal', 'textOutsideHorizontal'];
    if (!styleKeys.some(key => dimStyle[key] !== undefined)) {
      throw new Error('dimStyle 须至少提供一项样式参数（如 textHeight、arrowSize、scale、decimals）。');
    }
    if (dimStyle.decimals !== undefined && (!Number.isInteger(dimStyle.decimals) || dimStyle.decimals < 0 || dimStyle.decimals > 8)) {
      throw new Error('dimStyle.decimals 须为 0 到 8 的整数。');
    }
    normalizedDimStyle = { ...dimStyle };
  }
  validateTransformExclusivity({
    translate, modelScale, sheetPlan, dimensionOverrides, geometry, dimensions, hatches,
    textMoves, deleteLines, topologyTolerance, hopperUpperDiameter,
  });
  const overrides = dimensionOverrides.map(validateDimensionOverride);
  const nativeScale = translate === undefined
    ? (sheetPlan ? { ...modelScale, ...sheetPlan } : modelScale)
    : { factor: 1, basePoint: { x: 0, y: 0, z: 0 }, translation: translate };
  const entities = geometry.map(({ handle, type, blockReference, cloneBlockOnEdit, before, after }) => {
    if (!Object.hasOwn(shapeFields, type)) throw new Error('支持 LINE、CIRCLE、ARC 和 LWPOLYLINE。');
    handle = canonicalHandle(handle);
    const schema = objectSchema(shapeFields[type]);
    requireShape(before, schema, `${handle}.before`);
    const normalizedAfter = type === 'LWPOLYLINE' && after && typeof after === 'object' && !Array.isArray(after)
      && after.closed === undefined ? { ...after, closed: before.closed } : after;
    requireShape(normalizedAfter, schema, `${handle}.after`);
    validateTarget(type, before, normalizedAfter, handle);
    return { handle, type, before, after: normalizedAfter,
      ...(cloneBlockOnEdit ? { cloneBlockOnEdit: true } : {}),
      ...(blockReference === undefined ? {} : { blockReference: canonicalHandle(blockReference) }) };
  });
  const annotations = dimensions.map(({ handle, expectedMeasurement, newMeasurement, definition: inputDefinition,
    translation, rotation: topRotation, displayText }) => {
    handle = canonicalHandle(handle);
    requireShape(expectedMeasurement, numberSchema, `${handle}.expectedMeasurement`);
    requireShape(newMeasurement, numberSchema, `${handle}.newMeasurement`);
    const { definition, rotation } = readDimensionRotation(inputDefinition, topRotation, '标注 ' + handle);
    if (definition !== undefined) validateDefinition(definition, handle);
    if (displayText !== undefined && (typeof displayText !== 'string' || displayText.length > 128
        || (displayText !== '' && ((displayText.match(/<>/g) ?? []).length !== 1 || /[\r\n\0\\{}]/.test(displayText))))) {
      throw new Error('标注 ' + handle + ' 的 displayText 须保留一个 <> 占位符（例如 "PCD <>" 或 "<> mm"），空字符串恢复默认；如需固定文本请改用 dimensionOverrides.fixedText。');
    }
    if (translation !== undefined) {
      requireShape(translation, pointSchema, `${handle}.translation`);
      if (definition !== undefined || !matches(expectedMeasurement, newMeasurement)) {
        throw new Error(`${handle} 的平移保持测量值，不能同时指定 definition。`);
      }
    }
    return { handle, expectedMeasurement, newMeasurement, definition, translation, expectedRotation: rotation, displayText };
  });
  const additions = newDimensions.map(validateAddition);
  const { titleStyles, labels } = validateTextStylesAndLabels(newTextStyles, newTexts);
  const movedTexts = textMoves.map(({ handle, expectedText, dx, dy }) => {
    if (typeof expectedText !== 'string' || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) {
      throw new Error('平移文字须提供完整原文和非零 XY 位移。');
    }
    return { handle: canonicalHandle(handle), expectedText, dx, dy };
  });
  const movedEntities = entityMoves.map(({ handle, type, dx, dy }) => {
    if (typeof type !== 'string' || !Number.isFinite(dx) || !Number.isFinite(dy) || (!dx && !dy)) {
      throw new Error('平移实体须提供有效类型和非零 XY 位移。');
    }
    return { handle: canonicalHandle(handle), type, dx, dy };
  });
  const deletedLines = deleteLines.map(({ handle, start, end }) => {
    requireShape(start, pointSchema, '待删除直线的原始起点');
    requireShape(end, pointSchema, '待删除直线的原始终点');
    return { handle: canonicalHandle(handle), start, end };
  });
  const deletedHatches = [...new Set(deleteHatches.map(canonicalHandle))];
  const detachedHatches = [...new Set(detachHatches.map(canonicalHandle))];
  const deletedEntities = [...new Set(deleteEntities.map(canonicalHandle))];
  const explodedEntities = [...new Set(explodeEntities.map(canonicalHandle))];
  const normalizedHatches = hatches.map(item => {
    const handle = canonicalHandle(item.handle);
    const x = item.x ?? item.dx;
    const y = item.y ?? item.dy;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error('HATCH ' + handle + ' 须提供有效的 XY 位移。');
    }
    return {
      handle, x, y,
      ...(item.indices ? { indices: item.indices } : {}),
      ...(item.dissociate ? { dissociate: true } : {}),
    };
  });
  const lines = newLines.map((entry, index) => {
    const { type, ...line } = validateNewGeometry(entry, index, true);
    return line;
  });
  const polarEntities = expandPolarArrays(newPolarArrays);
  const newEntities = [...newGeometry, ...polarEntities].map((entry, index) => validateNewGeometry(entry, index));
  const newLayerRecords = validateLayerAdditions(newLayers);
  if (topologyTolerance !== undefined && (!Number.isFinite(topologyTolerance) || topologyTolerance < 0
      || !Number.isFinite(topologyTolerance * 2))) throw new Error('topologyTolerance 须为有限非负数。');
  const textEdits = text.map(validateTextChange);
  const attributeEdits = validateBlockAttributeEdits(blockAttributes);
  const cloneEdits = validateCloneEdits(clone);
  const handles = validateHandleOperations({ geometry: entities, dimensions: annotations, hatches: normalizedHatches,
    deleteLines: deletedLines, deleteEntities: deletedEntities.map(handle => ({ handle })),
    explodeEntities: explodedEntities.map(handle => ({ handle })),
    deleteHatches: deletedHatches.map(handle => ({ handle })),
    detachHatches: detachedHatches.map(handle => ({ handle })), text: textEdits, textMoves: movedTexts });
  const replacements = new Map(textEdits.map(edit => [edit.handle, edit]));
  // Native execution replaces the text first. Validate both user operations against the original text.
  const nativeTextMoves = movedTexts.map(move => {
    const replacement = replacements.get(move.handle);
    if (!replacement) return move;
    if (move.expectedText !== replacement.expectedText) {
      throw new Error('文字 ' + move.handle + ' 的 text 和 textMoves 须填写相同的源图原文。');
    }
    return { ...move, expectedText: replacement.newText };
  });
  const blockReferences = new Set(entities.map(edit => edit.blockReference).filter(Boolean));
  if (hopperUpperDiameter !== undefined) {
    requireShape(hopperUpperDiameter, positiveSchema, 'hopperUpperDiameter');
    const bracketDetailHandles = new Set(['4AD', '4AE', 'BE4']);
    if ([...handles].some(handle => bracketDetailHandles.has(handle))) {
      throw new Error('4AD、4AE、BE4 属于 140 宽的气锤支架详图。秤斗上口用 36D2、A4F2、4FCC。');
    }
    if (!entities.some(edit => edit.handle === '36D2') || !entities.some(edit => edit.handle === 'A4F2')
        || !entities.some(edit => edit.handle === 'ACD5' && edit.blockReference === hopperBlockReference)
        || !annotations.some(edit => edit.handle === '4FCC')) {
      throw new Error('等容改径需同时提交上口主视 36D2、俯视 A4F2、装配块 AD23/ACD5 和标注 4FCC。先用 plan_hopper_resize 获取方案。');
    }
    blockReferences.add(hopperBlockReference);
  }

  return {
    command: 'DSHEDITGEOMETRY',
    requestVar: 'DSHCAD_GEOMETRY_REQUEST',
    blockReferences: [...blockReferences],
    payload: { geometry: entities, dimensions: annotations, newDimensions: additions, text: textEdits,
      newLines: lines, newGeometry: newEntities, newLayers: newLayerRecords,
      hatches: normalizedHatches, autoLinkedDimensions, newTextStyles: titleStyles, newTexts: labels,
      textMoves: nativeTextMoves, entityMoves: movedEntities, deleteLines: deletedLines,
      deleteEntities: deletedEntities, explodeEntities: explodedEntities, deleteHatches: deletedHatches, detachHatches: detachedHatches,
      blockAttributes: attributeEdits,
      clones: cloneEdits, modelScale: nativeScale, dimensionOverrides: overrides,
      ...(normalizedDimStyle ? { dimStyle: normalizedDimStyle } : {}),
      ...(ltscale !== undefined ? { ltscale } : {}) },
    verify(expected, observed, { created, createdLines = [], createdGeometry = [], createdTexts = [], createdClones = [], createdExploded = [], autoDissociatedHatches = [], autoDimensions }) {
      const volume = hopperUpperDiameter === undefined ? null : verifyHopperResize(expected, observed, hopperUpperDiameter);
      const topology = topologyTolerance === undefined ? undefined
        : verifyNoNewOpenEndpoints(expected.entities, observed.entities, topologyTolerance);
      if (autoLinkedDimensions) checkDetachedLineDimensions(entities, annotations, expected);
      const settingsVerified = verifyDrawingSettings(normalizedDimStyle, ltscale, expected, observed);
      const transformed = verifyDrawingTransform(nativeScale, overrides, expected, observed);
      const verifiedDeletedHatches = verifyDeletedHatches(deletedHatches, expected, observed);
      const verifiedDetachedHatches = verifyDetachedHatches(detachedHatches, expected, observed);
      const verifiedDeletedEntities = verifyDeletedEntities(deletedEntities, expected, observed);
      const verifiedExploded = verifyExplodedEntities(explodedEntities, expected, observed, createdExploded);
      const titleChanges = verifyTitleEdits({ titleStyles, labels, movedTexts, deletedLines, replacements },
        expected, observed, createdTexts);
      const verifiedEntityMoves = verifyEntityMoves(movedEntities, expected, observed);
      const attributeChanges = verifyBlockAttributes(attributeEdits, expected, observed);
      const clonedEntities = verifyClones(cloneEdits, expected, observed, createdClones);
      const addedLayers = verifyNewLayers(newLayerRecords, expected, observed);
      const added = verifyAdditions(additions, expected, observed, created);
      const addedDefpoints = (added.length > 0 || overrides.length > 0) && acceptAutomaticDefpoints(expected, observed);
      const addedLines = verifyNewGeometry(lines, expected, observed, createdLines);
      const addedGeometry = verifyNewGeometry(newEntities, expected, observed, createdGeometry);
      const updatedHatches = verifyHatches(normalizedHatches, expected, observed);
      const associatedHatches = verifyAssociatedHatches(entities, expected, observed, autoDissociatedHatches);
      const textChanges = verifyTextChanges(textEdits, expected, observed);
      const automatic = verifyAutomaticDimensions(entities, annotations, expected, observed, autoLinkedDimensions, autoDimensions);
      const result = verifyGeometry(entities, [...annotations, ...automatic], expected, observed);
      if (settingsVerified.ltscale !== undefined) {
        result.ltscale = settingsVerified.ltscale;
        result.checks.push('ltscale');
      }
      if (settingsVerified.dimStyle !== undefined) {
        result.dimStyle = settingsVerified.dimStyle;
        result.checks.push('dim_style');
      }
      if (transformed.modelScale) {
        if (translate === undefined) {
          result.modelScale = transformed.modelScale;
          result.checks.push('model_space_uniform_scale');
        } else {
          result.translation = { ...translate, entityCount: transformed.modelScale.entityCount };
          result.checks.push('model_space_translation');
        }
      }
      if (transformed.dimensionOverrides.length) {
        result.dimensionOverrides = transformed.dimensionOverrides;
        result.checks.push('dimension_linear_scale_and_display');
      }
      if (annotations.some(edit => edit.displayText !== undefined)) result.checks.push('dimension_display_text');
      for (const [key, records] of Object.entries(titleChanges)) {
        if (!records.length) continue;
        result[key] = records;
        result.checks.push(key);
        result.operation = 'edit_model_space_batch';
      }
      if (added.length) {
        result.newDimensions = added;
        result.checks.push('new_native_dimensions');
        if (addedDefpoints) result.checks.push('auto_created_defpoints_layer');
        if (result.operation !== 'edit_model_space_batch' && !entities.length && !annotations.length
            && !textEdits.length && !addedLines.length && !addedGeometry.length && !addedLayers.length && !updatedHatches.length) {
          result.operation = 'add_model_space_dimensions';
        }
      }
      if (addedLines.length) {
        result.newLines = addedLines;
        result.checks.push('new_native_lines');
      }
      if (addedGeometry.length || addedLayers.length) result.operation = 'edit_model_space_batch';
      if (addedGeometry.length) {
        result.newGeometry = addedGeometry;
        result.checks.push('new_native_geometry');
      }
      if (addedLayers.length) {
        result.newLayers = addedLayers;
        result.checks.push('new_native_layers');
      }
      if (verifiedDeletedHatches.length) {
        result.deletedHatches = verifiedDeletedHatches;
        result.checks.push('deleted_hatches');
        result.operation = 'edit_model_space_batch';
      }
      if (verifiedDetachedHatches.length) {
        result.detachHatches = verifiedDetachedHatches;
        result.checks.push('detached_hatches');
        result.operation = 'edit_model_space_batch';
      }
      if (verifiedDeletedEntities.length) {
        result.deletedEntities = verifiedDeletedEntities;
        result.checks.push('deleted_entities');
        result.operation = 'edit_model_space_batch';
      }
      if (verifiedExploded.exploded.length) {
        result.explodedEntities = verifiedExploded.exploded;
        result.explodedCreatedHandles = verifiedExploded.createdHandles;
        result.checks.push('exploded_entities');
        result.operation = 'edit_model_space_batch';
      }
      if (updatedHatches.length) {
        result.hatches = updatedHatches;
        result.checks.push('hatch_boundaries');
      }
      if (associatedHatches.length) {
        result.associatedHatches = associatedHatches;
        result.checks.push('associative_hatch_boundaries');
      }
      if (topology) {
        result.topology = topology;
        result.checks.push('no_new_open_endpoints');
      }
      if (textChanges.length) {
        result.textChanges = textChanges;
        result.checks.push('exact_target_text');
        result.operation = 'edit_model_space_batch';
      }
      if (attributeChanges.length) {
        result.blockAttributes = attributeChanges;
        result.checks.push('block_attributes');
        result.operation = 'edit_model_space_batch';
      }
      if (clonedEntities.length) {
        result.clones = clonedEntities;
        result.checks.push('cloned_entities');
        result.operation = 'edit_model_space_batch';
      }
      if (verifiedEntityMoves.length) {
        result.entityMoves = verifiedEntityMoves;
        const movedAttributeCount = verifiedEntityMoves.reduce((sum, item) => sum + (item.movedAttributeCount ?? 0), 0);
        if (movedAttributeCount) result.movedAttributeCount = movedAttributeCount;
        result.checks.push('entity_moves');
        result.operation = 'edit_model_space_batch';
      }
      if (automatic.length) result.checks.push('automatic_associative_dimensions');
      if (volume) {
        result.volume = volume;
        result.checks.push('hopper_sections_and_equal_volume');
      }
      return result;
    },
  };
}
