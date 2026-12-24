import { randomUUID } from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { pipeline } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import {
  autoCAD, comparableSnapshot, drawingPath, dwgVersion, exportDrawing, listDwgs, loadDrawingExport, pathExists, readExport,
  readForEdit, resolveDrawingExport, runDrawing, sha256, unusedOutputPath,
} from './acad-runner.mjs';
import {
  addDimensionsTool, blockAttributesSchema, canonicalHandle, clonesSchema, deleteEntitiesSchema, deleteHatchesSchema, detachHatchesSchema, dimStyleSchema, explodeEntitiesSchema, geometryTool, hatchesSchema,
  deleteLinesSchema, dimensionOverridesSchema, ltscaleSchema, modelScaleSchema, translateSchema, newGeometrySchema, newLayersSchema, newLinesSchema,
  newPolarArraysSchema, newTextsSchema, newTextStylesSchema, textChangeSchema, textMovesSchema,
} from './edit-schemas.mjs';
import { verifyTextChanges } from './edit-verify.mjs';
import { hydrateGeometry, planDimensionAdditions, planGeometryEdit, validateTextChange } from './geometry-edit.mjs';
import { hopperBlockReference, hopperPlanTool, planHopperResize, recognizeHopper, verifyHopperOutletResize } from './hopper.mjs';
import { buildHopperResize, hopperSourceSha256 } from './hopper-resize.mjs';
import { drawingQuerySchema, inspectDrawing, validateInspectQuery } from './drawing-inspect.mjs';
import { analysisQuerySchema, analyzeDrawing, validateAnalysisQuery } from './drawing-analysis.mjs';
import { cleanupDrawingPreview, createDrawingPreview, previewRegionsSchema } from './drawing-preview.mjs';
import { dxfVersionSchema, exportDrawingDxf, exportDrawingPdf, pdfExportSchema } from './drawing-pdf.mjs';
import { buildDimensionChanges, dimensionChangesSchema, planAffectedDimensions } from './dimension-change.mjs';
import { buildRuleEdits, geometryRulesSchema, resolveHatchSelection } from './geometry-rules.mjs';
import { planSheetFormat, sheetFormatSchema, sheetTitleEdits } from './sheet-format.mjs';
import {
  crossCheckDrawings, crossEditDrawings, crossParametersSchema, crossTasksSchema,
  sharedTextReplacementsSchema,
} from './cross-drawing.mjs';
import { planSheetMetalUnfold, unfoldSchema, verifyUnfoldAgainstSource } from './sheet-metal-unfold.mjs';

const serverInfo = { name: 'dshcad2024', version: '1.23.0' };
const hopperCompat = process.env.DSHCAD_HOPPER_COMPAT === '1';
const hopperActions = hopperCompat ? [['resize_hopper', resizeHopper], ['plan_hopper_resize', hopperPlan]] : [];
const instructions = [
  '所有 CAD 读图、建图、改图、预览与导出均须直接通过本 MCP 工具调用完成；禁止编写外部 Node/Python/PowerShell stdio 桥接脚本（如 gen.mjs）直连 harness-mcp.mjs 或读取工具源码。',
  '普通图纸改线性、直径或半径尺寸，直接用 change_dimensions。传 dwgPath 和 changes，如 [{"oldValue":100,"newValue":120}]，或用标注 handle。根据返回的小列表定位重名尺寸。工具负责精确坐标、几何联动、另存和重开，无须先 read 或写脚本。',
  '独立视图要分别定位，可把确认的目标放入同一 changes。涉及装配、面积、容积或其他设计约束时，先明确对应几何和计算规则，再按同一批次修改并核对。',
  '分析整体几何、空间聚类、图层范围、长线或孔径分布时，第一步直接调用 analyze，传 dwgPath 或已有 jsonPath。复用 jsonPath，按 analysis.section 查看 groups、members、layers、lines 或 radii；可用 window 限定区域。空间组是几何候选，结合尺寸和标注判断视图用途。',
  '只需统计用 read，查确切实体用 inspect。inspect 可直接传 dwgPath，已有 jsonPath 时复用它并用 offset 和 nextOffset 分页。整体分析和实体查询直接用 CAD 接口，无须写 Python、PowerShell 或转储完整 JSON。',
  '需看成品、裁局部或查看尺寸验收摘要时，用 preview。传 dwgPath，可用 regions 指定要放大的 WCS 窗口。返回 PNG、报告、尺寸和 jsonPath。可用 read_image 或文件展示打开 PNG，临时文件用 cleanup 和 previewId 清理，勿清理要交付的图。',
  '交付 PDF 用 export_pdf。默认 A4 横向适配可打印区。模型空间以 frameHandle 或 window 指定出图范围；需按纸边留白或固定比例时用 pdf.fit:"frame"、marginMm 或 scale。交付工具返回的 pdfPath。',
  '查某个几何组所在区域可把其 box 传给 inspect 的 query.window，并用 fields 缩小返回。需要排查断缝时用 analyze 的 analysis.section=topology，结果是端点候选，结合图纸确认。',
  '明确修改清单后，用一个 edit 把 geometry、text、dimensions、newDimensions 一起提交。edit 必须给出 outputPath，为同目录下不存在的新 DWG。',
  '跨视图已知联动对象时，用 edit 的 rules 按 Handle 分组平移或按窗口拉伸，工具从源图生成目标坐标。newLines 补线，topologyTolerance 拦截新增未配对端点。复杂设计先给约束再生成规则。',
  '用一次 edit 同批新增图层、直线、圆、圆弧、开口或闭合多段线、原生尺寸及文字。newGeometry 指定实体和线型，newLayers 创建图层。新增直径标注用 newDimensions 的 diameter，保留 AutoCAD 原生测量显示。',
  '模型空间整图等比缩放用 edit.modelScale，同时可用 preserveDimensionValues 自动补偿标注比例。用 dimensionOverrides 按 Handle、类型、图层或 all 批量改标注比例及动态显示模板。它们可与标题栏文字替换同批提交。',
  '模型空间图框换幅用 edit.sheetFormat，例如 {size:"A3"} 或 {widthMm:520,heightMm:310}。工具计算等比倍率、居中重排、核对图框尺寸和实际实体边界。已知视图 Handle 时可用 viewMoves 同批移位；preview:true 可看计划。可省略 outputPath 让工具生成副本名。',
  '模型空间整图平移用 edit.translate:{dx,dy}，不需要列举实体。已有固定标注可用 dimensions.translation 纯平移，原文字和读数保持。',
  '增加图名、图号或调整视图文字，直接用 edit 的 newTexts、newTextStyles、textMoves。rules 也可带 TEXT。用 deleteLines 按 Handle 和原端点删除独立旧线。同批可新增标注，标题栏编辑无需转换 DXF。',
  '同一条 TEXT 可在一个 edit 批次中用 text 改内容，同时用 rules 或 textMoves 平移。text 与 textMoves 的 expectedText 都填写源图原文。',
  '同一任务同时改文字和移图时，一次 edit 必须同时提交 text 和 rules。保存后检查 rulesSummary.ruleCount 和 appliedEntityCount；存在 unmatchedHandles 时检查窗口范围。',
  '已有 DIMENSION 的单位后缀用 dimensions.displayText，例如 "<> mm"。measurement 保持实测值，不能通过 text 修改。geometry.before 可省略，由工具从源图读取。',
  'edit 自动发现并刷新模型空间已有关联尺寸；未建立原生关联的标注需要根据图纸显式提交定义点。新建的标注为非关联。',
  '未定位到受影响的视图或标注时，说明缺失的关系。通用几何验收覆盖已提交的操作，设计约束需要另外核对。',
  '查找本地文件夹下的所有 DWG 文件，直接用 list_dwgs（支持 recursive:true 递归扫描），无须调用 PowerShell。',
  '从零创建空白新图纸或新建并直接绘制 DWG，用 create_dwg（传 outputPath，可选 insunits 默认 4=毫米，还可同批传入 dimStyle、ltscale、newLayers/newLines/newGeometry/newTextStyles/newTexts/newDimensions 一步建图并重开验收），无须寻找空白模板或删旧实体。',
  '多张关联图纸（如总装图+零件图）核对一致性用 cross_check（自动核对图号齐套、手改标注偏差、共享关键尺寸、断缝与单位）；多图联动修改用 cross_edit（支持 sharedTextReplacements 统一改文字/属性、按图 tasks、preview:true 预检与失败自动回滚副本）。',
  '改图框或大规模重排前，先调用 analyze 的 analysis.section="audit" 做图纸体检（代理对象、镜像文字、图外残留、断缝与图层状态）。需读取代理实体内部文字/图形时，可先用 edit.explodeEntities 炸开到副本后再 read/inspect。',
  '翻页读取实体或顶点（offset/vertexOffset）时，第 1 次 read 会返回 jsonPath，后续请用 inspect 传该 jsonPath 翻页，避免重复启动 AutoCAD。',
  '钣金展开放样用 unfold（参数须放在 unfold 对象内，支持 cone_frustum/square_to_round/miter_elbow/tee_branch/tapered_tee/bend_profile/flange_ring；默认 detailedDimensions:true 自动标注真长与弦长，支持 seamAt/seamAngleDeg 控制合缝位置、arcDivisions 圆弧等分刻度、withFrame:true 自动 GB/T 图框标题栏并返回 frameHandle、cncOnly:true 激光下料模式；可用 export_dxf 导出 R2007/R2013/R2018 CNC 切割 DXF）。',
  ...(hopperCompat ? ['旧版等容流程可用 resize_hopper 和 plan_hopper_resize。'] : []),
].join('\n');
const experienceDir = process.env.DSHCAD_EXPERIENCE_DIR || path.join(
  process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'DSHCadReader', 'experience',
);
const blockReferencesSchema = {
  type: 'array',
  items: { type: 'string' },
  description: '可选的模型空间静态块参照 Handle。导出块定义的直接子实体及坐标。',
};
const experienceLimitSchema = { type: 'integer', minimum: 1, maximum: 50, default: 10 };
const editProperties = Object.fromEntries(Object.entries(geometryTool.inputSchema.properties)
  .filter(([key]) => hopperCompat || key !== 'hopperUpperDiameter'));
const cadActions = new Map([
  ['list_dwgs', args => listDwgs({ directory: args.directory, recursive: args.recursive, limit: args.limit })],
  ['create_dwg', createDrawing],
  ['read', args => readDrawing(args.dwgPath, args.blockReferences, args.query, args.includeTextStyles, args.layout)],
  ['analyze', analyzeExport],
  ['inspect', inspectExport],
  ['preview', args => createDrawingPreview(drawingPath(args.dwgPath), args, { runDrawing, readExport, sha256, autoCAD })],
  ['export_pdf', args => exportDrawingPdf(drawingPath(args.dwgPath), args, { runDrawing, pathExists, sha256 })],
  ['export_dxf', args => exportDrawingDxf(drawingPath(args.dwgPath), args, { runDrawing, pathExists, sha256 })],
  ['edit', editBatch],
  ['change_dimensions', changeDimensions],
  ['cross_check', args => crossCheckDrawings(args, { listDwgs, exportDrawing, loadDrawingExport, drawingPath })],
  ['cross_edit', args => crossEditDrawings(args, { listDwgs, drawingPath, readForEdit, unusedOutputPath, changeDimensions, editBatch })],
  ['unfold', unfoldSheetMetal],
  ['experience', args => listExperience(args.experienceLimit ?? args.limit, args.compact !== false)],
  ['cleanup', args => cleanupDrawingPreview(args.previewId)],
  ...hopperActions,
]);
const legacyTools = [{
  name: 'read_dwg',
  description: '用本机 AutoCAD 2024 以只读模式导出指定 DWG 的模型空间顶层实体。返回 JSON 路径、实体数量和分类统计。',
  inputSchema: {
    type: 'object',
    properties: {
      dwgPath: { type: 'string', description: '本地 .dwg 文件的完整路径。' },
      blockReferences: blockReferencesSchema,
    },
    required: ['dwgPath'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
}, {
  name: 'replace_text',
  description: '替换指定 DWG 副本中一个模型空间顶层单行文字 TEXT。必须提供 Handle 和准确原文。输出同目录中的新 DWG，重开验证及记录经验。',
  inputSchema: {
    type: 'object',
    properties: {
      dwgPath: { type: 'string', description: '源 DWG 的完整路径。' },
      outputPath: { type: 'string', description: '同一目录下尚不存在的新 DWG 完整路径。' },
      handle: { type: 'string', description: '目标 TEXT 的十六进制 Handle。' },
      expectedText: { type: 'string', description: '目标实体当前的完整原文。' },
      newText: { type: 'string', description: '新单行文字。' },
    },
    required: ['dwgPath', 'outputPath', 'handle', 'expectedText', 'newText'],
    additionalProperties: false,
  },
  annotations: { destructiveHint: false, openWorldHint: false },
}, { ...geometryTool, inputSchema: { ...geometryTool.inputSchema, properties: editProperties } },
addDimensionsTool, ...(hopperCompat ? [hopperPlanTool] : []), {
  name: 'list_edit_experience',
  description: '读取本机经验库中最近通过自动校验的 DWG 修改记录。',
  inputSchema: {
    type: 'object',
    properties: { limit: experienceLimitSchema },
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
}];

const cadTool = {
  name: 'cad',
  description: 'AutoCAD DWG 工具。list_dwgs 枚举目录图纸，create_dwg 新建空白或带初始内容的新图纸，read/inspect 查实体，analyze 分析整体几何，cross_check 跨图一致性核对，preview 输出 PNG，export_pdf 输出 PDF，cleanup 清理预览。change_dimensions 改尺寸，edit 批量改图，cross_edit 跨图联动修改，experience 查经验。',
  inputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: [...cadActions.keys()] },
      directory: { type: 'string', description: 'list_dwgs / cross_check / cross_edit 使用：要扫描的本地目录完整路径，例如 D:\\drawings。' },
      recursive: { type: 'boolean', default: true, description: 'list_dwgs / cross_check / cross_edit 使用：是否递归扫描子目录，默认 true。' },
      limit: { type: 'integer', minimum: 1, maximum: 500, default: 200, description: 'list_dwgs / cross_check 返回文件数上限（1–500，默认 200）。' },
      dwgPaths: { type: 'array', items: { type: 'string' }, description: 'cross_check / cross_edit 使用：显式指定多张 DWG 路径列表。' },
      jsonPaths: { type: 'array', items: { type: 'string' }, description: 'cross_check 使用：直接复用已导出的多张图纸 JSON 路径，免重开 AutoCAD。' },
      codePattern: { type: 'string', description: 'cross_check 可选：自定义图号提取正则表达式（默认匹配如 DLX114-950-01）。' },
      parameters: crossParametersSchema,
      tasks: crossTasksSchema,
      sharedTextReplacements: sharedTextReplacementsSchema,
      outputSuffix: { type: 'string', description: 'cross_edit 可选：未显式指定 outputPath 时的副本后缀，默认 "-联动修改"。' },
      rollbackOnError: { type: 'boolean', default: true, description: 'cross_edit 可选：某张图失败时是否自动删除本批已生成的副本，默认 true。' },
      insunits: { type: 'integer', minimum: 0, maximum: 24, default: 4, description: 'create_dwg 可选：新图纸绘图单位 $INSUNITS（默认 4=毫米，0=无单位，1=英寸，6=米）。' },
      ...editProperties,
      rules: geometryRulesSchema,
      newLines: newLinesSchema,
      newGeometry: newGeometrySchema,
      newPolarArrays: newPolarArraysSchema,
      newLayers: newLayersSchema,
      dimStyle: dimStyleSchema,
      ltscale: ltscaleSchema,
      modelScale: modelScaleSchema,
      dimensionOverrides: dimensionOverridesSchema,
      sheetFormat: sheetFormatSchema,
      translate: translateSchema,
      pdf: pdfExportSchema,
      dxfVersion: dxfVersionSchema,
      unfold: unfoldSchema,
      deleteLines: deleteLinesSchema,
      deleteEntities: deleteEntitiesSchema,
      explodeEntities: explodeEntitiesSchema,
      deleteHatches: deleteHatchesSchema,
      detachHatches: detachHatchesSchema,
      hatches: hatchesSchema,
      dissociateHatches: { type: 'boolean', description: '可选。为 true 时作为本批 hatches 与 rules 中关联 HATCH 的默认解绑开关（等同于逐项传 dissociate:true）。' },
      newTexts: newTextsSchema,
      newTextStyles: newTextStylesSchema,
      textMoves: textMovesSchema,
      blockAttributes: blockAttributesSchema,
      clone: clonesSchema,
      includeTextStyles: { type: 'boolean', description: 'read 可返回当前文字样式和已保存的字体文件名（最多 20 项）。' },
      layout: { type: 'string', description: 'read 可指定读取的布局名称（默认 Model）。传入布局名可查看图纸空间图框和视口。' },
      annotateHandles: { type: 'boolean', description: 'preview 可设为 true，在临时出图中叠加实体 Handle 标签便于定位，不修改源图。' },
      topologyTolerance: { type: 'number', minimum: 0, description: '可选。按此误差比对改前改后端点，出现新增未配对端点则拒绝发布。' },
      outputPath: { type: 'string', description: 'edit 默认须指定同目录下的新 DWG（若设 inPlace:true 可省略以安全原地替换）。export_pdf / export_dxf 可指定输出路径，省略时自动命名。' },
      inPlace: { type: 'boolean', default: false, description: 'edit 可选：设为 true 时在完整重开核验通过后原子替换源 DWG（可省略 outputPath，消除多批链式临时文件）；校验失败时源图保持原样。' },
      overwrite: { type: 'boolean', default: false, description: 'create_dwg / edit / export_pdf / export_dxf / unfold 可选：设为 true 时允许在核验通过后覆盖已存在的 outputPath；默认 false 拒绝覆盖。' },
      changes: dimensionChangesSchema,
      preview: { type: 'boolean', description: 'change_dimensions 或带 rules、sheetFormat 的 edit 只返回计划，无写图。默认 false。' },
      compact: { type: 'boolean', description: 'edit 仅返回校验摘要，完整记录保存在经验库。' },
      blockReferences: blockReferencesSchema,
      jsonPath: { type: 'string', description: 'inspect、analyze 可传此路径复用快照，或直接传 dwgPath 读图。' },
      baselineDwgPath: { type: 'string', description: 'analyze 的 section="diff" 使用，传入改前基准 DWG 路径。' },
      baselineJsonPath: { type: 'string', description: 'analyze 的 section="diff" 使用，传入改前基准导出 JSON 路径（可免重开 DWG）。' },
      regions: previewRegionsSchema,
      includeFull: { type: 'boolean', description: 'preview 是否输出整图，默认 true。' },
      previewId: { type: 'string', description: 'cleanup 只接受 preview 返回的 ID。' },
      query: drawingQuerySchema,
      analysis: analysisQuerySchema,
      text: { type: 'array', items: textChangeSchema },
      ...(hopperCompat ? {
        upperDiameter: hopperPlanTool.inputSchema.properties.upperDiameter,
        outletDiameter: { type: 'number', exclusiveMinimum: 0, description: '出料口目标外径，与 upperDiameter 二选一。' },
      } : {}),
      experienceLimit: experienceLimitSchema,
    },
    required: ['action'],
    additionalProperties: false,
  },
  annotations: { destructiveHint: false, openWorldHint: false },
};
const tools = process.env.DSHCAD_LEGACY_TOOLS === '1' ? [cadTool, ...legacyTools] : [cadTool];

async function readDrawing(dwgPath, blockReferences, query, includeTextStyles, layout) {
  if (query !== undefined) validateInspectQuery(query);
  const { drawing, jsonPath, data } = await exportDrawing(dwgPath, blockReferences, layout);
  const hopper = hopperCompat ? recognizeHopper(data) : null;
  const types = new Map();
  for (const entity of data.entities) types.set(entity.type, (types.get(entity.type) || 0) + 1);
  return {
    drawing, jsonPath, scope: data.scope, insunits: data.insunits,
    entityCount: data.entityCount, layerCount: data.layers.length,
    entityTypes: Object.fromEntries(types),
    ...(includeTextStyles ? { currentTextStyle: data.currentTextStyle,
      textStyleCount: data.textStyles?.length, textStyles: data.textStyles?.slice(0, 20) } : {}),
    ...(hopper ? { hopper } : {}),
    ...(query === undefined ? {} : { details: inspectDrawing(data, query) }),
    ...(data.blockDefinitions ? { blocks: Object.entries(data.blockDefinitions).map(
      ([handle, { name, referenceCount, editable, entities }]) => ({ handle, name, referenceCount, editable, entityCount: entities.length }),
    ) } : {}),
  };
}

async function inspectExport(args) {
  let query = args.query;
  if (query?.blockReference === undefined && Array.isArray(args.blockReferences) && args.blockReferences.length > 0) {
    if (args.blockReferences.length > 1) {
      throw new Error('同时传入多个 blockReferences 时，请在 query.blockReference 中指定要查看的单个块 Handle。');
    }
    query = { ...(query ?? {}), blockReference: args.blockReferences[0] };
  }
  validateInspectQuery(query);
  const { jsonPath, data } = await resolveDrawingExport(args, query?.blockReference);
  return { jsonPath, ...inspectDrawing(data, query) };
}

async function analyzeExport(args) {
  validateAnalysisQuery(args.analysis);
  const { jsonPath, data } = await resolveDrawingExport(args, args.analysis?.blockReference);
  let baselineData;
  const needsBaseline = args.analysis?.section === 'diff'
    || (args.analysis?.section === 'topology' && (args.baselineDwgPath !== undefined || args.baselineJsonPath !== undefined));
  if (needsBaseline) {
    const baseline = await resolveDrawingExport({
      dwgPath: args.baselineDwgPath,
      jsonPath: args.baselineJsonPath,
      blockReferences: args.blockReferences,
    }, args.analysis?.blockReference);
    baselineData = baseline.data;
  }
  return { jsonPath, ...analyzeDrawing(data, args.analysis, baselineData) };
}

async function unfoldSheetMetal(args) {
  const plan = planSheetMetalUnfold(args.unfold);
  if (args.preview === true) {
    let sourceCheck;
    if (args.dwgPath !== undefined) {
      const { data } = await readForEdit(drawingPath(args.dwgPath));
      sourceCheck = verifyUnfoldAgainstSource(data, args.unfold);
    }
    return {
      status: 'preview',
      operation: 'sheet_metal_unfold',
      partType: plan.partType,
      cncOnly: plan.cncOnly,
      withFrame: plan.withFrame,
      ...(plan.frame ? { frame: plan.frame } : {}),
      unfoldSummary: plan.summary,
      pieces: plan.pieces,
      ...(sourceCheck ? { sourceCheck } : {}),
      entityCounts: {
        contours: plan.editPayload.newGeometry.length,
        lines: plan.editPayload.newLines.length,
        texts: plan.editPayload.newTexts?.length ?? 0,
        dimensions: plan.editPayload.newDimensions?.length ?? 0,
      },
    };
  }
  if (args.dwgPath !== undefined) {
    if (args.outputPath === undefined && args.inPlace !== true) {
      throw new Error('unfold 追加到已有 DWG 时，请提供 outputPath（另存副本）或设 inPlace:true（原地追加）。');
    }
    const source = drawingPath(args.dwgPath);
    const { data } = await readForEdit(source);
    const sourceCheck = verifyUnfoldAgainstSource(data, args.unfold);
    const standalone = args.inPlace !== true && args.outputPath !== undefined
      && (args.unfold?.standalone === true || (args.unfold?.standalone === undefined && plan.withFrame === true));
    if (standalone) {
      const record = await createDrawing({
        outputPath: args.outputPath,
        overwrite: args.overwrite === true,
        insunits: args.insunits ?? 4,
        compact: false,
        ...plan.editPayload,
      });
      const frameHandle = plan.frameGeometryStartIndex !== undefined ? record.newGeometry?.[plan.frameGeometryStartIndex]?.handle : undefined;
      const innerFrameHandle = plan.frameGeometryStartIndex !== undefined ? record.newGeometry?.[plan.frameGeometryStartIndex + 1]?.handle : undefined;
      const outRecord = args.compact === true ? editSummary(record) : record;
      return {
        ...outRecord,
        operation: 'sheet_metal_unfold',
        partType: plan.partType,
        standalone: true,
        cncOnly: plan.cncOnly,
        withFrame: plan.withFrame,
        ...(frameHandle ? { frameHandle } : {}),
        ...(plan.frame ? { frame: { ...plan.frame, ...(frameHandle ? { frameHandle } : {}), ...(innerFrameHandle ? { innerFrameHandle } : {}) } } : {}),
        unfoldSummary: plan.summary,
        pieces: plan.pieces,
        sourceCheck,
      };
    }
    const existingLayers = new Set((data.layers ?? []).map(l => String(l.name).toLowerCase()));
    const missingLayers = (plan.editPayload.newLayers ?? []).filter(l => !existingLayers.has(l.name.toLowerCase()));
    // Ensure unfold Chinese texts do not inherit an ASCII-only Standard(txt.shx) style from legacy DWGs
    const isCjkStyle = s => Boolean(s?.bigFont) || /\.(ttf|ttc|otf)$/i.test(String(s?.font ?? ''));
    const styles = data.textStyles ?? [];
    const stdStyle = styles.find(s => String(s.name).toLowerCase() === 'standard');
    let extraTextStyles = [];
    let unfoldTexts = plan.editPayload.newTexts;
    if (Array.isArray(unfoldTexts) && unfoldTexts.length && stdStyle && !isCjkStyle(stdStyle)) {
      const reusable = styles.find(isCjkStyle);
      const zhStyleName = reusable ? reusable.name : 'UNFOLD_ZH';
      if (!reusable) extraTextStyles = [{ name: zhStyleName, font: 'simsun.ttc' }];
      unfoldTexts = unfoldTexts.map(t => (t.style ? t : { ...t, style: zhStyleName }));
    }
    const record = await editBatch({
      dwgPath: source,
      outputPath: args.outputPath,
      inPlace: args.inPlace === true,
      overwrite: args.overwrite === true,
      compact: false,
      ...plan.editPayload,
      newLayers: missingLayers,
      ...(extraTextStyles.length ? { newTextStyles: extraTextStyles } : {}),
      ...(unfoldTexts ? { newTexts: unfoldTexts } : {}),
    }, true);
    const frameHandle = plan.frameGeometryStartIndex !== undefined ? record.newGeometry?.[plan.frameGeometryStartIndex]?.handle : undefined;
    const innerFrameHandle = plan.frameGeometryStartIndex !== undefined ? record.newGeometry?.[plan.frameGeometryStartIndex + 1]?.handle : undefined;
    const outRecord = args.compact === true ? editSummary(record) : record;
    return {
      ...outRecord,
      operation: 'sheet_metal_unfold',
      partType: plan.partType,
      cncOnly: plan.cncOnly,
      withFrame: plan.withFrame,
      ...(frameHandle ? { frameHandle } : {}),
      ...(plan.frame ? { frame: { ...plan.frame, ...(frameHandle ? { frameHandle } : {}), ...(innerFrameHandle ? { innerFrameHandle } : {}) } } : {}),
      unfoldSummary: plan.summary,
      pieces: plan.pieces,
      sourceCheck,
    };
  }
  if (args.outputPath === undefined) {
    throw new Error('unfold 未传 preview:true 时，请提供 outputPath（新建下料 DWG）或 dwgPath（追加到已有 DWG）。');
  }
  const record = await createDrawing({
    outputPath: args.outputPath,
    overwrite: args.overwrite === true,
    insunits: args.insunits ?? 4,
    compact: false,
    ...plan.editPayload,
  });
  const frameHandle = plan.frameGeometryStartIndex !== undefined ? record.newGeometry?.[plan.frameGeometryStartIndex]?.handle : undefined;
  const innerFrameHandle = plan.frameGeometryStartIndex !== undefined ? record.newGeometry?.[plan.frameGeometryStartIndex + 1]?.handle : undefined;
  const outRecord = args.compact === true ? editSummary(record) : record;
  return {
    ...outRecord,
    operation: 'sheet_metal_unfold',
    partType: plan.partType,
    cncOnly: plan.cncOnly,
    withFrame: plan.withFrame,
    ...(frameHandle ? { frameHandle } : {}),
    ...(plan.frame ? { frame: { ...plan.frame, ...(frameHandle ? { frameHandle } : {}), ...(innerFrameHandle ? { innerFrameHandle } : {}) } } : {}),
    unfoldSummary: plan.summary,
    pieces: plan.pieces,
  };
}

async function createDrawing(args) {
  const rawOutput = args.outputPath ?? args.dwgPath;
  if (rawOutput === undefined) {
    throw new Error('create_dwg 缺少 outputPath，请指定尚不存在的新 DWG 完整路径。');
  }
  const output = drawingPath(rawOutput);
  const overwrite = args.overwrite === true;
  if (!overwrite && await pathExists(output)) throw new Error('输出路径已存在。请选择新文件名（或显式传 overwrite:true 覆盖）。');
  const insunits = args.insunits ?? 4;
  if (!Number.isInteger(insunits) || insunits < 0 || insunits > 24) {
    throw new Error('insunits 须为 0 到 24 的整数（默认 4 表示毫米）。');
  }
  const hasInitialContent = args.dimStyle !== undefined || args.ltscale !== undefined || [
    args.newLayers, args.newLines, args.newGeometry, args.newPolarArrays, args.newTextStyles, args.newTexts, args.newDimensions,
  ].some(list => Array.isArray(list) && list.length > 0);
  const folder = path.dirname(output);
  await mkdir(folder, { recursive: true });
  const id = randomUUID();
  const blankPath = path.join(folder, `dshcad-create-${id}.dwg`);
  const scratch = await mkdtemp(path.join(tmpdir(), 'dshcad-create-'));
  try {
    const stdout = await runDrawing(null, ['DSHCREATEDWG'], {
      readOnly: false,
      env: { DSHCAD_CREATE_OUTPUT: blankPath, DSHCAD_CREATE_INSUNITS: String(insunits) },
    });
    const lines = stdout.split(/\r?\n/);
    if (!lines.includes('DSHCREATEDWG OK')) {
      const prefix = 'DSHCREATEDWG ERROR: ';
      throw new Error(lines.find(line => line.startsWith(prefix))?.slice(prefix.length) || 'AutoCAD 未报告新建 DWG 成功。');
    }
    if (hasInitialContent) {
      const { insunits: _u, ...editArgs } = args;
      const record = await editBatch({ ...editArgs, dwgPath: blankPath, outputPath: output }, true);
      return { ...record, operation: 'create_dwg_with_content', createdFromBlank: true, insunits };
    }
    const verified = await runDrawing(blankPath, ['DSHREAD'], { env: { DSHCAD_EXPORT_DIR: scratch } });
    const { data: after } = await readExport(blankPath, verified);
    if (after.entityCount !== 0) throw new Error('新建空白图纸重开核验失败：模型空间非空。');
    const version = await dwgVersion(blankPath);
    const outputSha256 = await sha256(blankPath);
    if (overwrite) {
      try {
        await rename(blankPath, output);
      } catch (error) {
        if (['EXDEV', 'EPERM', 'EACCES'].includes(error.code)) {
          await copyFile(blankPath, output);
        } else {
          throw error;
        }
      }
    } else {
      try {
        await link(blankPath, output);
      } catch (error) {
        if (['EXDEV', 'EPERM', 'ENOTSUP'].includes(error.code)) {
          await copyFile(blankPath, output, constants.COPYFILE_EXCL);
        } else {
          throw error;
        }
      }
    }
    return {
      operation: 'create_dwg',
      output,
      dwgVersion: version,
      insunits: after.insunits,
      entityCount: after.entityCount,
      layerCount: after.layers.length,
      outputSha256,
      checks: ['reopened_dwg', 'empty_model_space', 'dwg_version'],
    };
  } finally {
    const files = [blankPath, ...['.bak', '.dwl', '.dwl2'].map(ext => blankPath.slice(0, -4) + ext)];
    await Promise.allSettled([
      rm(scratch, { recursive: true, force: true }),
      ...files.map(file => rm(file, { force: true })),
    ]);
  }
}

async function replaceText({ dwgPath, outputPath, handle, expectedText, newText }) {
  const edit = validateTextChange({ handle, expectedText, newText });
  return editDrawing(dwgPath, outputPath, {
    command: 'DSHREPLACETEXT',
    requestVar: 'DSHCAD_TEXT_REQUEST',
    payload: edit,
    verify(expected, observed) {
      const [change] = verifyTextChanges([edit], expected, observed);
      if (!isDeepStrictEqual(expected, observed)) {
        throw new Error('重新打开后的导出内容出现预期之外的变化。');
      }
      return {
        operation: 'replace_model_space_text', ...change,
        checks: ['reopened_dwg', 'exact_target_text', 'other_exported_model_data', 'dwg_version', 'source_sha256'],
      };
    },
  });
}

async function assertWritableTarget(file) {
  if (!(await pathExists(file))) return;
  try {
    const handle = await open(file, 'r+');
    await handle.close();
  } catch (error) {
    if (['EBUSY', 'EPERM', 'EACCES'].includes(error?.code)) {
      throw new Error(`目标 DWG 正被其他程序（如 AutoCAD、看图软件或文件预览）占用，无法原地覆盖：${file}。请关闭占用程序，或改传新的 outputPath 另存副本。`);
    }
    throw error;
  }
}

async function replaceFileWithRetry(candidate, output) {
  const lockCodes = new Set(['EBUSY', 'EPERM', 'EACCES']);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await rename(candidate, output);
      return;
    } catch (error) {
      if (error?.code === 'EXDEV') {
        await copyFile(candidate, output);
        return;
      }
      if (!lockCodes.has(error?.code)) throw error;
      if (attempt < 2) {
        await new Promise(resolve => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      try {
        await copyFile(candidate, output);
        return;
      } catch (copyError) {
        if (lockCodes.has(copyError?.code)) {
          throw new Error(`目标 DWG 正被其他程序（如 AutoCAD、看图软件或文件预览）占用，无法覆盖：${output}。请关闭占用程序，或改传新的 outputPath 另存副本。`);
        }
        throw copyError;
      }
    }
  }
}

async function editDrawing(dwgPath, outputPath, {
  command, requestVar, payload, verify, blockReferences = [], expectedSourceHash, sourceSnapshot, sheetFrameHandle, inPlace = false, overwrite = false,
}) {
  const source = drawingPath(dwgPath);
  const resolvedOutputPath = outputPath ?? (inPlace ? source : undefined);
  if (resolvedOutputPath === undefined) throw new Error('edit 缺少 outputPath，请指定同目录下的新 DWG 完整路径（或显式传 inPlace:true 安全原地更新）。');
  const output = drawingPath(resolvedOutputPath);
  const folder = path.dirname(output);
  if (path.dirname(source).toLowerCase() !== folder.toLowerCase()) {
    throw new Error('新 DWG 须与源 DWG 在同一目录，以保留相对外部参照路径。');
  }
  const replacingExisting = overwrite || (inPlace && output.toLowerCase() === source.toLowerCase());
  if (!replacingExisting && await pathExists(output)) throw new Error('输出路径已存在。请选择新文件名（或显式传 overwrite:true 覆盖）。');
  if (replacingExisting) await assertWritableTarget(output);
  if (!(await stat(source)).isFile()) throw new Error('源 DWG 路径必须指向文件。');

  const id = randomUUID();
  const incoming = path.join(folder, `dshcad-${id}-in.dwg`);
  const candidate = path.join(folder, `dshcad-${id}-out.dwg`);
  const scratch = await mkdtemp(path.join(tmpdir(), 'dshcad-edit-'));
  const deadline = Date.now() + 70000;
  const remaining = () => Math.max(1, deadline - Date.now());
  const env = {
    DSHCAD_EXPORT_DIR: scratch,
    DSHCAD_BLOCK_REFERENCES: blockReferences.join(','),
    [requestVar]: path.join(scratch, 'request.json'),
  };

  try {
    await pipeline(createReadStream(source), createWriteStream(incoming, { flags: 'wx' }));
    const sourceHash = await sha256(incoming);
    if (expectedSourceHash && sourceHash !== expectedSourceHash) {
      throw new Error('源图在准备修改期间有变化，请重新读取。');
    }
    const version = await dwgVersion(incoming);
    await writeFile(env[requestVar], JSON.stringify({
      source: incoming, output: candidate, ...payload,
    }), 'utf8');
    const stdout = await runDrawing(incoming, sourceSnapshot ? [command] : ['DSHREAD', command], {
      readOnly: false, env, timeout: remaining(),
    });
    const lines = stdout.split(/\r?\n/);
    if (!lines.includes(command + ' OK')) {
      const prefix = command + ' ERROR: ';
      throw new Error(lines.find(line => line.startsWith(prefix))?.slice(prefix.length) || 'AutoCAD 未报告修改成功。');
    }
    const handlesFrom = label => {
      const prefix = command + ' ' + label + ': ';
      const receipt = lines.find(line => line.startsWith(prefix));
      return receipt ? receipt.slice(prefix.length).split(',').map(canonicalHandle) : [];
    };
    const receipts = { created: handlesFrom('CREATED'), createdLines: handlesFrom('CREATED_LINES'),
      createdGeometry: handlesFrom('CREATED_GEOMETRY'), createdTexts: handlesFrom('CREATED_TEXTS'),
      createdClones: handlesFrom('CREATED_CLONES'),
      createdExploded: handlesFrom('CREATED_EXPLODED'),
      autoDissociatedHatches: handlesFrom('AUTO_DISSOCIATED_HATCHES'),
      autoDimensions: handlesFrom('AUTO_DIMENSIONS') };
    const before = sourceSnapshot ?? (await readExport(incoming, stdout)).data;
    const verifyEnv = sheetFrameHandle === undefined ? env : {
      ...env,
      DSHCAD_VERIFY_FRAME: sheetFrameHandle,
      ...(payload.modelScale?.skipProxyEntities ? { DSHCAD_VERIFY_SKIP_PROXY: '1' } : {}),
      ...(payload.modelScale?.excludeLayers?.length ? { DSHCAD_VERIFY_EXCLUDE_LAYERS: payload.modelScale.excludeLayers.join(',') } : {}),
    };
    const verified = await runDrawing(candidate, ['DSHREAD'], { env: verifyEnv, timeout: remaining() });
    const { data: after } = await readExport(candidate, verified);
    const details = verify(comparableSnapshot(before), comparableSnapshot(after), receipts);
    if (await dwgVersion(candidate) !== version) throw new Error('DWG 版本出现预期之外的变化。');
    if (await sha256(source) !== sourceHash) throw new Error('源 DWG 在处理中变化，未发布输出。');

    const record = {
      id, verifiedAt: new Date().toISOString(), ...details,
      source, output, ...(inPlace && output.toLowerCase() === source.toLowerCase() ? { inPlace: true } : {}), dwgVersion: version,
      sourceSha256: sourceHash, outputSha256: await sha256(candidate),
      entityCount: after.entityCount, layerCount: after.layers.length,
    };
    if (replacingExisting) {
      await replaceFileWithRetry(candidate, output);
    } else {
      try {
        await link(candidate, output);
      } catch (error) {
        if (['EXDEV', 'EPERM', 'ENOTSUP'].includes(error.code)) {
          await copyFile(candidate, output, constants.COPYFILE_EXCL);
        } else {
          throw error;
        }
      }
    }
    try {
      await mkdir(experienceDir, { recursive: true });
      const entry = path.join(experienceDir, `${record.verifiedAt.replace(/[:.]/g, '-')}-${id}`);
      const temp = `${entry}.tmp`;
      try {
        await writeFile(temp, JSON.stringify(record, null, 2), { encoding: 'utf8', flag: 'wx' });
        await rename(temp, `${entry}.json`);
      } finally {
        await rm(temp, { force: true });
      }
      return { ...record, experienceRecorded: true };
    } catch (error) {
      return { ...record, experienceRecorded: false, experienceError: error.message };
    }
  } finally {
    const files = [incoming, candidate].flatMap(file => [
      file, ...['.bak', '.dwl', '.dwl2'].map(ext => file.slice(0, -4) + ext),
    ]);
    const cleanup = await Promise.allSettled([
      rm(scratch, { recursive: true, force: true }),
      ...files.map(file => rm(file, { force: true })),
    ]);
    for (const item of cleanup) {
      if (item.status === 'rejected') process.stderr.write(item.reason.message + '\n');
    }
  }
}

async function listExperience(limit = 10, compact = true) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new Error('limit 须为 1 到 50 的整数。');
  }
  let files;
  try {
    files = await readdir(experienceDir);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { records: [] };
  }
  const records = await Promise.all(files.filter(file => file.endsWith('.json'))
    .sort().reverse().slice(0, limit)
    .map(async file => {
      const raw = JSON.parse(await readFile(path.join(experienceDir, file), 'utf8'));
      if (!compact) return raw;
      return {
        ...editSummary(raw),
        ...(raw.recordedAt ? { recordedAt: raw.recordedAt } : {}),
        ...(raw.operation ? { operation: raw.operation } : {}),
        ...(raw.source ? { source: raw.source } : {}),
      };
    }));
  return { records, compact };
}

async function hopperPlan(args) {
  const { jsonPath } = await readDrawing(args.dwgPath, [hopperBlockReference]);
  const data = JSON.parse(await readFile(jsonPath, 'utf8'));
  return { ...planHopperResize(data, args.upperDiameter), jsonPath };
}

function editSummary(record) {
  return {
    id: record.id, output: record.output, sourceSha256: record.sourceSha256, outputSha256: record.outputSha256,
    editedGeometryCount: record.geometry?.length ?? 0, verifiedDimensionCount: record.dimensions?.length ?? 0,
    checks: record.checks, dwgVersion: record.dwgVersion, experienceRecorded: record.experienceRecorded,
    ...(record.newLines ? { newLineCount: record.newLines.length } : {}),
    ...(record.newGeometry ? { newGeometryCount: record.newGeometry.length } : {}),
    ...(record.newLayers ? { newLayerCount: record.newLayers.length } : {}),
    ...(record.dimStyle ? { dimStyle: record.dimStyle } : {}),
    ...(record.ltscale !== undefined ? { ltscale: record.ltscale } : {}),
    ...(record.modelScale ? { modelScale: record.modelScale } : {}),
    ...(record.translation ? { translation: record.translation } : {}),
    ...(record.rulesSummary ? { rulesSummary: compactRulesSummary(record.rulesSummary) } : {}),
    ...(record.warnings?.length ? { warnings: record.warnings } : {}),
    ...(record.sheetFormat ? { sheetFormat: record.sheetFormat } : {}),
    ...(record.dimensionOverrides ? { dimensionOverrideCount: record.dimensionOverrides.length } : {}),
    ...(record.deletedLines ? { deletedLineCount: record.deletedLines.length } : {}),
    ...(record.deletedEntities ? { deletedEntityCount: record.deletedEntities.length } : {}),
    ...(record.explodedEntities ? { explodedEntityCount: record.explodedEntities.length, explodedCreatedCount: record.explodedCreatedHandles?.length ?? 0 } : {}),
    ...(record.deletedHatches ? { deletedHatchCount: record.deletedHatches.length } : {}),
    ...(record.detachHatches ? { detachedHatchCount: record.detachHatches.length } : {}),
    ...(record.newTexts ? { newTextCount: record.newTexts.length } : {}),
    ...(record.newTextStyles ? { newTextStyleCount: record.newTextStyles.length } : {}),
    ...(record.textMoves ? { movedTextCount: record.textMoves.length } : {}),
    ...(record.entityMoves ? { movedEntityCount: record.entityMoves.length } : {}),
    ...(record.movedAttributeCount ? { movedAttributeCount: record.movedAttributeCount } : {}),
    ...(record.blockAttributes ? { blockAttributeCount: record.blockAttributes.length } : {}),
    ...(record.clones ? { clonedEntityCount: record.clones.length } : {}),
    ...(record.newDimensions ? { newDimensionCount: record.newDimensions.length } : {}),
    ...(record.hatches ? { editedHatchCount: record.hatches.length } : {}),
    ...(record.associatedHatches ? { verifiedAssociatedHatchCount: record.associatedHatches.length } : {}),
    ...(record.topology ? { topology: record.topology } : {}),
    ...(record.experienceError ? { experienceError: record.experienceError } : {}),
  };
}

const emptyRulesSummary = { ruleCount: 0, requestedEntityCount: 0, matchedEntityCount: 0, appliedEntityCount: 0,
  unmatchedHandles: [], unchangedHandles: [], zeroMatchRules: [] };

function compactRulesSummary(summary) {
  const { unmatchedHandles, unchangedHandles, ...counts } = summary;
  return { ...counts, unmatchedHandleCount: unmatchedHandles.length, unchangedHandleCount: unchangedHandles.length,
    unmatchedHandles: unmatchedHandles.slice(0, 20), unchangedHandles: unchangedHandles.slice(0, 20) };
}

async function changeDimensions(args) {
  const source = drawingPath(args.dwgPath);
  const { data, sourceHash } = await readForEdit(source);
  const { unresolved, geometry, dimensions, targets } = buildDimensionChanges(data, args.changes);
  if (unresolved) return { status: 'needs_target', drawing: source, unresolved };
  const job = planGeometryEdit({ geometry, dimensions }, { autoLinkedDimensions: true });
  if (args.preview === true) {
    return { status: 'preview', targets, geometryCount: geometry.length, dimensionCount: dimensions.length };
  }
  const output = args.outputPath ?? await unusedOutputPath(source, '-尺寸修改');
  const record = await editDrawing(source, output, { ...job, expectedSourceHash: sourceHash, sourceSnapshot: data });
  return { status: 'saved', targets, ...editSummary(record) };
}

async function editBatch(args, autoLinkedDimensions = true) {
  if (!hopperCompat && args.hopperUpperDiameter !== undefined) throw new Error('当前配置只接受通用编辑参数。');
  if (args.sheetFormat !== undefined) return editSheetFormat(args, autoLinkedDimensions);
  const explicitGeometry = args.geometry ?? [];
  if (!Array.isArray(explicitGeometry)) throw new Error('geometry 须为数组。');
  const hasRules = args.rules !== undefined;
  if (hasRules && (args.modelScale !== undefined || args.translate !== undefined || args.dimensionOverrides?.length)) {
    throw new Error('modelScale、translate 和 dimensionOverrides 请与 rules 分批使用。');
  }
  let job;
  let rulesSummary = emptyRulesSummary;
  const explicitHatches = args.hatches ?? [];
  if (!Array.isArray(explicitHatches)) throw new Error('hatches 须为数组。');
  const defaultDissociate = args.dissociateHatches === true;
  const needsHatchResolve = explicitHatches.some(h => h?.window !== undefined || h?.handle === undefined || defaultDissociate);
  if (!hasRules && !needsHatchResolve && !explicitGeometry.some(edit => edit?.before === undefined)) {
    job = planGeometryEdit({ ...args }, { autoLinkedDimensions });
  } else {
    const references = [...new Set(explicitGeometry.map(edit => edit?.blockReference).filter(Boolean).map(canonicalHandle))];
    if (args.hopperUpperDiameter !== undefined && !references.includes(hopperBlockReference)) references.push(hopperBlockReference);
    const { data, sourceHash } = await readForEdit(drawingPath(args.dwgPath), references);
    const planned = hasRules ? buildRuleEdits(data, args.rules, { dissociateHatches: defaultDissociate }) : { geometry: [], hatches: [], textMoves: [], entityMoves: [] };
    const { geometry, hatches, textMoves, entityMoves = [] } = planned;
    if (hasRules) rulesSummary = planned.rulesSummary;
    const resolvedExplicitHatches = explicitHatches.flatMap(item => resolveHatchSelection(data.entities, item, defaultDissociate));
    const explicitMap = new Map((args.dimensions ?? []).map(edit => [canonicalHandle(edit.handle), edit]));
    const autoAll = autoLinkedDimensions ? planAffectedDimensions(data.entities, geometry, {
      explicit: new Set([...explicitMap.entries()]
        .filter(([, edit]) => edit.definition !== undefined || edit.translation !== undefined)
        .map(([handle]) => handle)),
      overrideDisplayText: new Set([...explicitMap.entries()]
        .filter(([, edit]) => edit.displayText !== undefined)
        .map(([handle]) => handle)),
    }) : [];
    const autoByHandle = new Map(autoAll.map(edit => [edit.handle, edit]));
    const mergedExplicit = (args.dimensions ?? []).map(edit => {
      const handle = canonicalHandle(edit.handle);
      const auto = autoByHandle.get(handle);
      if (auto && edit.definition === undefined && edit.translation === undefined) {
        return { ...auto, ...edit, definition: auto.definition, translation: auto.translation };
      }
      return edit;
    });
    const dimensions = autoAll.filter(edit => !explicitMap.has(edit.handle));
    job = planGeometryEdit({ ...args, geometry: [...hydrateGeometry(data, explicitGeometry), ...geometry],
      hatches: [...resolvedExplicitHatches, ...hatches],
      textMoves: [...(args.textMoves ?? []), ...textMoves],
      entityMoves: [...(args.entityMoves ?? []), ...entityMoves],
      dimensions: [...mergedExplicit, ...dimensions] }, { autoLinkedDimensions });
    if (args.preview === true && hasRules) {
      return {
        status: 'preview', rulesSummary: compactRulesSummary(rulesSummary),
        ...(rulesSummary.warnings?.length ? { warnings: rulesSummary.warnings } : {}),
        geometryCount: job.payload.geometry.length, hatchCount: job.payload.hatches.length,
        newLineCount: job.payload.newLines.length, dimensionCount: job.payload.dimensions.length,
        newGeometryCount: job.payload.newGeometry.length, newLayerCount: job.payload.newLayers.length,
        deletedLineCount: job.payload.deleteLines.length, deletedEntityCount: job.payload.deleteEntities.length,
        deletedHatchCount: job.payload.deleteHatches.length,
        detachedHatchCount: job.payload.detachHatches.length,
        newTextCount: job.payload.newTexts.length,
        newTextStyleCount: job.payload.newTextStyles.length, movedTextCount: job.payload.textMoves.length,
        movedEntityCount: job.payload.entityMoves.length,
        sampleDimensions: job.payload.dimensions.slice(0, 8).map(({ handle, expectedMeasurement, newMeasurement }) =>
          ({ handle, before: expectedMeasurement, after: newMeasurement })),
      };
    }
    job.sourceSnapshot = data;
    job.expectedSourceHash = sourceHash;
  }
  if (args.preview === true) throw new Error('edit 的 preview 须与 rules 或 sheetFormat 一起使用。');
  const verify = job.verify;
  job.verify = (before, after, receipt) => {
    const verified = verify(before, after, receipt);
    return { ...verified, rulesSummary,
      ...(rulesSummary.warnings?.length ? { warnings: rulesSummary.warnings } : {}),
      ...(hasRules ? { rules: args.rules, checks: [...verified.checks, 'rule_displacements_verified'] } : {}) };
  };
  const record = await editDrawing(args.dwgPath, args.outputPath, { ...job, inPlace: args.inPlace === true, overwrite: args.overwrite === true });
  return args.compact ? editSummary(record) : record;
}

async function editSheetFormat(args, autoLinkedDimensions) {
  if (args.modelScale !== undefined || args.translate !== undefined || args.rules !== undefined) {
    throw new Error('sheetFormat 会计算缩放，不能同时传 modelScale、translate 或 rules。视图移位用 sheetFormat.viewMoves。');
  }
  const source = drawingPath(args.dwgPath);
  const { data, sourceHash } = await readForEdit(source);
  const { modelScale, sheetPlan, summary } = planSheetFormat(data, args.sheetFormat);
  const { text, titleNotes } = sheetTitleEdits(data, args.sheetFormat, summary, args.text);
  const sheet = { ...summary, titleEditCount: text.length, ...(titleNotes.length ? { titleNotes } : {}) };
  const job = planGeometryEdit({ ...args, modelScale, text, hatches: [] }, { autoLinkedDimensions, sheetPlan });
  if (args.preview === true) return { status: 'preview', drawing: source, sheetFormat: sheet };
  const suffix = sheet.size === 'custom' ? `${sheet.widthMm}x${sheet.heightMm}` : sheet.size;
  const output = args.outputPath ?? await unusedOutputPath(source, '-' + suffix);
  const record = await editDrawing(source, output, {
    ...job, expectedSourceHash: sourceHash, sourceSnapshot: data, sheetFrameHandle: sheet.frameHandle,
    verify(before, after, receipts) {
      const verified = job.verify(before, after, receipts);
      return { ...verified, operation: 'convert_model_space_sheet', sheetFormat: sheet,
        checks: [...verified.checks, 'target_sheet_frame_and_entity_bounds'] };
    },
  });
  return args.compact ? editSummary(record) : record;
}

async function isVerifiedHopper(sourceHash) {
  if (sourceHash === hopperSourceSha256) return true;
  let entries;
  try {
    entries = await readdir(experienceDir);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  const descendants = new Map();
  for (const file of entries.filter(file => file.endsWith('.json'))) {
    const record = JSON.parse(await readFile(path.join(experienceDir, file), 'utf8'));
    if (record.checks?.includes('hopper_sections_and_equal_volume')
        && typeof record.outputSha256 === 'string' && typeof record.sourceSha256 === 'string') {
      descendants.set(record.outputSha256, record.sourceSha256);
    }
  }
  const visited = new Set();
  for (let hash = sourceHash; hash && !visited.has(hash); hash = descendants.get(hash)) {
    if (hash === hopperSourceSha256) return true;
    visited.add(hash);
  }
  return false;
}

async function resizeHopper(args) {
  const source = drawingPath(args.dwgPath);
  const { upperDiameter, outletDiameter } = args;
  const isOutlet = outletDiameter !== undefined;
  const target = isOutlet ? outletDiameter : upperDiameter;
  if ((isOutlet && upperDiameter !== undefined) || !Number.isFinite(target) || target <= 0) {
    throw new Error('请在 upperDiameter 或 outletDiameter 中指定一个有效目标外径。');
  }
  const initialHash = await sha256(source);
  if (!await isVerifiedHopper(initialHash)) {
    throw new Error('等容改径适用于 JHY20M-01 原版（含同内容的 J.dwg）或经验库中可追溯的等容副本。');
  }
  const { data, sourceHash } = await readForEdit(source, [hopperBlockReference]);
  if (initialHash !== sourceHash) throw new Error('准备读取时源图发生变化。');
  const output = args.outputPath ?? await unusedOutputPath(source, (isOutlet ? '-下口φ' : '-上口φ') + target + '-等容');
  const { plan, geometry, dimensions } = buildHopperResize(data, upperDiameter, outletDiameter);
  const job = planGeometryEdit({ geometry, dimensions, hopperUpperDiameter: upperDiameter }, { autoLinkedDimensions: true });
  if (isOutlet) {
    const verify = job.verify;
    job.verify = (before, after, receipt) => {
      const volume = verifyHopperOutletResize(before, after, outletDiameter);
      const result = verify(before, after, receipt);
      result.checks.push('hopper_sections_and_equal_volume');
      return { ...result, volume };
    };
  }
  const record = await editDrawing(source, output, { ...job, expectedSourceHash: sourceHash, sourceSnapshot: data });
  return {
    ...editSummary(record), source: record.source,
    before: {
      upperDiameter: plan.before.upperOuterDiameter,
      outletDiameter: plan.before.outletOuterDiameter ?? plan.fixed.outletOuterDiameter,
      cylinderHeight: plan.before.topY - plan.before.junctionY,
      lowerHeight: plan.before.junctionY - plan.fixed.outletBottomY,
    },
    after: {
      upperDiameter: plan.after.upperOuterDiameter, cylinderHeight: plan.after.cylinderHeight,
      outletDiameter: plan.after.outletOuterDiameter ?? plan.fixed.outletOuterDiameter,
      lowerHeight: plan.after.lowerHeight, overallHeight: plan.after.overallHeight,
      outerRingDiameter: plan.after.outerRingDiameter,
    },
    volume: record.volume,
    keyDimensions: record.dimensions.filter(d => ['4FCC', '4FB5', '4E18', '4E19', '50F7', '5127', 'A722'].includes(d.handle))
      .map(({ handle, before, after }) => ({ handle, before, after })),
  };
}

const pdfKeys = new Set(['paper', 'orientation', 'fit', 'marginMm', 'scale', 'frameHandle', 'window', 'layout']);
const unfoldKeys = new Set(Object.keys(unfoldSchema.properties));
const handlers = new Map([
  ['cad', args => {
    const unknown = Object.keys(args ?? {}).filter(key => !Object.hasOwn(cadTool.inputSchema.properties, key));
    if (unknown.length) {
      if (args.action === 'export_pdf' && unknown.some(key => pdfKeys.has(key))) {
        throw new Error('export_pdf 的 ' + unknown.join(', ') + ' 须放入 pdf 对象中，例如 pdf: { paper: "A3", fit: "frame", marginMm: 5 }。');
      }
      if (args.action === 'unfold' && unknown.some(key => unfoldKeys.has(key))) {
        throw new Error('unfold 的 ' + unknown.join(', ') + ' 须放入 unfold 对象中，例如 unfold: { partType: "square_to_round", rectLength: 700, rectWidth: 350, roundDiameter: 350, height: 400, withFrame: true }。');
      }
      throw new Error('未知参数：' + unknown.join(', ') + '。');
    }
    const action = cadActions.get(args.action);
    if (!action) throw new Error('action 须为 ' + [...cadActions.keys()].join('、') + '。');
    return action(args);
  }],
  ['read_dwg', args => readDrawing(args.dwgPath, args.blockReferences)],
  ['replace_text', replaceText],
  ['edit_geometry', args => editBatch(args, false)],
  ['add_dimensions', args => editDrawing(args.dwgPath, args.outputPath, planDimensionAdditions(args.dimensions))],
  ...(hopperCompat ? [['plan_hopper_resize', hopperPlan]] : []),
  ['list_edit_experience', args => listExperience(args.limit)],
]);

const versions = new Set(['2025-03-26', '2025-06-18', '2025-11-25']);
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
function reply(id, payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');
}

for await (const line of input) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply(null, { error: { code: -32700, message: 'Invalid JSON' } });
    continue;
  }
  if (!request || !Object.hasOwn(request, 'id')) continue;
  const { id, method, params } = request;
  if (method === 'initialize') {
    const requested = params?.protocolVersion;
    reply(id, { result: {
      protocolVersion: versions.has(requested) ? requested : '2025-11-25',
      capabilities: { tools: {} },
      serverInfo,
      instructions,
    } });
  } else if (method === 'ping') {
    reply(id, { result: {} });
  } else if (method === 'tools/list') {
    reply(id, { result: { tools } });
  } else if (method === 'tools/call' && handlers.has(params?.name)) {
    try {
      const data = await handlers.get(params.name)(params.arguments ?? {});
      reply(id, { result: { content: [{ type: 'text', text: JSON.stringify(data) }] } });
    } catch (error) {
      const message = error.killed ? 'AutoCAD 操作超过 70 秒。' : error.message.split(/\r?\n/)[0];
      reply(id, { result: { isError: true, content: [{ type: 'text', text: message }] } });
    }
  } else {
    reply(id, { error: { code: -32601, message: 'Method or tool not found' } });
  }
}
