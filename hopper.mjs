export const hopperBlockReference = 'AD23';

export const hopperPlanTool = {
  name: 'plan_hopper_resize',
  description: '只读计算 JHY20M-01 硅砂秤斗的等内腔容积改径方案。从 DWG 核对三处视图，求新高度，提出未指定尺寸的处理规则并列出联动项。',
  inputSchema: {
    type: 'object',
    properties: {
      dwgPath: { type: 'string', description: 'JHY20M-01 硅砂秤斗 DWG 的完整路径。' },
      upperDiameter: { type: 'number', exclusiveMinimum: 0, description: '上口目标外径，使用原图单位。' },
    },
    required: ['dwgPath', 'upperDiameter'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

function near(actual, expected, label, tolerance = 1e-5) {
  if (!Number.isFinite(actual) || Math.abs(actual - expected) > tolerance) {
    throw new Error(`${label} 不符，实测 ${actual}，预期 ${expected}。`);
  }
}

function entityLookup(entities) {
  const byHandle = new Map(entities.map(entity => [entity.handle, entity]));
  return (handle, type) => {
    const entity = byHandle.get(handle);
    if (entity?.type !== type) throw new Error(`JHY20M-01 配置缺少 ${type} ${handle}。`);
    return entity;
  };
}

function horizontal(line) {
  near(line.start.y, line.end.y, `${line.handle} 水平标高`);
  near(line.start.z, 0, `${line.handle} 起点平面`);
  near(line.end.z, 0, `${line.handle} 终点平面`);
  return {
    y: (line.start.y + line.end.y) / 2,
    center: (line.start.x + line.end.x) / 2,
    width: Math.abs(line.start.x - line.end.x),
  };
}

function coneLine(line, center, side) {
  const [low, high] = [line.start, line.end].sort((left, right) => left.y - right.y);
  const lowRadius = (low.x - center) * side;
  const highRadius = (high.x - center) * side;
  const slope = (highRadius - lowRadius) / (high.y - low.y);
  if (!(high.y > low.y && highRadius > lowRadius && lowRadius > 0)) {
    throw new Error(`${line.handle} 无法确定锥壁半径与标高关系。`);
  }
  return { slope, low: { y: low.y, radius: lowRadius }, high: { y: high.y, radius: highRadius },
    atRadius: radius => low.y + (radius - lowRadius) / slope };
}

function compareConeEnds(source, target, label) {
  for (const end of ['low', 'high']) {
    near(source[end].y, target[end].y, `${label} ${end} 标高`);
    near(source[end].radius, target[end].radius, `${label} ${end} 半径`);
  }
}

function compareVerticalWall(line, axis, side, top, bottom, radius) {
  const [low, high] = [line.start, line.end].sort((left, right) => left.y - right.y);
  near(low.y, bottom, `${line.handle} 下端标高`);
  near(high.y, top, `${line.handle} 上端标高`);
  near((low.x - axis) * side, radius, `${line.handle} 下端半径`);
  near((high.x - axis) * side, radius, `${line.handle} 上端半径`);
}

function section(upperRadius, lowerRadius, topY, bottomY, taper) {
  const upperJoinY = taper.atRadius(upperRadius);
  const lowerJoinY = taper.atRadius(lowerRadius);
  const cylinderHeight = topY - upperJoinY;
  const coneHeight = upperJoinY - lowerJoinY;
  const outletHeight = lowerJoinY - bottomY;
  if (!(cylinderHeight > 0 && coneHeight > 0 && outletHeight > 0)) {
    throw new Error('内腔尺寸不成立，直筒、圆台和出料短筒高度必须为正。');
  }
  const cylinder = Math.PI * upperRadius ** 2 * cylinderHeight;
  const cone = Math.PI * coneHeight / 3
    * (upperRadius ** 2 + upperRadius * lowerRadius + lowerRadius ** 2);
  const outlet = Math.PI * lowerRadius ** 2 * outletHeight;
  return { upperJoinY, lowerJoinY, cylinderHeight, coneHeight, outletHeight,
    volume: cylinder + cone + outlet };
}

function measure(data) {
  const get = entityLookup(data.entities);
  const upper = horizontal(get('36D2', 'LINE'));
  const junction = horizontal(get('36D4', 'LINE'));
  const outletTop = horizontal(get('36D1', 'LINE'));
  const outletBottom = horizontal(get('36DC', 'LINE'));
  const cylinder = get('A4F2', 'CIRCLE');
  const inner = get('A4F1', 'CIRCLE');
  const outlet = get('413C', 'CIRCLE');
  const innerOutlet = get('413D', 'CIRCLE');
  const ring = get('A563', 'ARC');
  for (const entity of [cylinder, inner, outlet, innerOutlet, ring]) {
    near(entity.center.x, upper.center, `${entity.handle} 与主视图轴线`);
    near(entity.center.y, cylinder.center.y, `${entity.handle} 与俯视图圆心`);
  }
  near(upper.width, 2 * cylinder.radius, '主视图和俯视图上口直径');
  near(junction.width, upper.width, '直筒上、下口直径');
  near(outletTop.width, 2 * outlet.radius, '出料口顶端直径');
  near(outletBottom.width, 2 * outlet.radius, '出料口底端直径');
  for (const line of [junction, outletTop, outletBottom]) near(line.center, upper.center, '主视图轴线');

  const taper = coneLine(get('A491', 'LINE'), upper.center, 1);
  const otherTaper = coneLine(get('A490', 'LINE'), upper.center, -1);
  const exterior = coneLine(get('36D5', 'LINE'), upper.center, 1);
  const otherExterior = coneLine(get('36D6', 'LINE'), upper.center, -1);
  near(taper.slope, otherTaper.slope, '左右锥段内壁坡度');
  near(taper.slope, exterior.slope, '锥段内外壁坡度');
  near(otherTaper.atRadius(inner.radius), taper.atRadius(inner.radius), '左右内锥壁交界');
  near(exterior.atRadius(cylinder.radius), junction.y, '主视图外筒锥交界');
  near(exterior.atRadius(outlet.radius), outletTop.y, '主视图外锥与出料口交界');
  near(exterior.high.y, junction.y, '外锥上端实际终点');
  near(exterior.low.y, outletTop.y, '外锥下端实际终点');
  compareConeEnds(taper, otherTaper, '主视图左右内锥');
  compareConeEnds(exterior, otherExterior, '主视图左右外锥');
  compareVerticalWall(get('36D9', 'LINE'), upper.center, -1, upper.y, junction.y, cylinder.radius);
  compareVerticalWall(get('4E10', 'LINE'), upper.center, -1, upper.y, junction.y, inner.radius);
  compareVerticalWall(get('4E14', 'LINE'), upper.center, 1, upper.y, junction.y, inner.radius);

  const block = data.blockDefinitions?.[hopperBlockReference];
  if (!block?.editable || block.name !== 'GSCD-2') {
    throw new Error('未找到唯一可编辑的左侧装配视图 GSCD-2（AD23）。');
  }
  const inBlock = entityLookup(block.entities);
  const leftUpper = horizontal(inBlock('ACD5', 'LINE'));
  const leftJunction = horizontal(inBlock('ACD7', 'LINE'));
  const leftOutlet = horizontal(inBlock('ACE2', 'LINE'));
  for (const [left, main] of [[leftUpper, upper], [leftJunction, junction], [leftOutlet, outletBottom]]) {
    near(left.width, main.width, '左侧装配视图对应直径');
    near(left.y, main.y, '左侧装配视图对应标高');
  }
  compareConeEnds(taper, coneLine(inBlock('AD22', 'LINE'), leftUpper.center, 1), '左侧装配右内锥');
  compareConeEnds(taper, coneLine(inBlock('ACDA', 'LINE'), leftUpper.center, -1), '左侧装配左内锥');
  compareConeEnds(exterior, coneLine(inBlock('ACD8', 'LINE'), leftUpper.center, 1), '左侧装配右外锥');
  compareConeEnds(exterior, coneLine(inBlock('ACD9', 'LINE'), leftUpper.center, -1), '左侧装配左外锥');
  compareVerticalWall(inBlock('ACDD', 'LINE'), leftUpper.center, -1, upper.y, junction.y, cylinder.radius);
  compareVerticalWall(inBlock('ACDE', 'LINE'), leftUpper.center, -1, upper.y, junction.y, inner.radius);
  compareVerticalWall(inBlock('AD1A', 'LINE'), leftUpper.center, 1, upper.y, junction.y, inner.radius);

  for (const [handle, expected] of [
    ['4FCC', upper.width], ['4E18', upper.y - junction.y],
    ['4E19', junction.y - outletBottom.y], ['4FB5', outletBottom.width], ['A722', 2 * ring.radius],
  ]) near(get(handle, 'DIMENSION').measurement, expected, `尺寸标注 ${handle}`);

  return {
    upper, junction, outletTop, outletBottom, taper, exterior,
    innerRadius: inner.radius, outerRadius: cylinder.radius,
    outletRadius: outlet.radius, innerOutletRadius: innerOutlet.radius, ringRadius: ring.radius,
    innerSection: section(inner.radius, innerOutlet.radius, upper.y, outletBottom.y, taper),
    minUpperAssemblyHeight: upper.y - horizontal(get('36DE', 'LINE')).y,
    ringRadii: Object.fromEntries(['A4F3', 'A4F4', 'A563', 'A590', 'A592'].map(
      (handle, index) => [handle, get(handle, index < 2 ? 'CIRCLE' : 'ARC').radius],
    )),
  };
}

export function recognizeHopper(data) {
  if (!Array.isArray(data?.entities)) return null;
  const get = entityLookup(data.entities);
  try {
    const upper = horizontal(get('36D2', 'LINE'));
    const join = horizontal(get('36D4', 'LINE'));
    const outlet = horizontal(get('36DC', 'LINE'));
    const circle = get('A4F2', 'CIRCLE');
    const dimension = get('4FCC', 'DIMENSION');
    const assembly = get(hopperBlockReference, 'INSERT');
    if (assembly.blockName !== 'GSCD-2' || dimension.definition?.kind !== 'rotated'
        || !(upper.y > join.y && join.y > outlet.y && upper.width > outlet.width)) return null;
    near(upper.width, 2 * circle.radius, '上口线宽与俯视圆直径');
    near(join.width, upper.width, '筒锥交界宽度');
    near(circle.center.x, upper.center, '上口轴线');
    near(dimension.measurement, upper.width, '上口尺寸');
    near(dimension.definition.first.y, upper.y, '上口尺寸第一界线');
    near(dimension.definition.second.y, upper.y, '上口尺寸第二界线');
    near((dimension.definition.first.x + dimension.definition.second.x) / 2, upper.center, '上口尺寸中心');
    const detailWidth = get('BE4', 'DIMENSION');
    const detailLeft = get('4AD', 'LINE');
    const detailRight = get('4AE', 'LINE');
    const referenceNote = get('B8D', 'TEXT');
    if (!referenceNote.text.includes('气锤支架')) return null;
    near(detailWidth.measurement, Math.abs(detailRight.start.x - detailLeft.start.x), '支架详图宽度');
    near(detailWidth.definition.first.x, detailLeft.start.x, '支架详图左侧');
    near(detailWidth.definition.second.x, detailRight.start.x, '支架详图右侧');
    return {
      profile: 'JHY20M-01',
      upperOuterDiameter: 2 * circle.radius,
      upperHandles: { front: '36D2', top: 'A4F2', dimension: '4FCC', assembly: hopperBlockReference },
      bracketDetail: { width: detailWidth.measurement, handles: ['4AD', '4AE', 'BE4'], note: '气锤支架详图' },
      equalVolumeAction: 'plan_hopper_resize',
    };
  } catch {
    return null;
  }
}

export function planHopperResize(data, upperDiameter) {
  const m = measure(data);
  if (!Number.isFinite(upperDiameter) || upperDiameter <= 2 * m.outletRadius) {
    throw new Error('目标上口外径须为有效数值且大于出料口外径。');
  }
  if (Math.abs(upperDiameter - m.upper.width) < 1e-8) throw new Error('目标外径与现有外径相同。');
  const deltaRadius = (upperDiameter - m.upper.width) / 2;
  const newOuterRadius = m.outerRadius + deltaRadius;
  const newInnerRadius = m.innerRadius + deltaRadius;
  const newUpperInnerJoinY = m.taper.atRadius(newInnerRadius);
  const newJunctionY = m.exterior.atRadius(newOuterRadius);
  const withoutCylinder = Math.PI * (newUpperInnerJoinY - m.innerSection.lowerJoinY) / 3
    * (newInnerRadius ** 2 + newInnerRadius * m.innerOutletRadius + m.innerOutletRadius ** 2)
    + Math.PI * m.innerOutletRadius ** 2 * m.innerSection.outletHeight;
  const cylinderHeight = (m.innerSection.volume - withoutCylinder) / (Math.PI * newInnerRadius ** 2);
  const newTopY = newUpperInnerJoinY + cylinderHeight;
  const newInner = section(newInnerRadius, m.innerOutletRadius, newTopY, m.outletBottom.y, m.taper);
  if (newTopY - newJunctionY <= m.minUpperAssemblyHeight) {
    throw new Error('在保持原锥坡和上部组件高度的方案下，直筒空间不足，需改选结构方案。');
  }

  return {
    drawing: data.drawing,
    identification: recognizeHopper(data),
    volumeUnits: 'drawing_unit_cubed',
    about: '此结果为只读设计方案。容积按可读内壁截面旋转得到，由直筒、锥台和出料短筒组成。',
    before: {
      upperOuterDiameter: m.upper.width, upperInnerDiameter: 2 * m.innerRadius,
      topY: m.upper.y, junctionY: m.junction.y,
      outerRingDiameter: 2 * m.ringRadius, inner: m.innerSection,
    },
    after: {
      upperOuterDiameter: upperDiameter, upperInnerDiameter: 2 * newInnerRadius,
      topY: newTopY, junctionY: newJunctionY, outerRingDiameter: 2 * (m.ringRadius + deltaRadius),
      inner: newInner, cylinderHeight: newTopY - newJunctionY,
      coneHeight: newJunctionY - m.outletTop.y, lowerHeight: newJunctionY - m.outletBottom.y,
      overallHeight: newTopY - m.outletBottom.y,
    },
    fixed: {
      axisX: m.upper.center, outletBottomY: m.outletBottom.y, outletTopY: m.outletTop.y,
      outletOuterDiameter: 2 * m.outletRadius, outletInnerDiameter: 2 * m.innerOutletRadius,
      outletExternalHeight: m.outletTop.y - m.outletBottom.y,
      cylinderWallThickness: m.outerRadius - m.innerRadius,
      coneSlope: m.taper.slope, coneWallThickness: (m.taper.atRadius(m.innerRadius)
        - m.exterior.atRadius(m.innerRadius)) * m.taper.slope / Math.hypot(1, m.taper.slope),
      outerRingRadialOffset: m.ringRadius - m.outerRadius,
    },
    delta: { radial: deltaRadius, topY: newTopY - m.upper.y, junctionY: newJunctionY - m.junction.y },
    relativeVolumeError: (newInner.volume - m.innerSection.volume) / m.innerSection.volume,
    linked: {
      front: ['36D2', '36D4', '36D5', '36D6', '36D7', '36D9', '37BF', '4E10', '4E14', 'A490', 'A491'],
      top: ['A4F1', 'A4F2', 'A4F3', 'A4F4', 'A563', 'A590', 'A592'],
      assembly: { blockReference: hopperBlockReference, entities: ['ACD5', 'ACD7', 'ACD8', 'ACD9', 'ACDA', 'AD22'] },
      dimensions: ['4FCC', '4E18', '4E19', '4E16', 'A492', 'A722', '568F', '5A4F'],
      decisions: [
        '沿原锥壁坡度扩展锥段，保留下部原壁面和出料口。',
        '上部槽钢环保持相对筒壁的径向偏距，随上口和新标高移动。',
        '上部安装件按组刚性迁移，保持零件规格、孔径、局部孔距和夹角。核对与独立设备或基础的接口。',
        '锥段和下部附件保持原安装位置。核对 750 文字的指向和支架接触线。',
      ],
    },
  };
}

export function verifyHopperResize(before, after, target) {
  const plan = planHopperResize(before, target);
  const original = measure(before);
  const m = measure(after);
  for (const [actual, expected, label] of [
    [m.upper.width, target, '上口直径'],
    [m.upper.y, plan.after.topY, '新上口标高'],
    [m.junction.y, plan.after.junctionY, '新筒锥交界'],
    [m.outletBottom.y, plan.fixed.outletBottomY, '出料口标高'],
    [m.outletTop.y, plan.fixed.outletTopY, '出料短筒上端'],
    [2 * m.outletRadius, plan.fixed.outletOuterDiameter, '出料口外径'],
    [2 * m.innerOutletRadius, plan.fixed.outletInnerDiameter, '出料口内径'],
    [m.outerRadius - m.innerRadius, plan.fixed.cylinderWallThickness, '直筒板厚'],
    [m.taper.slope, plan.fixed.coneSlope, '锥壁坡度'],
    [m.taper.atRadius(m.innerOutletRadius), plan.before.inner.lowerJoinY, '下部锥壁位置'],
    [2 * m.ringRadius, plan.after.outerRingDiameter, '上部槽钢环外径'],
    [m.taper.high.y - m.junction.y, original.taper.high.y - original.junction.y, '内锥上端偏距'],
    [m.taper.low.y, original.taper.low.y, '内锥下端实际终点'],
    [m.minUpperAssemblyHeight, original.minUpperAssemblyHeight, '上部组件对应的安装标高差'],
  ]) near(actual, expected, label);
  for (const [handle, radius] of Object.entries(original.ringRadii)) {
    near(m.ringRadii[handle], radius + plan.delta.radial, `俯视轮廓 ${handle} 半径`);
  }
  const reference = plan.before.inner.volume;
  const relativeVolumeError = (m.innerSection.volume - reference) / reference;
  near(relativeVolumeError, 0, '重开后的内腔容积相对误差', 1e-8);
  return { before: reference, after: m.innerSection.volume, relativeVolumeError, units: plan.volumeUnits };
}

export function planHopperOutletResize(data, outletDiameter) {
  const m = measure(data);
  const outletRadius = outletDiameter / 2;
  const radial = outletRadius - m.outletRadius;
  const innerOutletRadius = m.innerOutletRadius + radial;
  if (!Number.isFinite(outletRadius) || !(innerOutletRadius > 0 && outletRadius < m.outerRadius)) {
    throw new Error('出料口尺寸须满足板厚要求，且小于上口外径。');
  }
  if (Math.abs(radial) < 1e-8) throw new Error('目标出料口外径与原值相同。');
  const junctionShift = -radial / m.exterior.slope;
  const junctionY = m.junction.y + junctionShift;
  // Translate the taper radially at its lower end while preserving slope and outlet elevations.
  const taper = { atRadius: radius => m.taper.atRadius(radius - radial) };
  const upperJoin = taper.atRadius(m.innerRadius);
  const lowerJoin = taper.atRadius(innerOutletRadius);
  const withoutCylinder = Math.PI * (upperJoin - lowerJoin) / 3
    * (m.innerRadius ** 2 + m.innerRadius * innerOutletRadius + innerOutletRadius ** 2)
    + Math.PI * innerOutletRadius ** 2 * (lowerJoin - m.outletBottom.y);
  const height = (m.innerSection.volume - withoutCylinder) / (Math.PI * m.innerRadius ** 2);
  const topY = upperJoin + height;
  const inner = section(m.innerRadius, innerOutletRadius, topY, m.outletBottom.y, taper);
  if (topY - junctionY <= m.minUpperAssemblyHeight) {
    throw new Error('保持原锥坡及组件安装高度时，剩余直筒高度不足。');
  }
  return {
    before: { upperOuterDiameter: m.upper.width, outletOuterDiameter: 2 * m.outletRadius,
      topY: m.upper.y, junctionY: m.junction.y, inner: m.innerSection },
    after: { upperOuterDiameter: m.upper.width, outletOuterDiameter: outletDiameter,
      topY, junctionY, inner, cylinderHeight: topY - junctionY, lowerHeight: junctionY - m.outletBottom.y,
      overallHeight: topY - m.outletBottom.y, outerRingDiameter: 2 * m.ringRadius },
    fixed: { outletBottomY: m.outletBottom.y, cylinderWallThickness: m.outerRadius - m.innerRadius },
    delta: { radial: 0, outlet: radial, topY: topY - m.upper.y, junctionY: junctionShift },
  };
}

export function verifyHopperOutletResize(before, after, target) {
  const plan = planHopperOutletResize(before, target);
  const original = measure(before);
  const m = measure(after);
  for (const [actual, expected, label] of [
    [2 * m.outletRadius, target, '出料口外径'],
    [m.upper.width, original.upper.width, '上口外径'],
    [m.innerRadius, original.innerRadius, '直筒内径'],
    [m.outletRadius - m.innerOutletRadius, original.outletRadius - original.innerOutletRadius, '出料口板厚'],
    [m.outletTop.y, original.outletTop.y, '出料口上端标高'],
    [m.outletBottom.y, original.outletBottom.y, '出料口下端标高'],
    [m.upper.y, plan.after.topY, '新上口标高'],
    [m.junction.y, plan.after.junctionY, '筒锥交界'],
    [m.taper.slope, original.taper.slope, '内锥壁坡度'],
    [m.exterior.slope, original.exterior.slope, '外锥壁坡度'],
    [m.taper.low.y, original.taper.low.y, '内锥下端实际终点'],
    [m.taper.high.y - m.junction.y, original.taper.high.y - original.junction.y, '内锥上端偏距'],
    [m.minUpperAssemblyHeight, original.minUpperAssemblyHeight, '上部组件安装标高差'],
  ]) near(actual, expected, label);
  const reference = original.innerSection.volume;
  const relativeVolumeError = (m.innerSection.volume - reference) / reference;
  near(relativeVolumeError, 0, '重开后的内腔容积相对误差', 1e-8);
  return { before: reference, after: m.innerSection.volume, relativeVolumeError, units: 'drawing_unit_cubed' };
}
