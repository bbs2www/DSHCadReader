import { windowSchema } from './drawing-bounds.mjs';

export function objectSchema(properties, required = Object.keys(properties)) {
  return { type: 'object', properties, required, additionalProperties: false };
}

export const pointSchema = {
  type: 'object',
  properties: { x: { type: 'number' }, y: { type: 'number' }, z: { type: 'number' } },
  required: ['x', 'y', 'z'],
  additionalProperties: false,
};
export const numberSchema = { type: 'number' };
export const positiveSchema = { type: 'number', exclusiveMinimum: 0 };
export const handleSchema = { type: 'string', pattern: '^[0-9A-Fa-f]{1,16}$' };

export const textChangeSchema = {
  type: 'object',
  properties: { handle: handleSchema, expectedText: { type: 'string' }, newText: { type: 'string' } },
  required: ['handle', 'expectedText', 'newText'],
  additionalProperties: false,
};

const vertexSchema = {
  ...pointSchema,
  properties: { ...pointSchema.properties, bulge: numberSchema },
  required: [...pointSchema.required, 'bulge'],
};

export const shapeFields = {
  LINE: { start: pointSchema, end: pointSchema },
  CIRCLE: { center: pointSchema, radius: positiveSchema },
  ARC: { center: pointSchema, radius: positiveSchema, startAngle: numberSchema, endAngle: numberSchema },
  LWPOLYLINE: {
    closed: { type: 'boolean' },
    vertices: { type: 'array', minItems: 2, items: vertexSchema },
  },
};

export const definitionFields = {
  rotated: ['first', 'second', 'linePoint'],
  aligned: ['first', 'second', 'linePoint'],
  diameter: ['chordPoint', 'farChordPoint'],
  radius: ['center', 'chordPoint'],
};

export const modelScaleSchema = objectSchema({
  factor: { ...positiveSchema, description: '整张模型空间几何倍率，例如 A2 缩成 A4 可用 0.5。' },
  basePoint: pointSchema,
  preserveDimensionValues: { type: 'boolean', description: '按缩放倍率反向补偿标注测量比例，默认 false。' },
  skipProxyEntities: { type: 'boolean', description: '可选。为 true 时缩放跳过 ACAD_PROXY_ENTITY（保持原样）。' },
  excludeLayers: { type: 'array', items: { type: 'string' }, description: '可选。缩放时跳过指定图层上的实体。' },
}, ['factor', 'basePoint']);

export const translateSchema = objectSchema({
  dx: numberSchema, dy: numberSchema,
});

export const ltscaleSchema = {
  ...positiveSchema,
  description: '可选。设置全局线型比例 LTSCALE（如大图设 20 或 25 使虚线/中心线清晰可见）。',
};

export const dimStyleSchema = objectSchema({
  name: { type: 'string', maxLength: 255, description: '可选。目标标注样式名，默认当前标注样式（如 Standard）。' },
  textHeight: { ...positiveSchema, description: '标注文字高度 DIMTXT。' },
  arrowSize: { ...positiveSchema, description: '箭头大小 DIMASZ。' },
  extensionOffset: { type: 'number', minimum: 0, description: '尺寸界线起点偏移 DIMEXO。' },
  extensionExtend: { type: 'number', minimum: 0, description: '尺寸界线超出尺寸线长度 DIMEXE。' },
  textGap: { type: 'number', minimum: 0, description: '文字与尺寸线间距 DIMGAP。' },
  decimals: { type: 'integer', minimum: 0, maximum: 8, description: '小数位数 DIMDEC（0–8）。' },
  scale: { ...positiveSchema, description: '标注全局比例 DIMSCALE。' },
  textInsideHorizontal: { type: 'boolean', description: '尺寸线内文字是否水平 DIMTIH。' },
  textOutsideHorizontal: { type: 'boolean', description: '尺寸线外文字是否水平 DIMTOH。' },
  applyToExisting: { type: 'boolean', default: true, description: '是否同步刷新模型空间中采用该样式的既有标注，默认 true。' },
}, []);

export const dimensionOverridesSchema = { type: 'array', items: objectSchema({
  all: { type: 'boolean', const: true },
  handles: { type: 'array', minItems: 1, items: handleSchema },
  layer: { type: 'string' },
  kinds: { type: 'array', minItems: 1, items: { type: 'string', enum: Object.keys(definitionFields) } },
  linearScale: positiveSchema,
  displayText: { type: 'string', maxLength: 128, description: '动态模板须含一个 <>。空字符串恢复默认显示。' },
  fixedText: { type: 'string', maxLength: 128, description: '显式冻结标注显示，优先用 displayText 或 linearScale。' },
}, []) };

const geometryAppearance = {
  layer: { type: 'string', description: '已有图层名，或本批 newLayers 的图层名。省略时用当前图层。' },
  linetype: { type: 'string', description: '已有或 AutoCAD 标准线型，例如 ByLayer、HIDDEN、CENTER。省略时用当前线型。' },
};

export const newLinesSchema = { type: 'array', items: objectSchema({
  ...shapeFields.LINE, ...geometryAppearance,
}, ['start', 'end']) };

export const newGeometrySchema = {
  type: 'array',
  description: '在模型空间新增原生二维实体。坐标为 WCS，圆弧角度为弧度，多段线直线段的 bulge 填 0。',
  items: { oneOf: Object.entries(shapeFields).map(([type, fields]) =>
    objectSchema({ type: { type: 'string', const: type }, ...fields, ...geometryAppearance }, ['type', ...Object.keys(fields)])) },
};

export const newPolarArraysSchema = {
  type: 'array',
  description: '通用圆周孔阵（极坐标均布圆孔）。传圆心、分布圆直径 pcd、孔径 holeDiameter、孔数 count，自动以双精度展开为均布 CIRCLE（可选分布圆与单孔十字中心线），无需手算或脚本算三角函数坐标。',
  items: objectSchema({
    center: pointSchema,
    pcd: { ...positiveSchema, description: '孔分布圆直径（Pitch Circle Diameter）。' },
    holeDiameter: { ...positiveSchema, description: '单个均布圆孔的直径。' },
    count: { type: 'integer', minimum: 1, maximum: 360, description: '均布孔数（1 至 360 的整数）。' },
    startAngle: { ...numberSchema, description: '第 1 个孔的起始角（弧度），默认 0；如避开坐标轴可传 π/count。' },
    layer: { type: 'string', description: '孔圆所在图层（已有或本批 newLayers），省略用当前图层。' },
    linetype: { type: 'string', description: '孔圆线型，省略用当前线型。' },
    includePitchCircle: { type: 'boolean', default: false, description: '可选。设为 true 时同时绘制分布圆（直径 pcd）。' },
    includeCenterlines: { type: 'boolean', default: false, description: '可选。设为 true 时为每个孔绘制十字中心线（超出孔径 20%）。' },
    centerlineLayer: { type: 'string', description: '可选。分布圆与十字中心线所在图层，省略时沿用 layer。' },
    centerlineLinetype: { type: 'string', description: '可选。分布圆与十字中心线线型，默认 CENTER。' },
  }, ['center', 'pcd', 'holeDiameter', 'count']),
};

export const standardLineweightsMm = [
  0, 0.05, 0.09, 0.13, 0.15, 0.18, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.53,
  0.6, 0.7, 0.8, 0.9, 1, 1.06, 1.2, 1.4, 1.58, 2, 2.11,
];

export const newLayersSchema = { type: 'array', items: objectSchema({
  name: { type: 'string', maxLength: 255 },
  linetype: { type: 'string', description: '已有或 AutoCAD 标准线型，例如 HIDDEN、CENTER，默认 Continuous。' },
  colorIndex: { type: 'integer', minimum: 1, maximum: 255, description: 'ACI 颜色索引，默认 7。' },
  lineweightMm: { type: 'number', enum: standardLineweightsMm, description: '可选。ISO/GB/T 标准线宽（mm），如粗实线 0.5 或 0.7，细实线/中心线 0.25。' },
}, ['name']) };

export const deleteLinesSchema = { type: 'array', items: objectSchema({
  handle: handleSchema, start: pointSchema, end: pointSchema,
}) };

export const deleteEntitiesSchema = {
  type: 'array',
  description: '按 Handle 批量删除模型空间顶层实体（含 ACAD_PROXY_ENTITY、TEXT、MTEXT、INSERT、LINE、CIRCLE 等），拦截仍被引用的对象。',
  items: handleSchema,
};

export const explodeEntitiesSchema = {
  type: 'array',
  description: '按 Handle 批量炸开/转换模型空间实体（如 ACAD_PROXY_ENTITY 转基本图元，或炸开 INSERT 块参照），原实体移除并保留分解后的原生图元。',
  items: handleSchema,
};

export const deleteHatchesSchema = {
  type: 'array',
  description: '按 Handle 批量删除模型空间 HATCH（含关联填充）。',
  items: handleSchema,
};

export const detachHatchesSchema = {
  type: 'array',
  description: '按 Handle 批量解除关联 HATCH 的关联性（保留填充图元，便于安全移动或删除其原引用线）。',
  items: handleSchema,
};

export const hatchesSchema = {
  type: 'array',
  description: '显式平移或局部拉伸模型空间 HATCH。传 handle 时针对单个填充（附带 window 则局部拉伸窗口内顶点）；省略 handle 仅传 window 时批量平移窗口内 HATCH（默认 contains，可设 windowMode:"intersects"）。关联填充可传 dissociate:true 或顶层 dissociateHatches:true 先解绑。',
  items: objectSchema({
    handle: { ...handleSchema, description: '可选。指定单个 HATCH Handle；省略时须提供 window 以批量筛选窗口内 HATCH。' },
    dx: numberSchema,
    dy: numberSchema,
    window: windowSchema,
    windowMode: { type: 'string', enum: ['contains', 'intersects'], description: '省略 handle 批量筛选 HATCH 时的窗口模式，默认 contains（完全位于窗口内）。' },
    dissociate: { type: 'boolean', description: '可选。为 true 时解除该 HATCH 的关联性后再执行平移或拉伸。' },
  }, ['dx', 'dy']),
};

export const newTextStylesSchema = { type: 'array', items: objectSchema({
  name: { type: 'string', maxLength: 255, description: '未使用的样式名称，可包含中文。已有 Standard 等样式请直接在 newTexts.style 引用。' },
  font: { type: 'string', description: '本机 .ttf、.ttc 或 .shx 字体文件名，例如 simsun.ttc，不带目录。' },
}) };

export const newTextsSchema = { type: 'array', items: objectSchema({
  text: { type: 'string' }, position: pointSchema, height: positiveSchema,
  rotation: numberSchema, layer: { type: 'string' }, style: { type: 'string' },
}, ['text', 'position', 'height']) };

export const textMovesSchema = { type: 'array', items: objectSchema({
  handle: handleSchema, expectedText: { type: 'string', description: '源 DWG 的原文。同批修改文字时也填写原文。' },
  dx: numberSchema, dy: numberSchema,
}) };

export const blockAttributesSchema = {
  type: 'array',
  description: '修改模型空间块参照 (INSERT) 上的属性文字 (AttributeReference)。',
  items: objectSchema({
    blockReference: { ...handleSchema, description: '模型空间块参照 (INSERT) 本身的 Handle（不是内部属性的 Handle）。' },
    handle: { ...handleSchema, description: '可选。仅当块内存在同名 tag 属性时用于区分具体属性 Handle。' },
    tag: { type: 'string' },
    expectedText: { type: 'string' },
    newText: { type: 'string' },
  }, ['blockReference', 'tag', 'expectedText', 'newText']),
};

export const clonesSchema = {
  type: 'array',
  description: '复制模型空间实体并按平移、旋转或镜像变换。',
  items: objectSchema({
    handles: { type: 'array', minItems: 1, items: handleSchema },
    dx: numberSchema,
    dy: numberSchema,
    rotation: numberSchema,
    basePoint: pointSchema,
    mirrorLine: objectSchema({ start: pointSchema, end: pointSchema }),
  }, ['handles', 'dx', 'dy']),
};

function dimensionDefinitionSchema(acceptRotation = false) {
  const descriptions = {
    rotated: '旋转线性标注：须提供 first、second、linePoint（可选 rotation 弧度；竖直定义点省略 rotation 时自动推断为 π/2）。',
    aligned: '对齐标注：须提供 first、second、linePoint。',
    diameter: '直径标注：传 chordPoint+farChordPoint，或新建时直接传 center+diameter(或 radius)+可选 angle 弧度自动算双精度弦点。',
    radius: '半径标注：传 center+chordPoint，或新建时直接传 center+radius+可选 angle 弧度自动算双精度弦点。',
  };
  const variants = Object.entries(definitionFields).map(([kind, fields]) => {
    const properties = { kind: { type: 'string', const: kind },
      ...Object.fromEntries(fields.map(field => [field, pointSchema])) };
    if (acceptRotation && kind === 'rotated') properties.rotation = numberSchema;
    return { ...objectSchema(properties, ['kind', ...fields]), description: descriptions[kind] };
  });
  if (acceptRotation) {
    variants.push(
      {
        ...objectSchema({
          kind: { type: 'string', const: 'diameter' },
          center: pointSchema,
          diameter: positiveSchema,
          radius: positiveSchema,
          angle: { ...numberSchema, description: '弦线方向角（弧度），默认 π/4。' },
        }, ['kind', 'center']),
        description: '直径标注简写：提供 center + diameter（或 radius）+ 可选 angle，工具自动生成双精度弦点。',
      },
      {
        ...objectSchema({
          kind: { type: 'string', const: 'radius' },
          center: pointSchema,
          radius: positiveSchema,
          angle: { ...numberSchema, description: '半径方向角（弧度），默认 π/4。' },
        }, ['kind', 'center', 'radius']),
        description: '半径标注简写：提供 center + radius + 可选 angle，工具自动生成双精度弦点。',
      },
    );
  }
  return { oneOf: variants };
}

const newDimensionSchema = objectSchema({
  definition: dimensionDefinitionSchema(true),
  expectedMeasurement: positiveSchema,
  rotation: { ...numberSchema, description: 'rotated 的 WCS 旋转弧度，水平默认 0，竖直定义点（first.x == second.x）省略时自动推断为 π/2。' },
  leaderLength: { type: 'number', minimum: 0, description: '直径或半径的引线长度。' },
  layer: { type: 'string', description: '已有图层名，默认使用当前图层。' },
  style: { type: 'string', description: '已有标注样式名，默认使用当前命名样式。' },
  displayText: { type: 'string', maxLength: 128, description: '可选显示文字模板，须包含一个 <> 测量占位符（例如 "8-<>", "16-%%c<>"）；传空字符串使用默认测量值。' },
}, ['definition', 'expectedMeasurement']);

export const addDimensionsTool = {
  name: 'add_dimensions',
  description: '一次批量新建原生模型空间尺寸标注，支持旋转线性、对齐、直径及半径。按图纸 WCS 坐标给出定义点与预期测量值，保存新 DWG 并重开逐项核对。',
  inputSchema: objectSchema({
    dwgPath: { type: 'string' },
    outputPath: { type: 'string' },
    dimensions: { type: 'array', minItems: 1, items: newDimensionSchema },
  }),
  annotations: { destructiveHint: false, openWorldHint: false },
};

export const geometryTool = {
  name: 'edit_geometry',
  description: '按 Handle 批量修改 DWG 的 LINE、CIRCLE、ARC、LWPOLYLINE，联动已有尺寸或用 newDimensions 批量新建标注。几何支持模型空间顶层和显式指定的单引用静态块。输出同目录的新 DWG。',
  inputSchema: objectSchema({
    dwgPath: { type: 'string' },
    outputPath: { type: 'string' },
    geometry: {
      type: 'array', minItems: 1,
      items: {
        oneOf: Object.entries(shapeFields).map(([type, fields]) => objectSchema({
          handle: handleSchema,
          type: { type: 'string', const: type },
          blockReference: { ...handleSchema, description: '可选。模型空间 INSERT 的 Handle。块内坐标使用读图返回的块定义坐标。' },
          cloneBlockOnEdit: { type: 'boolean', description: '可选。若为 true 且目标块被多处引用，自动克隆为独立块定义后再修改，避免影响其他引用。' },
          before: { ...objectSchema(fields), description: '原始几何。省略时按 Handle 从当前源图读取。' },
          after: type === 'LWPOLYLINE'
            ? objectSchema(fields, ['vertices'])
            : objectSchema(fields),
        }, ['handle', 'type', 'after'])),
      },
    },
    dimensions: {
      type: 'array',
      items: objectSchema({
        handle: handleSchema,
        expectedMeasurement: numberSchema,
        newMeasurement: numberSchema,
        definition: {
          ...dimensionDefinitionSchema(true),
          description: '关联标注由 AutoCAD 联动。非关联标注改几何时须提供新定义点。rotated 的 rotation 可写入 definition，用于核对源角度。',
        },
        rotation: { ...numberSchema, description: '核对原有 rotated 标注的角度，使用弧度。不会旋转既有标注。' },
        displayText: { type: 'string', maxLength: 128, description: '保留实测值的显示模板，例如 <> mm。空字符串恢复默认显示。' },
        translation: { ...pointSchema, description: '整体平移已有非关联标注的 WCS 位移。测量值保持，与 definition 二选一。' },
      }, ['handle', 'expectedMeasurement', 'newMeasurement']),
    },
    newDimensions: { type: 'array', items: newDimensionSchema },
    hopperUpperDiameter: {
      ...positiveSchema,
      description: '可选。JHY20M-01 等容改径时必填。重开后还会核对三处投影、板厚、出料口和内腔容积。',
    },
  }, ['dwgPath', 'outputPath', 'geometry']),
  annotations: { destructiveHint: false, openWorldHint: false },
};

export function canonicalHandle(handle) {
  if (typeof handle !== 'string' || !/^[0-9a-f]{1,16}$/i.test(handle)) {
    throw new Error('Handle 必须为十六进制字符串。');
  }
  return handle.toUpperCase().replace(/^0+(?=.)/, '');
}

export function matches(wanted, observed) {
  if (typeof wanted === 'number') {
    return typeof observed === 'number'
      && Math.abs(wanted - observed) <= Math.max(1e-8, Math.abs(wanted) * 1e-12);
  }
  if (Array.isArray(wanted)) {
    return Array.isArray(observed) && wanted.length === observed.length
      && wanted.every((value, index) => matches(value, observed[index]));
  }
  if (wanted && typeof wanted === 'object') {
    return !!observed && Object.entries(wanted).every(([key, value]) => matches(value, observed[key]));
  }
  return wanted === observed;
}

export function matchesMeasurement(wanted, observed) {
  return typeof wanted === 'number' && typeof observed === 'number'
    && Math.abs(wanted - observed) <= Math.max(1e-3, Math.abs(wanted) * 1e-5);
}

export function sameAnchor(a, b) {
  return !!a && !!b && Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) <= 1e-6;
}

export function additionDirection(definition, rotation) {
  if (definition.kind === 'rotated') return [Math.cos(rotation), Math.sin(rotation)];
  const { first, second } = definition;
  const length = Math.hypot(second.x - first.x, second.y - first.y);
  return [(second.x - first.x) / length, (second.y - first.y) / length];
}

export function additionMeasurement(definition, rotation) {
  const { kind, first, second, center, chordPoint, farChordPoint } = definition;
  if (kind === 'diameter') return Math.hypot(chordPoint.x - farChordPoint.x, chordPoint.y - farChordPoint.y);
  if (kind === 'radius') return Math.hypot(chordPoint.x - center.x, chordPoint.y - center.y);
  const [dx, dy] = additionDirection(definition, rotation);
  return Math.abs((second.x - first.x) * dx + (second.y - first.y) * dy);
}
