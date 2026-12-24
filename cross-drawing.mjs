import { rm } from 'node:fs/promises';
import path from 'node:path';
import { auditEndpoints } from './drawing-topology.mjs';
import { extent } from './drawing-bounds.mjs';

const defaultCodePattern = '[A-Z]{2,}[A-Z0-9]*(?:[-/][A-Z0-9]+){1,4}';
const numericToken = /^[\sΦφØøR±+\-]*([0-9]+(?:\.[0-9]+)?)/;

export const crossParametersSchema = {
  type: 'array',
  maxItems: 50,
  description: '可选。跨图共享关键尺寸核对清单，检查各图是否存在对应实测值。',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'expectedValue'],
    properties: {
      name: { type: 'string', maxLength: 64 },
      expectedValue: { type: 'number', exclusiveMinimum: 0 },
      tolerance: { type: 'number', minimum: 0, default: 0.05 },
      dwgNames: { type: 'array', items: { type: 'string' }, description: '可选。仅在指定文件名（支持子串匹配）中核对。' },
    },
  },
};

export const sharedTextReplacementsSchema = {
  type: 'array',
  maxItems: 30,
  description: '跨图共享文字/块属性批量替换规则（如统一改图号前缀、项目名、日期）。自动匹配各图中所有原文相等的 TEXT/MTEXT/INSERT 属性。',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['expectedText', 'newText'],
    properties: {
      expectedText: { type: 'string' },
      newText: { type: 'string' },
      dwgNames: { type: 'array', items: { type: 'string' }, description: '可选。仅作用于指定文件名（支持子串匹配）。' },
      includeBlockAttributes: { type: 'boolean', default: true, description: '是否同时替换块参照属性文字，默认 true。' },
    },
  },
};

export const crossTasksSchema = {
  type: 'array',
  maxItems: 30,
  description: '跨图联动按图任务清单。每项指定目标 dwgPath 及该图的修改操作（支持 change_dimensions 的 changes 或 edit 的 geometry/rules/text/blockAttributes/dimensions/dimensionOverrides）。',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['dwgPath'],
    properties: {
      dwgPath: { type: 'string' },
      outputPath: { type: 'string' },
      changes: { type: 'array', description: '同 change_dimensions.changes；与 edit 字段互斥。' },
      geometry: { type: 'array' },
      rules: { type: 'array' },
      dimensions: { type: 'array' },
      dimensionOverrides: { type: 'array' },
      text: { type: 'array' },
      blockAttributes: { type: 'array' },
      newTexts: { type: 'array' },
      textMoves: { type: 'array' },
      hatches: { type: 'array' },
      dissociateHatches: { type: 'boolean' },
      deleteEntities: { type: 'array', items: { type: 'string' } },
      topologyTolerance: { type: 'number', minimum: 0 },
    },
  },
};

function collectTexts(data) {
  const texts = [];
  for (const e of data.entities ?? []) {
    if ((e.type === 'TEXT' || e.type === 'MTEXT') && typeof e.text === 'string') {
      texts.push({ kind: e.type, handle: e.handle, layer: e.layer, text: e.text });
    } else if (e.type === 'INSERT' && Array.isArray(e.attributes)) {
      for (const att of e.attributes) {
        if (typeof att.text === 'string') {
          texts.push({ kind: 'ATTRIBUTE', handle: att.handle, blockReference: e.handle, tag: att.tag, layer: e.layer, text: att.text });
        }
      }
    }
  }
  return texts;
}

function findDimensionMismatches(data) {
  const mismatches = [];
  for (const e of data.entities ?? []) {
    if (e.type !== 'DIMENSION' || typeof e.dimensionText !== 'string' || !e.dimensionText.trim()) continue;
    if (e.dimensionText.includes('<>')) continue;
    const raw = e.dimensionText.replace(/\\[^;]*;/g, '').replace(/[{}]/g, '').trim();
    const match = raw.match(numericToken);
    const displayedNumber = match ? Number(match[1]) : null;
    const measured = Number.isFinite(e.measurement) ? Number(e.measurement.toPrecision(8)) : null;
    if (displayedNumber !== null && measured !== null && Math.abs(displayedNumber - measured) <= 1e-3) continue;
    mismatches.push({
      handle: e.handle,
      layer: e.layer,
      measured,
      dimensionText: e.dimensionText,
      ...(displayedNumber !== null ? { displayedNumber } : {}),
    });
  }
  return mismatches;
}

function extractCodes(texts, regex) {
  const codes = new Map();
  for (const item of texts) {
    const matches = item.text.match(regex);
    if (!matches) continue;
    for (const raw of matches) {
      const code = raw.toUpperCase();
      if (!codes.has(code)) codes.set(code, []);
      const list = codes.get(code);
      if (list.length < 5) list.push({ kind: item.kind, handle: item.handle, ...(item.tag ? { tag: item.tag } : {}) });
    }
  }
  return codes;
}

function matchesDwgNames(fileName, dwgNames) {
  if (!Array.isArray(dwgNames) || !dwgNames.length) return true;
  const lower = fileName.toLowerCase();
  return dwgNames.some(token => lower.includes(String(token).toLowerCase()));
}

export function analyzeCrossDrawings(snapshots, { codePattern, parameters = [] } = {}) {
  if (!Array.isArray(snapshots) || snapshots.length < 2) {
    throw new Error('cross_check 至少需要 2 张图纸（通过 directory 或 dwgPaths/jsonPaths 提供）。');
  }
  let codeRegex;
  try {
    codeRegex = new RegExp(codePattern || defaultCodePattern, 'gi');
  } catch {
    throw new Error('codePattern 不是有效的正则表达式。');
  }

  const drawings = [];
  const codeIndex = new Map(); // code -> [{ file, drawing, occurrences }]
  const allDimensionMismatches = [];
  const insunitsSet = new Set();

  for (const { drawing, jsonPath, data } of snapshots) {
    const file = path.basename(drawing);
    const texts = collectTexts(data);
    const codes = extractCodes(texts, codeRegex);
    const dimMismatches = findDimensionMismatches(data);
    const topo = auditEndpoints(data.entities ?? [], { endpointTolerance: 1e-6, gapTolerance: 0.1 });
    const proxyCount = (data.entities ?? []).filter(e => e.type === 'ACAD_PROXY_ENTITY').length;
    const dims = (data.entities ?? []).filter(e => e.type === 'DIMENSION' && Number.isFinite(e.measurement));
    let fullBox = null;
    for (const e of data.entities ?? []) {
      const b = extent(e);
      if (!b) continue;
      fullBox = fullBox
        ? [Math.min(fullBox[0], b[0]), Math.min(fullBox[1], b[1]), Math.max(fullBox[2], b[2]), Math.max(fullBox[3], b[3])]
        : b;
    }

    insunitsSet.add(data.insunits ?? 0);
    for (const [code, occurrences] of codes) {
      if (!codeIndex.has(code)) codeIndex.set(code, []);
      codeIndex.get(code).push({ file, drawing, count: occurrences.length, sample: occurrences[0] });
    }
    for (const m of dimMismatches) {
      allDimensionMismatches.push({ file, ...m });
    }

    drawings.push({
      file,
      drawing,
      ...(jsonPath ? { jsonPath } : {}),
      entityCount: data.entityCount ?? data.entities?.length ?? 0,
      layerCount: data.layers?.length ?? 0,
      dimensionCount: dims.length,
      proxyCount,
      insunits: data.insunits ?? 0,
      nearGapCount: topo.nearGapCount,
      openEndpointCount: topo.openEndpointCount,
      dimensionMismatchCount: dimMismatches.length,
      detectedCodeCount: codes.size,
      ...(fullBox ? { extentSize: [Number((fullBox[2] - fullBox[0]).toFixed(2)), Number((fullBox[3] - fullBox[1]).toFixed(2))] } : {}),
      _dims: dims,
    });
  }

  const sharedCodes = [];
  const singleDrawingCodes = [];
  for (const [code, refs] of codeIndex) {
    if (refs.length > 1) {
      sharedCodes.push({ code, drawingCount: refs.length, files: refs.map(r => r.file) });
    } else {
      singleDrawingCodes.push({ code, file: refs[0].file });
    }
  }
  sharedCodes.sort((a, b) => b.drawingCount - a.drawingCount || a.code.localeCompare(b.code));

  const parameterChecks = parameters.map(param => {
    const tol = param.tolerance ?? 0.05;
    const expected = param.expectedValue;
    const matchedDrawings = [];
    const missingDrawings = [];
    for (const d of drawings) {
      if (!matchesDwgNames(d.file, param.dwgNames)) continue;
      const hits = d._dims
        .filter(dim => Math.abs(dim.measurement - expected) <= tol)
        .map(dim => ({ handle: dim.handle, measurement: Number(dim.measurement.toPrecision(8)) }));
      if (hits.length) matchedDrawings.push({ file: d.file, hits: hits.slice(0, 6) });
      else missingDrawings.push(d.file);
    }
    return {
      name: param.name,
      expectedValue: expected,
      tolerance: tol,
      consistent: missingDrawings.length === 0 && matchedDrawings.length > 0,
      matchedDrawings,
      missingDrawings,
    };
  });

  const warnings = [];
  if (insunitsSet.size > 1) {
    warnings.push(`各图 $INSUNITS 不一致：${[...insunitsSet].join(', ')}。`);
  }
  if (allDimensionMismatches.length) {
    warnings.push(`共发现 ${allDimensionMismatches.length} 处标注显示文字与实测值不一致（手改文字未改几何）。`);
  }
  const gapDrawings = drawings.filter(d => d.nearGapCount > 0);
  if (gapDrawings.length) {
    warnings.push(`${gapDrawings.length} 张图存在疑似断缝：${gapDrawings.map(d => `${d.file}(${d.nearGapCount})`).join(', ')}。`);
  }
  const failedParams = parameterChecks.filter(p => !p.consistent);
  if (failedParams.length) {
    warnings.push(`${failedParams.length} 项共享关键尺寸未在全部目标图中匹配：${failedParams.map(p => p.name).join(', ')}。`);
  }

  return {
    drawingCount: drawings.length,
    drawings: drawings.map(({ _dims, ...rest }) => rest),
    consistency: {
      insunitsConsistent: insunitsSet.size <= 1,
      insunitsValues: [...insunitsSet],
      totalNearGaps: drawings.reduce((sum, d) => sum + d.nearGapCount, 0),
      totalDimensionMismatches: allDimensionMismatches.length,
    },
    partCodes: {
      sharedCodeCount: sharedCodes.length,
      sharedCodes: sharedCodes.slice(0, 30),
      singleDrawingCodeCount: singleDrawingCodes.length,
    },
    dimensionMismatches: {
      count: allDimensionMismatches.length,
      items: allDimensionMismatches.slice(0, 30),
    },
    ...(parameterChecks.length ? { parameterChecks } : {}),
    warnings,
  };
}

export async function crossCheckDrawings(args, { listDwgs, exportDrawing, loadDrawingExport, drawingPath }) {
  const snapshots = [];
  if (Array.isArray(args.jsonPaths) && args.jsonPaths.length) {
    for (const jp of args.jsonPaths) {
      const { jsonPath, data } = await loadDrawingExport(jp);
      snapshots.push({ drawing: data.drawing, jsonPath, data });
    }
  } else {
    let paths = [];
    if (Array.isArray(args.dwgPaths) && args.dwgPaths.length) {
      paths = [...new Set(args.dwgPaths.map(drawingPath))];
    } else if (args.directory) {
      const listed = await listDwgs({ directory: args.directory, recursive: args.recursive ?? true, limit: args.limit ?? 50 });
      paths = listed.files.map(f => f.path);
    } else {
      throw new Error('cross_check 须提供 directory、dwgPaths 或 jsonPaths。');
    }
    if (paths.length < 2) throw new Error('cross_check 至少需要 2 张图纸。');
    if (paths.length > 30) throw new Error('cross_check 单次最多核对 30 张图纸，请缩小目录或分批传入 dwgPaths。');
    for (const dwg of paths) {
      const { drawing, jsonPath, data } = await exportDrawing(dwg);
      snapshots.push({ drawing, jsonPath, data });
    }
  }
  return analyzeCrossDrawings(snapshots, { codePattern: args.codePattern, parameters: args.parameters });
}

export function buildSharedTextPlanForDrawing(data, fileName, sharedTextReplacements = []) {
  const text = [];
  const blockAttributes = [];
  const usedTextHandles = new Set();
  const usedAttKeys = new Set();

  for (const rule of sharedTextReplacements) {
    if (!matchesDwgNames(fileName, rule.dwgNames)) continue;
    const { expectedText, newText, includeBlockAttributes = true } = rule;
    if (typeof expectedText !== 'string' || typeof newText !== 'string' || !newText.length
        || /[\r\n\0]/.test(newText) || expectedText === newText) {
      throw new Error('sharedTextReplacements 每项须提供不同的非空单行 expectedText 与 newText。');
    }
    for (const e of data.entities ?? []) {
      if ((e.type === 'TEXT' || e.type === 'MTEXT') && e.text === expectedText && !usedTextHandles.has(e.handle)) {
        usedTextHandles.add(e.handle);
        text.push({ handle: e.handle, expectedText, newText });
      } else if (includeBlockAttributes && e.type === 'INSERT' && Array.isArray(e.attributes)) {
        for (const att of e.attributes) {
          const key = e.handle + ':' + (att.handle ?? att.tag);
          if (att.text === expectedText && !usedAttKeys.has(key)) {
            usedAttKeys.add(key);
            blockAttributes.push({
              blockReference: e.handle,
              ...(att.handle ? { handle: att.handle } : {}),
              tag: att.tag,
              expectedText,
              newText,
            });
          }
        }
      }
    }
  }
  return { text, blockAttributes };
}

export async function crossEditDrawings(args, {
  listDwgs, drawingPath, readForEdit, unusedOutputPath, changeDimensions, editBatch,
}) {
  const tasks = Array.isArray(args.tasks) ? args.tasks : [];
  const shared = Array.isArray(args.sharedTextReplacements) ? args.sharedTextReplacements : [];
  if (!tasks.length && !shared.length) {
    throw new Error('cross_edit 须提供 tasks 或 sharedTextReplacements。');
  }
  const preview = args.preview === true;
  const rollbackOnError = args.rollbackOnError !== false;
  const outputSuffix = typeof args.outputSuffix === 'string' && args.outputSuffix.trim()
    ? args.outputSuffix.trim() : '-联动修改';

  const taskMap = new Map();
  for (const task of tasks) {
    const dwg = drawingPath(task.dwgPath);
    const key = dwg.toLowerCase();
    if (taskMap.has(key)) throw new Error('cross_edit.tasks 包含重复图纸：' + dwg);
    taskMap.set(key, { ...task, dwgPath: dwg });
  }

  if (shared.length) {
    let targetDwgs = [];
    if (Array.isArray(args.dwgPaths) && args.dwgPaths.length) {
      targetDwgs = args.dwgPaths.map(drawingPath);
    } else if (args.directory) {
      const listed = await listDwgs({ directory: args.directory, recursive: args.recursive ?? true, limit: 30 });
      targetDwgs = listed.files.map(f => f.path);
    } else {
      targetDwgs = [...taskMap.values()].map(t => t.dwgPath);
    }
    for (const dwg of targetDwgs) {
      const key = dwg.toLowerCase();
      if (!taskMap.has(key)) taskMap.set(key, { dwgPath: dwg });
    }
  }

  const orderedTasks = [...taskMap.values()];
  if (!orderedTasks.length) throw new Error('cross_edit 未找到目标图纸。');
  if (orderedTasks.length > 30) throw new Error('cross_edit 单次最多处理 30 张图纸。');

  const prepared = [];
  const skipped = [];
  for (const task of orderedTasks) {
    const file = path.basename(task.dwgPath);
    let mergedText = [...(task.text ?? [])];
    let mergedAtts = [...(task.blockAttributes ?? [])];
    if (shared.length) {
      const { data } = await readForEdit(task.dwgPath);
      const auto = buildSharedTextPlanForDrawing(data, file, shared);
      const existingTextHandles = new Set(mergedText.map(t => String(t.handle).toUpperCase()));
      for (const item of auto.text) {
        if (!existingTextHandles.has(item.handle.toUpperCase())) mergedText.push(item);
      }
      const existingAttKeys = new Set(mergedAtts.map(a => `${String(a.blockReference).toUpperCase()}:${a.handle ? String(a.handle).toUpperCase() : a.tag}`));
      for (const item of auto.blockAttributes) {
        const key = `${item.blockReference.toUpperCase()}:${item.handle ? item.handle.toUpperCase() : item.tag}`;
        if (!existingAttKeys.has(key)) mergedAtts.push(item);
      }
    }

    const hasChanges = Array.isArray(task.changes) && task.changes.length > 0;
    const hasEditOps = [
      task.geometry, task.rules, task.dimensions, task.dimensionOverrides,
      mergedText, mergedAtts, task.newTexts, task.textMoves, task.hatches, task.deleteEntities,
    ].some(arr => Array.isArray(arr) && arr.length > 0);

    if (hasChanges && hasEditOps) {
      throw new Error(`图纸 ${file} 不能同时混用 changes 与 edit 批量字段，请统一为其中一种模式。`);
    }
    if (!hasChanges && !hasEditOps) {
      skipped.push({ file, drawing: task.dwgPath, reason: '无匹配的联动修改项' });
      continue;
    }

    const outputPath = task.outputPath
      ? drawingPath(task.outputPath)
      : await unusedOutputPath(task.dwgPath, outputSuffix);
    prepared.push({
      file,
      mode: hasChanges ? 'change_dimensions' : 'edit',
      task: {
        ...task,
        outputPath,
        ...(mergedText.length ? { text: mergedText } : {}),
        ...(mergedAtts.length ? { blockAttributes: mergedAtts } : {}),
      },
    });
  }

  if (preview) {
    const plans = [];
    for (const item of prepared) {
      if (item.mode === 'change_dimensions') {
        const p = await changeDimensions({ dwgPath: item.task.dwgPath, changes: item.task.changes, preview: true });
        plans.push({ file: item.file, drawing: item.task.dwgPath, plannedOutput: item.task.outputPath, mode: item.mode, ...p });
      } else {
        plans.push({
          file: item.file,
          drawing: item.task.dwgPath,
          plannedOutput: item.task.outputPath,
          mode: item.mode,
          counts: {
            text: item.task.text?.length ?? 0,
            blockAttributes: item.task.blockAttributes?.length ?? 0,
            geometry: item.task.geometry?.length ?? 0,
            rules: item.task.rules?.length ?? 0,
            dimensions: item.task.dimensions?.length ?? 0,
            dimensionOverrides: item.task.dimensionOverrides?.length ?? 0,
          },
        });
      }
    }
    return {
      status: 'preview',
      totalDrawings: orderedTasks.length,
      plannedCount: plans.length,
      skippedCount: skipped.length,
      plans,
      skipped,
    };
  }

  const succeeded = [];
  const publishedOutputs = [];
  for (const item of prepared) {
    try {
      const record = item.mode === 'change_dimensions'
        ? await changeDimensions({ dwgPath: item.task.dwgPath, outputPath: item.task.outputPath, changes: item.task.changes })
        : await editBatch({ ...item.task, compact: true });
      if (item.mode === 'change_dimensions' && record.status !== 'saved') {
        throw new Error(`尺寸修改需要人工确认目标（status=${record.status}）`);
      }
      publishedOutputs.push(record.output);
      succeeded.push({
        file: item.file,
        drawing: item.task.dwgPath,
        output: record.output,
        mode: item.mode,
        sourceSha256: record.sourceSha256,
        outputSha256: record.outputSha256,
        checks: record.checks,
      });
    } catch (error) {
      let rolledBack = [];
      if (rollbackOnError && publishedOutputs.length) {
        for (const out of publishedOutputs) {
          await rm(out, { force: true }).catch(() => {});
          rolledBack.push(out);
        }
      }
      throw new Error(`跨图联动在 ${item.file} 失败：${error.message}`
        + (rolledBack.length ? `（已自动回滚删除本批已生成的 ${rolledBack.length} 个副本）` : ''));
    }
  }

  return {
    status: 'saved',
    totalDrawings: orderedTasks.length,
    succeededCount: succeeded.length,
    skippedCount: skipped.length,
    rollbackOnError,
    succeeded,
    skipped,
  };
}
