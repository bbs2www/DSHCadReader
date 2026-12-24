import { isDeepStrictEqual } from 'node:util';
import {
  additionDirection, additionMeasurement, definitionFields, matches, matchesMeasurement, sameAnchor,
} from './edit-schemas.mjs';

export function verifyTextChanges(edits, expected, observed) {
  const current = observed ? new Map(observed.entities.map(e => [e.handle, e])) : null;
  return edits.map(({ handle, expectedText, newText }) => {
    const target = expected.entities.find(entity => entity.handle === handle);
    if (!target || (target.type !== 'TEXT' && target.type !== 'MTEXT') || target.text !== expectedText) {
      throw new Error(`文字 ${handle} 的源图类型或原文不符。`);
    }
    target.text = newText;
    if (current) {
      const next = current.get(handle);
      if (next?.textBox) target.textBox = next.textBox;
      else delete target.textBox;
    }
    return { handle, before: expectedText, after: newText };
  });
}

function dimensionOverrideTargets(entities, overrides) {
  const targets = new Map();
  for (const edit of overrides) {
    const selected = entities.filter(entity => entity.type === 'DIMENSION'
      && (!edit.handles || edit.handles.includes(entity.handle))
      && (!edit.layer || edit.layer.toLowerCase() === entity.layer.toLowerCase())
      && (!edit.kinds || edit.kinds.includes(entity.definition?.kind)));
    if (!selected.length || (edit.handles && edit.handles.length !== selected.length)) {
      throw new Error('标注批量覆盖未匹配全部指定目标。');
    }
    for (const entity of selected) {
      if (!entity.definition || targets.has(entity.handle)) throw new Error('标注类型不支持或重复覆盖 ' + entity.handle);
      targets.set(entity.handle, edit);
    }
  }
  return targets;
}

export function verifyDrawingSettings(dimStyle, ltscale, expected, observed) {
  const result = {};
  if (ltscale !== undefined) {
    if (!matches(ltscale, observed.ltscale)) {
      throw new Error(`全局线型比例 LTSCALE 重开核验不符（预期 ${ltscale}，实测 ${observed.ltscale}）。`);
    }
    expected.ltscale = observed.ltscale;
    result.ltscale = observed.ltscale;
  }
  if (dimStyle !== undefined) {
    const isCurrent = !dimStyle.name
      || dimStyle.name.toLowerCase() === (observed.currentDimensionStyle ?? '').toLowerCase();
    if (isCurrent && observed.dimStyle) {
      for (const key of ['textHeight', 'arrowSize', 'extensionOffset', 'extensionExtend', 'textGap', 'decimals', 'scale', 'textInsideHorizontal', 'textOutsideHorizontal']) {
        if (dimStyle[key] !== undefined && !matches(dimStyle[key], observed.dimStyle[key])) {
          throw new Error(`标注样式 ${key} 重开核验不符（预期 ${dimStyle[key]}，实测 ${observed.dimStyle[key]}）。`);
        }
      }
      expected.currentDimensionStyle = observed.currentDimensionStyle;
      expected.dimStyle = observed.dimStyle;
      result.dimStyle = observed.dimStyle;
    } else {
      result.dimStyle = { ...dimStyle };
    }
    const targetStyle = (dimStyle.name ?? observed.currentDimensionStyle ?? '').toLowerCase();
    const obsMap = new Map(observed.entities.map(e => [e.handle, e]));
    for (const e of expected.entities) {
      if (e.type !== 'DIMENSION' || (e.dimensionStyle ?? '').toLowerCase() !== targetStyle) continue;
      const next = obsMap.get(e.handle);
      if (!next) continue;
      if (e.definition && next.definition) {
        if (!matchingDefinition(e.definition, next.definition, e.definition.rotation)) {
          throw new Error(`刷新标注样式后，标注 ${e.handle} 的定义点出现预期之外的偏移。`);
        }
        e.definition = next.definition;
      }
      if (next.measurement !== undefined && matches(e.measurement, next.measurement)) {
        e.measurement = next.measurement;
      }
      if (next.textPosition) e.textPosition = next.textPosition;
      if (next.box) e.box = next.box;
    }
  }
  return result;
}

export function verifyDrawingTransform(scale, overrides, expected, observed) {
  if (!scale && !overrides.length) return { dimensionOverrides: [] };
  const targetDimensions = dimensionOverrideTargets(expected.entities, overrides);
  const current = new Map(observed.entities.map(entity => [entity.handle, entity]));
  const placements = new Map(scale?.placements?.map(move => [move.handle, move]));
  const dimensionOverrides = [];
  const excludedScaleLayers = new Set((scale?.excludeLayers ?? []).map(l => l.toLowerCase()));
  for (const entity of expected.entities) {
    const next = current.get(entity.handle);
    const edit = targetDimensions.get(entity.handle);
    const skippedByScale = scale && (excludedScaleLayers.has(entity.layer.toLowerCase())
      || (scale.skipProxyEntities && entity.type === 'ACAD_PROXY_ENTITY'));
    if (scale && !skippedByScale) verifyScaledEntity(entity, next, scale, placements.get(entity.handle));
    if (entity.type !== 'DIMENSION' || (!edit && !scale)) continue;
    const beforeScale = entity.dimensionLinearScale;
    const ratio = edit?.linearScale ?? (scale?.preserveDimensionValues ? beforeScale / scale.factor : beforeScale);
    const text = edit?.displayText ?? entity.dimensionText ?? '';
    const geometricMeasurement = next?.definition && additionMeasurement(next.definition, next.definition.rotation ?? 0);
    const expectedMeasurement = entity.measurement * (scale?.factor ?? 1) * ratio / beforeScale;
    if (!matches(ratio, next?.dimensionLinearScale) || text !== (next?.dimensionText ?? '')
        || !matches(expectedMeasurement, next?.measurement) || !Number.isFinite(geometricMeasurement)) {
      throw new Error('标注 ' + entity.handle + ' 重开后的测量比例、数值或显示文字与请求不符。');
    }
    if (entity.definition && next?.definition) {
      if (!scale && !matchingDefinition(entity.definition, next.definition, entity.definition.rotation)) {
        throw new Error('标注 ' + entity.handle + ' 重开后的定义点出现预期之外的偏移。');
      }
      entity.definition = next.definition;
    }
    entity.dimensionLinearScale = next.dimensionLinearScale;
    entity.dimensionText = next.dimensionText;
    entity.measurement = next.measurement;
    if (next.textPosition) entity.textPosition = next.textPosition;
    if (next.box) entity.box = next.box;
    if (edit || scale?.preserveDimensionValues) {
      dimensionOverrides.push({ handle: entity.handle, geometricMeasurement, measurement: next.measurement,
        linearScale: next.dimensionLinearScale, displayText: next.dimensionText });
    }
  }
  return { ...(scale ? { modelScale: { factor: scale.factor, basePoint: scale.basePoint,
    preserveDimensionValues: scale.preserveDimensionValues, entityCount: expected.entities.length } } : {}), dimensionOverrides };
}

function verifyScaledEntity(entity, next, { factor, basePoint, frame, translation }, { dx = 0, dy = 0 } = {}) {
  const shift = { x: dx + (translation?.dx ?? 0), y: dy + (translation?.dy ?? 0), z: 0 };
  const anchor = point => ({ ...point, ...Object.fromEntries(['x', 'y', 'z']
    .map(axis => [axis, basePoint[axis] + (point[axis] - basePoint[axis]) * factor + shift[axis]])) });
  const wanted = {};
  for (const key of ['start', 'end', 'center', 'position', 'alignmentPoint']) {
    if (entity[key]) wanted[key] = anchor(entity[key]);
  }
  if (entity.vertices) wanted.vertices = entity.handle === frame?.handle ? frame.vertices : entity.vertices.map(anchor);
  if (entity.normal && entity.elevation !== undefined) {
    const origin = ['x', 'y', 'z'].reduce((sum, axis) => sum + basePoint[axis] * entity.normal[axis], 0);
    wanted.elevation = origin + (entity.elevation - origin) * factor
      + shift.x * entity.normal.x + shift.y * entity.normal.y;
  }
  for (const key of ['radius', 'height', 'width']) {
    if (entity[key] !== undefined) wanted[key] = entity[key] * factor;
  }
  if (entity.scale) wanted.scale = Object.fromEntries(Object.entries(entity.scale).map(([axis, value]) => [axis, value * factor]));
  if (entity.attributes) {
    wanted.attributes = entity.attributes.map(att => ({ ...att, position: anchor(att.position) }));
  }
  if (entity.definition) {
    const { kind, rotation } = entity.definition;
    const definition = { kind, ...Object.fromEntries(definitionFields[kind].map(key => [key, anchor(entity.definition[key])])) };
    if (!next?.definition || !matchingDefinition(definition, next.definition, rotation)
        || (rotation !== undefined && !matches(rotation, next.definition.rotation))) {
      throw new Error('标注 ' + entity.handle + ' 的缩放定义点未通过核验。');
    }
    entity.definition = next.definition;
  }
  if (!next || !matches(wanted, next)) {
    const mismatch = next && Object.keys(wanted).find(key => !matches(wanted[key], next[key]));
    const detail = mismatch ? `（${mismatch}，预期 ${JSON.stringify(wanted[mismatch])}，实测 ${JSON.stringify(next[mismatch])}）` : '';
    throw new Error(entity.type + ' ' + entity.handle + ' 的缩放结果未通过核验' + detail + '。');
  }
  for (const key of Object.keys(wanted)) entity[key] = next[key];
  if (entity.textBox && next.textBox) entity.textBox = next.textBox;
  if (entity.type === 'INSERT' && entity.box && next.box) entity.box = next.box;
}

export function verifyTitleEdits({ titleStyles, labels, movedTexts, deletedLines, replacements }, expected, observed, created) {
  if (created.length !== labels.length || new Set(created).size !== created.length) {
    throw new Error('AutoCAD 新文字回执数量不符。');
  }
  if (![titleStyles, labels, movedTexts, deletedLines].some(items => items.length)) return {};
  const normalize = value => value?.toLowerCase();
  const verifiedStyles = titleStyles.map(({ name, font }) => {
    const previous = expected.textStyles.find(item => normalize(item.name) === normalize(name));
    const next = observed.textStyles.find(item => normalize(item.name) === normalize(name));
    if (previous || !next || normalize(next.font) !== normalize(font)) throw new Error('新文字样式 ' + name + ' 重开后的字体不符。');
    expected.textStyles.push(next);
    return next;
  });
  if (verifiedStyles.length) expected.textStyles.sort((a, b) => a.name.localeCompare(b.name));
  const source = new Map(expected.entities.map(entity => [entity.handle, entity]));
  const current = new Map(observed.entities.map(entity => [entity.handle, entity]));
  const verifiedTexts = labels.map((edit, index) => {
    const handle = created[index];
    const next = current.get(handle);
    if (source.has(handle) || next?.type !== 'TEXT' || next.text !== edit.text || next.alignmentPoint
        || !matches(edit.position, next.position) || !matches(edit.height, next.height)
        || !matches(Math.sin(next.rotation - edit.rotation), 0) || Math.cos(next.rotation - edit.rotation) <= 0
        || normalize(next.layer) !== normalize(edit.layer ?? expected.currentLayer)
        || normalize(next.textStyle) !== normalize(edit.style ?? expected.currentTextStyle)) {
      throw new Error('新文字 ' + handle + ' 的内容、位置、高度、旋转、样式或图层未通过核验。');
    }
    expected.entities.push(next);
    return next;
  });
  const verifiedMoves = movedTexts.map(({ handle, expectedText, dx, dy }) => {
    const previous = source.get(handle);
    const next = current.get(handle);
    const moved = point => ({ ...point, x: point.x + dx, y: point.y + dy });
    const anchorControlsPosition = previous?.alignmentPoint && replacements.has(handle);
    if ((previous?.type !== 'TEXT' && previous?.type !== 'MTEXT') || previous.text !== expectedText || next?.type !== previous.type
        || (!anchorControlsPosition && !matches(moved(previous.position), next.position))
        || (previous.alignmentPoint && !matches(moved(previous.alignmentPoint), next.alignmentPoint))) {
      throw new Error('文字 ' + handle + ' 平移后的位置未通过核验。');
    }
    const before = previous.position;
    previous.position = next.position;
    if (previous.alignmentPoint) previous.alignmentPoint = next.alignmentPoint;
    if (previous.textBox && next.textBox) previous.textBox = next.textBox;
    return { handle, before, after: next.position };
  });
  const verifiedDeletions = deletedLines.map(({ handle, start, end }) => {
    const entity = source.get(handle);
    const endpointsMatch = entity?.type === 'LINE' && (
      matches({ start, end }, entity) || matches({ start: end, end: start }, entity)
    );
    if (!endpointsMatch || current.has(handle)) {
      throw new Error('直线 ' + handle + ' 的原始坐标或删除结果不符。');
    }
    const dependency = expected.entities.find(item => {
      if (item.hatchBoundaryHandles?.includes(handle)) return true;
      if (item.type !== 'DIMENSION') return false;
      const { first, second } = item.definition ?? {};
      return (sameAnchor(start, first) && sameAnchor(end, second)) || (sameAnchor(end, first) && sameAnchor(start, second));
    });
    if (dependency) throw new Error('直线 ' + handle + ' 仍是 ' + dependency.handle + ' 的关联或标注边界。');
    return { handle, start, end };
  });
  if (verifiedTexts.length || verifiedDeletions.length) {
    const deleted = new Set(verifiedDeletions.map(item => item.handle));
    expected.entities = expected.entities.filter(entity => !deleted.has(entity.handle))
      .sort((a, b) => a.handle.localeCompare(b.handle));
    expected.entityCount += verifiedTexts.length - verifiedDeletions.length;
  }
  return { newTextStyles: verifiedStyles, newTexts: verifiedTexts, textMoves: verifiedMoves, deletedLines: verifiedDeletions };
}

export function verifyEntityMoves(entityMoves, expected, observed) {
  if (!entityMoves.length) return [];
  const source = new Map(expected.entities.map(e => [e.handle, e]));
  const current = new Map(observed.entities.map(e => [e.handle, e]));
  return entityMoves.map(({ handle, type, dx, dy }) => {
    const previous = source.get(handle);
    const next = current.get(handle);
    if (!previous || previous.type !== type || !next || next.type !== type) {
      throw new Error(`实体 ${handle} (${type}) 平移前后的类型或存在性不符。`);
    }
    if (previous.position) {
      const expectedPos = { ...previous.position, x: previous.position.x + dx, y: previous.position.y + dy };
      if (!matches(expectedPos, next.position)) {
        throw new Error(`实体 ${handle} (${type}) 平移后的位置未通过核验。`);
      }
      previous.position = next.position;
    }
    if (previous.box) {
      const expectedBox = [previous.box[0] + dx, previous.box[1] + dy, previous.box[2] + dx, previous.box[3] + dy];
      if (!matches(expectedBox, next.box)) {
        throw new Error(`实体 ${handle} (${type}) 平移后的外包范围未通过核验。`);
      }
      previous.box = next.box;
    }
    let movedAttributeCount = 0;
    if (previous.attributes && next.attributes) {
      for (let i = 0; i < previous.attributes.length; i++) {
        const expectedAttPos = { ...previous.attributes[i].position, x: previous.attributes[i].position.x + dx, y: previous.attributes[i].position.y + dy };
        if (!matches(expectedAttPos, next.attributes[i].position)) {
          throw new Error(`块 ${handle} 属性平移后的位置未通过核验。`);
        }
        previous.attributes[i].position = next.attributes[i].position;
        movedAttributeCount++;
      }
    }
    return { handle, type, dx, dy, ...(movedAttributeCount ? { movedAttributeCount } : {}) };
  });
}

export function verifyBlockAttributes(attributeEdits, expected, observed) {
  if (!attributeEdits.length) return [];
  const beforeMap = new Map(expected.entities.map(e => [e.handle, e]));
  const afterMap = new Map(observed.entities.map(e => [e.handle, e]));
  return attributeEdits.map(edit => {
    const beforeBlock = beforeMap.get(edit.blockReference);
    const afterBlock = afterMap.get(edit.blockReference);
    if (beforeBlock?.type !== 'INSERT' || afterBlock?.type !== 'INSERT') {
      throw new Error('块参照 ' + edit.blockReference + ' 不存在或不是 INSERT。');
    }
    const matchAtt = att => (!edit.handle || att.handle === edit.handle)
      && att.tag.toLowerCase() === edit.tag.toLowerCase();
    const prevAtts = (beforeBlock.attributes ?? []).filter(matchAtt);
    const nextAtts = (afterBlock.attributes ?? []).filter(matchAtt);
    if (prevAtts.length !== 1 || nextAtts.length !== 1 || prevAtts[0].text !== edit.expectedText || nextAtts[0].text !== edit.newText) {
      throw new Error(`块 ${edit.blockReference} 属性 ${edit.tag} 的原文或重开修改结果不符。`);
    }
    prevAtts[0].text = edit.newText;
    if (afterBlock.box) beforeBlock.box = afterBlock.box;
    else delete beforeBlock.box;
    return { blockReference: edit.blockReference, tag: edit.tag, before: edit.expectedText, after: edit.newText };
  });
}

export function verifyClones(cloneEdits, expected, observed, createdHandles) {
  if (!cloneEdits.length && !createdHandles.length) return [];
  const totalExpected = cloneEdits.reduce((sum, op) => sum + op.handles.length, 0);
  if (createdHandles.length !== totalExpected || new Set(createdHandles).size !== createdHandles.length) {
    throw new Error('AutoCAD 复制实体的回执数量与请求不一致。');
  }
  const existing = new Set(expected.entities.map(e => e.handle));
  const current = new Map(observed.entities.map(e => [e.handle, e]));
  let cursor = 0;
  const verified = [];
  for (const op of cloneEdits) {
    for (const sourceHandle of op.handles) {
      const newHandle = createdHandles[cursor++];
      const next = current.get(newHandle);
      if (existing.has(newHandle) || !next) {
        throw new Error(`复制生成的实体 ${newHandle} 未通过重开核对。`);
      }
      expected.entities.push(next);
      verified.push({ sourceHandle, handle: newHandle, type: next.type });
    }
  }
  expected.entities.sort((a, b) => a.handle.localeCompare(b.handle));
  expected.entityCount += verified.length;
  return verified;
}

export function acceptAutomaticDefpoints(expected, observed) {
  const isDefpoints = name => name.toLowerCase() === 'defpoints';
  if (expected.layers.some(layer => isDefpoints(layer.name))) return false;
  const layer = observed.layers.find(item => isDefpoints(item.name));
  if (!layer || !isDeepStrictEqual(layer, { name: layer.name, off: false, frozen: false,
    ...(layer.linetype === undefined ? {} : { linetype: 'Continuous' }),
    ...(layer.colorIndex === undefined ? {} : { colorIndex: 7 }) })) return false;
  const scopes = [observed, ...Object.values(observed.blockDefinitions ?? {})];
  if (scopes.some(scope => scope.entities.some(entity => isDefpoints(entity.layer)))) return false;
  expected.layers.push(layer);
  expected.layers.sort((left, right) => left.name.localeCompare(right.name));
  return true;
}

export function verifyNewLayers(layers, expected, observed) {
  const existing = new Set(expected.layers.map(layer => layer.name.toLowerCase()));
  const current = new Map(observed.layers.map(layer => [layer.name.toLowerCase(), layer]));
  const verified = layers.map(({ name, linetype, colorIndex, lineweightMm }) => {
    const next = current.get(name.toLowerCase());
    if (existing.has(name.toLowerCase()) || !next || next.off || next.frozen
        || next.colorIndex !== colorIndex || next.linetype?.toLowerCase() !== linetype.toLowerCase()
        || (lineweightMm !== undefined && !matches(lineweightMm, next.lineweightMm))) {
      throw new Error('新图层 ' + name + ' 的颜色、线型、线宽或状态未通过重开核验。');
    }
    return next;
  });
  if (verified.length) {
    expected.layers.push(...verified);
    expected.layers.sort((a, b) => a.name.localeCompare(b.name));
  }
  return verified;
}

export function verifyNewGeometry(additions, expected, observed, handles) {
  if (!additions.length && !handles.length) return [];
  if (handles.length !== additions.length || new Set(handles).size !== handles.length) {
    throw new Error('AutoCAD 新增几何回执数量不符。');
  }
  const existing = new Set(expected.entities.map(entity => entity.handle));
  const current = new Map(observed.entities.map(entity => [entity.handle, entity]));
  const verified = additions.map(({ type = 'LINE', layer, linetype, ...shape }, i) => {
    const handle = handles[i];
    const next = current.get(handle);
    if (existing.has(handle) || next?.type !== type || !matches(shape, next)
        || next.layer.toLowerCase() !== (layer ?? expected.currentLayer).toLowerCase()
        || next.linetype?.toLowerCase() !== (linetype ?? expected.currentLinetype)?.toLowerCase()) {
      throw new Error('新增 ' + type + ' ' + handle + ' 的几何、图层或线型未通过重开核验。');
    }
    expected.entities.push(next);
    return { handle, ...(additions[i].type ? { type } : {}), ...shape,
      layer: next.layer, linetype: next.linetype };
  });
  expected.entities.sort((a, b) => a.handle.localeCompare(b.handle));
  expected.entityCount += verified.length;
  return verified;
}

function matchingPolygons(wanted, observed) {
  if (!Array.isArray(observed) || wanted.length !== observed.length) return false;
  const unmatched = [...observed];
  for (const loop of wanted) {
    const match = unmatched.findIndex(other => loop.length === other.length && other.some((vertex, start) =>
      matches(loop[0], vertex) && [1, -1].some(direction => loop.every((point, i) =>
        matches(point, other[(start + i * direction + loop.length) % loop.length])))));
    if (match < 0) return false;
    unmatched.splice(match, 1);
  }
  return true;
}

export function verifyDeletedEntities(deletedEntities, expected, observed) {
  if (!deletedEntities.length) return [];
  const source = new Map(expected.entities.map(e => [e.handle, e]));
  const current = new Map(observed.entities.map(e => [e.handle, e]));
  const verified = deletedEntities.map(handle => {
    const entity = source.get(handle);
    if (!entity || current.has(handle)) {
      throw new Error('实体 ' + handle + ' 不存在或删除未生效。');
    }
    const dependency = expected.entities.find(item =>
      item.handle !== handle && (item.hatchBoundaryHandles?.includes(handle) || entity.linkedDimensions?.includes(item.handle)));
    if (dependency) throw new Error('实体 ' + handle + ' 仍被 ' + dependency.handle + ' 引用。');
    return { handle, type: entity.type };
  });
  const removed = new Set(deletedEntities);
  expected.entities = expected.entities.filter(e => !removed.has(e.handle));
  expected.entityCount -= verified.length;
  return verified;
}

export function verifyExplodedEntities(explodedEntities, expected, observed, createdHandles = []) {
  if (!explodedEntities.length && !createdHandles.length) return { exploded: [], createdHandles: [] };
  const source = new Map(expected.entities.map(e => [e.handle, e]));
  const current = new Map(observed.entities.map(e => [e.handle, e]));
  const exploded = explodedEntities.map(handle => {
    const entity = source.get(handle);
    if (!entity || current.has(handle)) {
      throw new Error('实体 ' + handle + ' 不存在或炸开未生效。');
    }
    return { handle, type: entity.type };
  });
  if (new Set(createdHandles).size !== createdHandles.length) {
    throw new Error('AutoCAD 炸开实体回执包含重复 Handle。');
  }
  const existing = new Set(expected.entities.map(e => e.handle));
  const created = createdHandles.map(handle => {
    const next = current.get(handle);
    if (existing.has(handle) || !next) {
      throw new Error(`炸开生成的实体 ${handle} 未通过重开核对。`);
    }
    return next;
  });
  const removed = new Set(explodedEntities);
  expected.entities = [...expected.entities.filter(e => !removed.has(e.handle)), ...created]
    .sort((a, b) => a.handle.localeCompare(b.handle));
  expected.entityCount += created.length - exploded.length;
  return { exploded, createdHandles };
}

export function verifyDetachedHatches(detachedHatches, expected, observed) {
  if (!detachedHatches.length) return [];
  const source = new Map(expected.entities.map(e => [e.handle, e]));
  const current = new Map(observed.entities.map(e => [e.handle, e]));
  return detachedHatches.map(handle => {
    const before = source.get(handle);
    const after = current.get(handle);
    if (before?.type !== 'HATCH' || after?.type !== 'HATCH' || after.hatchAssociative) {
      throw new Error('HATCH ' + handle + ' 解除关联未生效。');
    }
    before.hatchAssociative = false;
    delete before.hatchBoundaryHandles;
    return handle;
  });
}

export function verifyDeletedHatches(deletedHatches, expected, observed) {
  if (!deletedHatches.length) return [];
  const source = new Map(expected.entities.map(e => [e.handle, e]));
  const current = new Map(observed.entities.map(e => [e.handle, e]));
  const verified = deletedHatches.map(handle => {
    const entity = source.get(handle);
    if (entity?.type !== 'HATCH' || current.has(handle)) {
      throw new Error('HATCH ' + handle + ' 不存在或删除未生效。');
    }
    return handle;
  });
  const removed = new Set(verified);
  expected.entities = expected.entities.filter(e => !removed.has(e.handle));
  expected.entityCount -= verified.length;
  return verified;
}

export function verifyHatches(hatches, expected, observed) {
  if (!hatches.length) return [];
  const original = new Map(expected.entities.map(entity => [entity.handle, entity]));
  const current = new Map(observed.entities.map(entity => [entity.handle, entity]));
  return hatches.map(({ handle, x, y, indices, dissociate }) => {
    const before = original.get(handle);
    const after = current.get(handle);
    if (before?.type !== 'HATCH' || after?.type !== 'HATCH' || (before.hatchAssociative && !dissociate)
        || (dissociate && after.hatchAssociative)
        || !before.hatchBox || !after.hatchBox) throw new Error('HATCH ' + handle + ' 源图边界或解除关联结果不符。');
    const moved = indices && new Set(indices);
    let index = 0;
    const polygons = before.hatchPolygons?.map(loop => loop.map(point => {
      const move = !moved || moved.has(index);
      index++;
      return move ? { ...point, x: point.x + x, y: point.y + y } : point;
    }));
    const box = before.hatchBox.map((value, axis) => value + (axis % 2 ? y : x));
    if ((polygons && !matchingPolygons(polygons, after.hatchPolygons))
        || (!moved && (!matches(box, after.hatchBox) || !matches(before.hatchArea, after.hatchArea)))) {
      throw new Error('HATCH ' + handle + ' 重开后填充边界未达到目标。');
    }
    if (dissociate) {
      before.hatchAssociative = false;
      delete before.hatchBoundaryHandles;
    }
    before.hatchBox = after.hatchBox;
    if (polygons) before.hatchPolygons = after.hatchPolygons;
    if (Object.hasOwn(after, 'hatchArea')) before.hatchArea = after.hatchArea;
    return { handle, movedPoints: moved?.size ?? index, ...(dissociate ? { dissociated: true } : {}) };
  });
}

export function verifyAssociatedHatches(geometry, expected, observed, autoDissociatedHatches = []) {
  const edits = new Map(geometry.filter(edit => !edit.blockReference).map(edit => [edit.handle, edit]));
  if (!edits.size) return [];
  const dissociatedSet = new Set(autoDissociatedHatches);
  const current = new Map(observed.entities.map(entity => [entity.handle, entity]));
  const updates = [];
  for (const original of expected.entities) {
    if (original.type !== 'HATCH' || !original.hatchAssociative || !original.hatchBoundaryHandles) continue;
    const boundaries = original.hatchBoundaryHandles.flatMap(handle => edits.get(handle) ?? []);
    if (!boundaries.length) continue;
    const next = current.get(original.handle);
    const autoDissociated = dissociatedSet.has(original.handle);
    if (!next?.hatchBox || (!autoDissociated && !next.hatchAssociative) || (autoDissociated && next.hatchAssociative)) {
      throw new Error('关联填充 ' + original.handle + ' 重开后关联状态或边界无效。');
    }
    if (!original.hatchPolygons || !next?.hatchPolygons || boundaries.some(edit =>
      edit.type !== 'LINE' && (edit.type !== 'LWPOLYLINE' || edit.after.vertices.some(vertex => vertex.bulge)))) {
      // Curved (ARC) associative hatch: verify uniform translation or valid updated box/area.
      const deltas = boundaries.flatMap(({ type, before, after }) => {
        if (type === 'ARC' || type === 'CIRCLE') {
          return [{ dx: after.center.x - before.center.x, dy: after.center.y - before.center.y }];
        }
        const pts = s => s.type === 'LINE' ? [s.start, s.end] : s.vertices;
        const bPts = pts({ type, ...before });
        const aPts = pts({ type, ...after });
        return bPts.map((p, i) => ({ dx: aPts[i].x - p.x, dy: aPts[i].y - p.y }));
      });
      const firstDelta = deltas[0];
      const uniform = firstDelta && deltas.every(d => matches(d.dx, firstDelta.dx) && matches(d.dy, firstDelta.dy));
      if (uniform && original.hatchBox) {
        const expectedBox = original.hatchBox.map((v, i) => v + (i % 2 ? firstDelta.dy : firstDelta.dx));
        if (!matches(expectedBox, next.hatchBox) || (original.hatchArea !== undefined && !matches(original.hatchArea, next.hatchArea))) {
          throw new Error('关联填充 ' + original.handle + ' 重开后一致平移结果与预期不符。');
        }
      } else if (!(next.hatchArea > 0)) {
        throw new Error('关联填充 ' + original.handle + ' 含曲线边界且重开面积无效。');
      }
      for (const key of ['hatchBox', 'hatchArea']) original[key] = next[key];
      updates.push({ handle: original.handle, curved: true, movedPoints: deltas.length });
      continue;
    }
    const anchors = boundaries.flatMap(({ type, before, after }) => {
      const points = shape => type === 'LINE' ? [shape.start, shape.end] : shape.vertices;
      return points(before).map((point, i) => ({ before: point, after: points(after)[i] }));
    });
    let changes = 0;
    const polygons = original.hatchPolygons.map(loop => loop.map(point => {
      const selected = anchors.filter(anchor => sameAnchor(anchor.before, point));
      if (!selected.length) return point;
      const target = selected[0].after;
      if (selected.some(anchor => !sameAnchor(anchor.after, target))) {
        throw new Error('关联填充 ' + original.handle + ' 的共用边界顶点目标冲突。');
      }
      if (!sameAnchor(point, target)) changes++;
      return { x: target.x, y: target.y, z: target.z };
    }));
    if ((!autoDissociated && !changes) || !matchingPolygons(polygons, next.hatchPolygons) || !next.hatchBox) {
      throw new Error('关联填充 ' + original.handle + ' 重开后与修改后的源边界不一致。');
    }
    if (autoDissociated) {
      original.hatchAssociative = false;
      delete original.hatchBoundaryHandles;
    }
    for (const key of ['hatchPolygons', 'hatchBox', 'hatchArea']) original[key] = next[key];
    updates.push({ handle: original.handle, movedPoints: changes, ...(autoDissociated ? { autoDissociated: true } : {}) });
  }
  return updates;
}

function requestedDefinition(edit, original) {
  if (!edit?.translation) return edit?.definition;
  const kind = original.definition?.kind;
  if (!Object.hasOwn(definitionFields, kind)) {
    throw new Error(`${edit.handle} 的平移类型无法核对定义点。`);
  }
  const shift = point => ({ x: point.x + edit.translation.x, y: point.y + edit.translation.y,
    z: point.z + edit.translation.z });
  return { kind, ...Object.fromEntries(definitionFields[kind].map(field => [field, shift(original.definition[field])])) };
}

function matchingDefinition(wanted, observed, rotation = 0) {
  const { linePoint, ...anchors } = wanted;
  if (!matches(anchors, observed)) return false;
  if (!linePoint) return true;
  // The stored point may move along the same AutoCAD dimension line after save.
  const [dx, dy] = additionDirection(wanted, rotation);
  const offset = point => -dy * (point.x - wanted.first.x) + dx * (point.y - wanted.first.y);
  return !!observed.linePoint && matches(offset(linePoint), offset(observed.linePoint))
    && matches(linePoint.z, observed.linePoint.z);
}

export function checkDetachedLineDimensions(entities, annotations, expected) {
  const edits = entities.filter(edit => edit.type === 'LINE' && !edit.blockReference);
  if (!edits.length) return;
  const byHandle = new Map(expected.entities.map(entity => [entity.handle, entity]));
  const planned = new Map(annotations.map(annotation => [annotation.handle, annotation]));
  const anchors = edits.flatMap(edit => {
    const line = byHandle.get(edit.handle);
    return line?.type === 'LINE' ? ['start', 'end'].map(key => ({
      before: line[key], after: edit.after[key],
    })) : [];
  });
  const missing = [];
  const misplaced = [];
  for (const entity of expected.entities) {
    const definition = entity.definition;
    if (entity.type !== 'DIMENSION' || entity.associative || !definition?.first || !definition?.second) continue;
    const endpoints = ['first', 'second'].map(key => anchors.filter(anchor => sameAnchor(definition[key], anchor.before)));
    if (endpoints.some(points => !points.length)
        || !endpoints.some(points => points.some(point => !sameAnchor(point.before, point.after)))) continue;
    const replacement = requestedDefinition(planned.get(entity.handle), entity);
    if (!replacement) {
      missing.push(entity.handle);
      continue;
    }
    for (const [index, key] of ['first', 'second'].entries()) {
      if (!endpoints[index].some(point => sameAnchor(point.after, replacement[key]))) {
        const exp = endpoints[index][0]?.after;
        const got = replacement[key];
        const fmt = p => p ? `(${Number(p.x.toFixed(6))}, ${Number(p.y.toFixed(6))}, ${Number((p.z ?? 0).toFixed(6))})` : 'null';
        misplaced.push(`${entity.handle}.${key}（期望 ${fmt(exp)}，实传 ${fmt(got)}）`);
      }
    }
  }
  if (missing.length || misplaced.length) {
    const messages = [];
    if (missing.length) messages.push('非关联标注 ' + missing.join(', ') + ' 的两个定义点落在被编辑的线端上，请同步提交 definition。');
    if (misplaced.length) messages.push('非关联标注定义点 ' + misplaced.join(', ') + ' 未同步到修改后的线端。');
    throw new Error(messages.join(' '));
  }
}

export function verifyAutomaticDimensions(entities, annotations, expected, observed, enabled, receipt) {
  const scoped = new Map(expected.entities.map(entity => [entity.handle, entity]));
  const after = new Map(observed.entities.map(entity => [entity.handle, entity]));
  const listed = new Set(annotations.map(edit => edit.handle));
  const linked = entities.filter(edit => !edit.blockReference)
    .flatMap(edit => scoped.get(edit.handle)?.linkedDimensions ?? []);
  const wanted = enabled ? [...new Set(linked.filter(handle => !listed.has(handle)))].sort() : [];
  if (!isDeepStrictEqual(wanted, [...receipt].sort())) {
    throw new Error('AutoCAD 自动联动的标注与源图关联清单不符。');
  }
  return wanted.map(handle => {
    const previous = scoped.get(handle);
    const next = after.get(handle);
    if (previous?.type !== 'DIMENSION' || !previous.associative || !next?.associative
        || !Number.isFinite(next.measurement)) {
      throw new Error(`标注 ${handle} 的原生关联或重开测量值未通过核对。`);
    }
    return { handle, expectedMeasurement: previous.measurement, newMeasurement: next.measurement, automatic: true };
  });
}

export function verifyAdditions(additions, expected, observed, created) {
  if (created.length !== additions.length || new Set(created).size !== created.length) {
    throw new Error('AutoCAD 回执中的新标注数量与请求不一致。');
  }
  if (!created.length) return [];
  const previous = new Set(expected.entities.map(entity => entity.handle));
  const byHandle = new Map(observed.entities.map(entity => [entity.handle, entity]));
  const verified = additions.map((addition, index) => {
    const handle = created[index];
    const item = byHandle.get(handle);
    const { definition, expectedMeasurement, rotation, style, layer, displayText } = addition;
    if (previous.has(handle) || item?.type !== 'DIMENSION' || item.associative
        || (item.dimensionText ?? '') !== (displayText ?? '') || !matchesMeasurement(expectedMeasurement, item.measurement)
        || item.layer.toLowerCase() !== (layer ?? expected.currentLayer).toLowerCase()
        || item.dimensionStyle.toLowerCase() !== (style ?? expected.currentDimensionStyle).toLowerCase()) {
      throw new Error(`新标注 ${handle} 的类型、测量值、显示文字、样式或图层未通过重开核对。`);
    }
    if (!matchingDefinition(definition, item.definition, rotation)) {
      throw new Error(`新标注 ${handle} 的定义点或标注线位置不符。`);
    }
    if (definition.kind === 'rotated' && Math.abs(Math.sin(rotation - item.definition.rotation)) > 1e-5) {
      throw new Error(`新标注 ${handle} 的旋转角不符。`);
    }
    expected.entities.push(item);
    return { handle, measurement: item.measurement, layer: item.layer, style: item.dimensionStyle,
      associative: item.associative, definition: item.definition,
      ...(displayText !== undefined ? { displayText: item.dimensionText ?? '' } : {}),
      ...(definition.linePoint && !matches(definition.linePoint, item.definition.linePoint)
        ? { requestedLinePoint: definition.linePoint } : {}) };
  });
  expected.entities.sort((left, right) => left.handle.localeCompare(right.handle));
  expected.entityCount += verified.length;
  return verified;
}

export function describeSnapshotDiff(expected, observed) {
  if (expected.entityCount !== observed.entityCount) {
    return `entityCount ${expected.entityCount} -> ${observed.entityCount}`;
  }
  const expMap = new Map(expected.entities.map(e => [e.handle, e]));
  const obsMap = new Map(observed.entities.map(e => [e.handle, e]));
  for (const [h, e1] of expMap) {
    const e2 = obsMap.get(h);
    if (!e2) return `missing entity ${h}`;
    if (!isDeepStrictEqual(e1, e2)) {
      const key = Object.keys({ ...e1, ...e2 }).find(k => !isDeepStrictEqual(e1[k], e2[k]));
      return `${e1.type} ${h}.${key}`;
    }
  }
  for (const h of obsMap.keys()) {
    if (!expMap.has(h)) return `unexpected entity ${h}`;
  }
  return '';
}

export function verifyGeometry(entities, annotations, expected, observed) {
  const old = new Map(expected.entities.map(entity => [entity.handle, entity]));
  const current = new Map(observed.entities.map(entity => [entity.handle, entity]));
  for (const edit of entities) {
    const beforeBlock = expected.blockDefinitions?.[edit.blockReference];
    const afterBlock = observed.blockDefinitions?.[edit.blockReference];
    if (edit.blockReference && ((!beforeBlock?.editable && !edit.cloneBlockOnEdit) || !afterBlock?.editable)) {
      throw new Error(`块 ${edit.blockReference} 不是单引用可编辑静态块。`);
    }
    if (edit.blockReference && edit.cloneBlockOnEdit && !beforeBlock.editable) {
      beforeBlock.editable = afterBlock.editable;
      beforeBlock.name = afterBlock.name;
      beforeBlock.referenceCount = afterBlock.referenceCount;
    }
    const previous = edit.blockReference ? beforeBlock.entities.find(e => e.handle === edit.handle) : old.get(edit.handle);
    const next = edit.blockReference ? afterBlock.entities.find(e => e.handle === edit.handle) : current.get(edit.handle);
    if (previous?.type !== edit.type || !matches(edit.before, previous)) {
      throw new Error(`${edit.handle} 的源图类型或几何原值不符。`);
    }
    if (next?.type !== edit.type || !matches(edit.after, next)) {
      throw new Error(`${edit.handle} 重开后的几何未达到目标。`);
    }
    // Let the exact snapshot comparison check all fields outside the edit.
    for (const key of Object.keys(edit.after)) previous[key] = next[key];
    if (edit.blockReference) {
      const beforeInsert = old.get(edit.blockReference);
      const afterInsert = current.get(edit.blockReference);
      if (beforeInsert && afterInsert) {
        if (afterInsert.box) beforeInsert.box = afterInsert.box;
        else delete beforeInsert.box;
      }
    }
  }
  const verifiedAnnotations = [];
  const linkedDuringEdit = new Set(entities.filter(edit => !edit.blockReference)
    .flatMap(edit => old.get(edit.handle)?.linkedDimensions ?? []));
  for (const edit of annotations) {
    const previous = old.get(edit.handle);
    const next = current.get(edit.handle);
    if (previous?.type !== 'DIMENSION' || !matches(edit.expectedMeasurement, previous.measurement)
        || next?.type !== 'DIMENSION' || !matches(edit.newMeasurement, next.measurement)) {
      throw new Error(`${edit.handle} 的尺寸测量值与计划不符。`);
    }
    if (edit.expectedRotation !== undefined) {
      const delta = previous.definition?.rotation - edit.expectedRotation;
      if (previous.definition?.kind !== 'rotated' || !matches(Math.sin(delta), 0) || Math.cos(delta) <= 0) {
        throw new Error('标注 ' + edit.handle + ' 的 rotation 与源图不符。目前只核对原角度。');
      }
    }
    const displayOnly = edit.displayText !== undefined && !edit.definition && !edit.translation
      && !linkedDuringEdit.has(edit.handle);
    const wanted = requestedDefinition(edit, previous) ?? (displayOnly ? previous.definition : undefined);
    if (wanted) {
      if (!matchingDefinition(wanted, next.definition, previous.definition?.rotation)) {
        throw new Error(`${edit.handle} 重开后的尺寸定义点与计划不符。`);
      }
      for (const key of definitionFields[wanted.kind]) previous.definition[key] = next.definition[key];
    } else if (previous.definition && next.definition) {
      for (const key of definitionFields[previous.definition.kind]) previous.definition[key] = next.definition[key];
    }
    if (edit.displayText !== undefined) {
      if ((next.dimensionText ?? '') !== edit.displayText) {
        throw new Error('标注 ' + edit.handle + ' 重开后的显示模板与计划不符。');
      }
      previous.dimensionText = next.dimensionText;
    }
    previous.measurement = next.measurement;
    if (next.textPosition) previous.textPosition = next.textPosition;
    if (next.box) previous.box = next.box;
    verifiedAnnotations.push({
      handle: edit.handle, before: edit.expectedMeasurement, after: next.measurement,
      associative: next.associative, definition: next.definition,
      ...(edit.displayText === undefined ? {} : { displayText: edit.displayText }),
      ...(edit.automatic ? { automatic: true } : {}),
    });
  }
  if (!isDeepStrictEqual(expected, observed)) {
    const detail = describeSnapshotDiff(expected, observed);
    throw new Error('发现计划外的导出字段变化' + (detail ? '（' + detail + '）' : '') + '，未发布 DWG。');
  }
  return {
    operation: 'edit_model_space_geometry',
    geometry: entities,
    dimensions: verifiedAnnotations,
    checks: ['reopened_dwg', 'target_geometry', 'dimension_measurements', 'other_exported_model_data', 'dwg_version', 'source_sha256'],
  };
}
