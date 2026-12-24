import { hopperBlockReference, planHopperOutletResize, planHopperResize } from './hopper.mjs';

// The complete edit recipe is for the verified original JHY20M-01 revision.
export const hopperSourceSha256 = '8a65d4f5eac089f120cc4ab9d5be771e35a1859bdc8c8d1d5adc5524a1754c49';
const hopperOutletLines = [
  ['36D1', 'leftOutlet', 'rightOutlet'], ['36DC', 'leftOutlet', 'rightOutlet'],
  ['36DB 4E12', 'leftOutlet'], ['36DD 4E15', 'rightOutlet'],
];
const hopperAssemblyOutletLines = [
  ['ACD4', 'leftOutlet', 'rightOutlet'], ['ACE2', 'leftOutlet', 'rightOutlet'],
  ['ACE0 ACE1', 'leftOutlet'], ['ACE3 AD1B', 'rightOutlet'],
];

const frontLines = [
  ['36D2 36D3 36DE', 'leftTop', 'rightTop'],
  ['36D4', 'leftJunction', 'rightJunction'],
  ['36D5 A491', 'rightJunction', 'fixed'],
  ['36D6 A490', 'leftJunction', 'fixed'],
  ['36D7 3746 3748 3749 374A 374E 374F 3752 3753 37BE 37C7 39EB 5158 5159 9F41', 'rightTop'],
  ['36D9 4E10', 'leftTop', 'leftJunction'],
  ['36DA', 'leftTop'],
  ['36E3 36E4', 'rightTop', 'leftTop'],
  ['36EA', 'rightTop', 'top'],
  ['37BF 4E14', 'rightTop', 'rightJunction'],
  ['3FA8 3FAA 3FAB 3FAC 3FAD 3FAE 3FAF 3FB0 3FC0 3FC1 3FC2 3FC3 3FC4 3FC5', 'top'],
  ['3FC6', 'top', 'leftTop'],
];

const assemblyLines = [
  ['ACD5 ACD6 ACE4', 'leftTop', 'rightTop'],
  ['ACD7', 'leftJunction', 'rightJunction'],
  ['ACD8 AD22', 'rightJunction', 'fixed'],
  ['ACD9 ACDA', 'leftJunction', 'fixed'],
  ['ACDB ACE5 AD00 AD01 AD02 AD07 AD08 AD09 AD0A AD0B AD1D AD1E AD21', 'rightTop'],
  ['ACDC AD1A', 'rightTop', 'rightJunction'],
  ['ACDD ACDE', 'leftTop', 'leftJunction'],
  ['ACE6 ACE7', 'rightTop', 'leftTop'],
  ['ACE8', 'rightTop', 'top'],
  ['ACE9', 'top', 'leftTop'],
  ['AD0C AD0D AD0E AD0F AD10 AD11 AD12 AD13 AD14 AD15 AD16 AD17 AD18 AD19', 'top'],
];

const planSupports = [
  {
    direction: 'east',
    lines: '3DCF 3DE3 3DE4 3DE5 3DE6 3DE9 3DEA 3DEB 3DEC 3DEF 3DF0 3DF1 3DF2 3DF3 3F72 3F73 3F74 3F75',
    circles: '3DE2 3DE7 3DE8 3DED',
  },
  {
    direction: 'upperLeft',
    lines: 'A564 A565 A566 A567 A568 A569 A56A A56B A56C A56E A56F A570 A571 A574 A575 A576 A577 A579',
    circles: 'A56D A572 A573 A578',
  },
  {
    direction: 'lowerLeft',
    lines: 'A57A A57B A57C A57D A57E A57F A580 A581 A582 A584 A585 A586 A587 A58A A58B A58C A58D A58F',
    circles: 'A583 A588 A589 A58E',
  },
];

function lookup(entities, handle, type) {
  const entity = entities.get(handle);
  if (entity?.type !== type) throw new Error(`JHY20M-01 改径配置缺少 ${type} ${handle}。`);
  return entity;
}

function translated(point, offset) {
  return { x: point.x + offset.x, y: point.y + offset.y, z: point.z + offset.z };
}

function displacement(x, y) {
  return { x, y, z: 0 };
}

export function buildHopperResize(data, upperDiameter, outletDiameter) {
  const changingOutlet = outletDiameter !== undefined;
  const plan = changingOutlet ? planHopperOutletResize(data, outletDiameter) : planHopperResize(data, upperDiameter);
  const { radial, topY, junctionY, outlet = 0 } = plan.delta;
  const shifts = {
    fixed: displacement(0, 0), top: displacement(0, topY),
    east: displacement(radial, 0),
    leftTop: displacement(-radial, topY), rightTop: displacement(radial, topY),
    leftJunction: displacement(-radial, junctionY), rightJunction: displacement(radial, junctionY),
    upperLeft: displacement(-radial / 2, radial * Math.sqrt(3) / 2),
    lowerLeft: displacement(-radial / 2, -radial * Math.sqrt(3) / 2),
    leftOutlet: displacement(-outlet, 0), rightOutlet: displacement(outlet, 0),
  };
  const model = new Map(data.entities.map(e => [e.handle, e]));
  const block = new Map(data.blockDefinitions[hopperBlockReference].entities.map(e => [e.handle, e]));
  const geometry = [];
  const lineGroups = [[model, frontLines], [block, assemblyLines, hopperBlockReference]];
  if (changingOutlet) {
    lineGroups.push([model, hopperOutletLines], [block, hopperAssemblyOutletLines, hopperBlockReference]);
  } else {
    lineGroups.push([model, planSupports.map(group => [group.lines, group.direction])]);
  }
  for (const [entities, rules, blockReference] of lineGroups) {
    for (const [handles, from, to = from] of rules) {
      const endGroup = changingOutlet && to === 'fixed'
        ? from === 'leftJunction' ? 'leftOutlet' : 'rightOutlet'
        : to;
      for (const handle of handles.split(' ')) {
        const { start, end } = lookup(entities, handle, 'LINE');
        if (!shifts[from].x && !shifts[from].y && !shifts[endGroup].x && !shifts[endGroup].y) continue;
        // Outlet crossbars may have either endpoint order in the original drawing.
        const reverse = from === 'leftOutlet' && endGroup === 'rightOutlet' && start.x > end.x;
        geometry.push({ handle, type: 'LINE', blockReference, before: { start, end },
          after: { start: translated(start, shifts[reverse ? endGroup : from]),
            end: translated(end, shifts[reverse ? from : endGroup]) } });
      }
    }
  }
  for (const [entities, handles, shift, blockReference] of [
    [model, '374B 374D 5157', 'rightTop'], [block, 'AD05 AD06 AD1C', 'rightTop', hopperBlockReference],
    ...planSupports.map(group => [model, group.circles, group.direction]),
  ]) {
    if (!shifts[shift].x && !shifts[shift].y) continue;
    for (const handle of handles.split(' ')) {
      const { center, radius } = lookup(entities, handle, 'CIRCLE');
      geometry.push({ handle, type: 'CIRCLE', blockReference, before: { center, radius },
        after: { center: translated(center, shifts[shift]), radius } });
    }
  }
  const radiusGroups = changingOutlet ? [['CIRCLE', '413C 413D', outlet]]
    : [['CIRCLE', 'A4F1 A4F2 A4F3 A4F4', radial], ['ARC', 'A563 A590 A592', radial]];
  for (const [type, handles, shift] of radiusGroups) {
    for (const handle of handles.split(' ')) {
      const { center, radius, startAngle, endAngle } = lookup(model, handle, type);
      const before = { center, radius, ...(type === 'ARC' ? { startAngle, endAngle } : {}) };
      geometry.push({ handle, type, before, after: { ...before, radius: radius + shift } });
    }
  }

  const dimensions = [];
  const dimensionGroups = [
    ['4E1A 5021 A74C', 'leftTop'], ['504D 5067 5081 50C7 50E1 50F7 5127 A063 A4AC', 'rightTop'],
    ['5665 567F 5951 597D', 'east'],
  ];
  if (changingOutlet) dimensionGroups.push(['4FCC', 'top'], ['4F9F A492', 'leftOutlet']);
  for (const [handles, shift] of dimensionGroups) {
    if (!shifts[shift].x && !shifts[shift].y) continue;
    for (const handle of handles.split(' ')) {
      const { measurement } = lookup(model, handle, 'DIMENSION');
      dimensions.push({ handle, expectedMeasurement: measurement, newMeasurement: measurement, translation: shifts[shift] });
    }
  }
  const rotated = (handle, value, first, second, linePoint) => {
    const entity = lookup(model, handle, 'DIMENSION');
    const original = entity.definition;
    if (original?.kind !== 'rotated') throw new Error(`尺寸 ${handle} 不是预期的线性标注。`);
    dimensions.push({ handle, expectedMeasurement: entity.measurement, newMeasurement: value,
      definition: { kind: 'rotated', first: first(original.first), second: second(original.second), linePoint: linePoint(original.linePoint) } });
  };
  const by = shift => point => translated(point, shifts[shift]);
  const originalCylinder = plan.before.topY - plan.before.junctionY;
  const cylinderHeight = plan.after.cylinderHeight;
  const cylinderOffset = point => ({
    x: point.x - radial, y: plan.after.topY + (point.y - plan.before.topY) * cylinderHeight / originalCylinder, z: point.z,
  });
  if (!changingOutlet) rotated('4FCC', upperDiameter, by('leftTop'), by('rightTop'), by('rightTop'));
  rotated('4E18', cylinderHeight, by('leftTop'), by('leftJunction'), by('leftJunction'));
  rotated('4E19', plan.after.lowerHeight, by('leftJunction'), by(changingOutlet ? 'leftOutlet' : 'fixed'),
    p => ({ ...p, x: p.x - radial }));
  rotated('4E16', plan.fixed.cylinderWallThickness, cylinderOffset, cylinderOffset, cylinderOffset);
  if (changingOutlet) {
    rotated('4FB5', outletDiameter, by('leftOutlet'), by('rightOutlet'), by('rightOutlet'));
    return { plan, geometry, dimensions };
  }
  for (const handle of ['568F', '5A4F']) {
    const { measurement } = lookup(model, handle, 'DIMENSION');
    rotated(handle, measurement + radial, by('east'), by('fixed'), by('fixed'));
  }
  const ring = lookup(model, 'A722', 'DIMENSION');
  const { center } = lookup(model, 'A563', 'ARC');
  const factor = plan.after.outerRingDiameter / plan.before.outerRingDiameter;
  const moveChord = point => ({
    x: center.x + (point.x - center.x) * factor, y: center.y + (point.y - center.y) * factor, z: point.z,
  });
  dimensions.push({ handle: ring.handle, expectedMeasurement: ring.measurement, newMeasurement: plan.after.outerRingDiameter,
    definition: { kind: 'diameter', chordPoint: moveChord(ring.definition.chordPoint),
      farChordPoint: moveChord(ring.definition.farChordPoint) } });
  return { plan, geometry, dimensions };
}
