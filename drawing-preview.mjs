import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { validateWindow, windowSchema } from './drawing-bounds.mjs';
import { analyzeDrawing } from './drawing-analysis.mjs';

export const previewRegionsSchema = {
  type: 'array', maxItems: 4, description: '局部图列表。每个区域按 DWG 世界坐标出图并自动放大。',
  items: {
    type: 'object', additionalProperties: false, required: ['name', 'window'],
    properties: { name: { type: 'string', maxLength: 48 }, window: windowSchema },
  },
};

const directory = process.env.DSHCAD_PREVIEW_DIR || path.join(
  process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'DSHCadReader', 'previews',
);
const jobPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const previewArtifact = /^(view-[1-5]\.png|report\.json|drawing\.json)$/;

function viewRequests({ regions = [], includeFull = true }) {
  if (!Array.isArray(regions) || regions.length > 4 || typeof includeFull !== 'boolean') {
    throw new Error('最多提供四个 regions，includeFull 须为布尔值。');
  }
  const views = includeFull ? [{ name: '整图', window: null }] : [];
  for (const region of regions) {
    const { name, window } = region ?? {};
    if (typeof name !== 'string' || !name.trim() || name.length > 48) throw new Error('区域名称须为 1 到 48 个字符。');
    validateWindow(window);
    if (!(window[2] > window[0] && window[3] > window[1])) throw new Error('出图窗口须有正宽度和正高度。');
    views.push({ name, window });
  }
  if (!views.length) throw new Error('请至少请求整图或一个区域。');
  return views;
}

async function pngSize(file) {
  const input = await open(file, 'r');
  try {
    const header = Buffer.alloc(24);
    const { bytesRead } = await input.read(header);
    if (bytesRead !== header.length || header.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a'
        || header.toString('ascii', 12, 16) !== 'IHDR') throw new Error('AutoCAD 未生成可读取的 PNG。');
    const width = header.readUInt32BE(16), height = header.readUInt32BE(20);
    if (width < 1 || height < 1) throw new Error('PNG 像素尺寸无效。');
    return { width, height };
  } finally {
    await input.close();
  }
}

async function availableFontFiles(drawing, autoCADDir) {
  const dirs = [
    path.dirname(drawing),
    autoCADDir ? path.join(autoCADDir, 'Fonts') : null,
    path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts'),
  ].filter(Boolean);
  const found = new Map();
  for (const dir of dirs) {
    const entries = await readdir(dir).catch(() => []);
    for (const name of entries) {
      const lower = name.toLowerCase();
      const fullPath = path.join(dir, name);
      if (!found.has(lower)) found.set(lower, fullPath);
      if (lower.endsWith('.shx')) {
        const stem = lower.slice(0, -4);
        if (!found.has(stem)) found.set(stem, fullPath);
      }
    }
  }
  return found;
}

function parseCmapFormat4(buf, offset) {
  const segCount = buf.readUInt16BE(offset + 6) >>> 1;
  const endCodesOff = offset + 14;
  const startCodesOff = endCodesOff + segCount * 2 + 2;
  const idDeltaOff = startCodesOff + segCount * 2;
  const idRangeOff = idDeltaOff + segCount * 2;
  return cp => {
    if (cp > 0xFFFF) return false;
    let lo = 0, hi = segCount - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const endCode = buf.readUInt16BE(endCodesOff + mid * 2);
      if (cp > endCode) { lo = mid + 1; continue; }
      const startCode = buf.readUInt16BE(startCodesOff + mid * 2);
      if (cp < startCode) { hi = mid - 1; continue; }
      const idRange = buf.readUInt16BE(idRangeOff + mid * 2);
      if (idRange === 0) {
        const idDelta = buf.readInt16BE(idDeltaOff + mid * 2);
        return ((cp + idDelta) & 0xFFFF) !== 0;
      }
      const glyphPos = idRangeOff + mid * 2 + idRange + (cp - startCode) * 2;
      if (glyphPos + 2 > buf.length) return false;
      const glyphId = buf.readUInt16BE(glyphPos);
      if (glyphId === 0) return false;
      const idDelta = buf.readInt16BE(idDeltaOff + mid * 2);
      return ((glyphId + idDelta) & 0xFFFF) !== 0;
    }
    return false;
  };
}

function parseCmapFormat12(buf, offset) {
  const nGroups = buf.readUInt32BE(offset + 12);
  const groupsOff = offset + 16;
  return cp => {
    let lo = 0, hi = nGroups - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const base = groupsOff + mid * 12;
      const start = buf.readUInt32BE(base);
      const end = buf.readUInt32BE(base + 4);
      if (cp < start) { hi = mid - 1; continue; }
      if (cp > end) { lo = mid + 1; continue; }
      return (buf.readUInt32BE(base + 8) + (cp - start)) !== 0;
    }
    return false;
  };
}

export async function loadFontGlyphChecker(fontPath) {
  const ext = path.extname(fontPath).toLowerCase();
  if (!['.ttf', '.ttc', '.otf'].includes(ext)) return null;
  const fh = await open(fontPath, 'r').catch(() => null);
  if (!fh) return null;
  try {
    const head = Buffer.alloc(16);
    if ((await fh.read(head, 0, 16, 0)).bytesRead < 16) return null;
    let sfntOffset = 0;
    if (head.toString('ascii', 0, 4) === 'ttcf') {
      const numFonts = head.readUInt32BE(8);
      if (numFonts < 1) return null;
      sfntOffset = head.readUInt32BE(12);
    }
    const sfntHead = Buffer.alloc(12);
    if ((await fh.read(sfntHead, 0, 12, sfntOffset)).bytesRead < 12) return null;
    const numTables = sfntHead.readUInt16BE(4);
    const dirBuf = Buffer.alloc(numTables * 16);
    if ((await fh.read(dirBuf, 0, dirBuf.length, sfntOffset + 12)).bytesRead < dirBuf.length) return null;
    let cmapOffset = -1, cmapLength = 0;
    for (let i = 0; i < numTables; i++) {
      const pos = i * 16;
      if (dirBuf.toString('ascii', pos, pos + 4) === 'cmap') {
        cmapOffset = dirBuf.readUInt32BE(pos + 8);
        cmapLength = dirBuf.readUInt32BE(pos + 12);
        break;
      }
    }
    if (cmapOffset < 0 || cmapLength < 4 || cmapLength > 8 * 1024 * 1024) return null;
    const cmapBuf = Buffer.alloc(cmapLength);
    if ((await fh.read(cmapBuf, 0, cmapLength, cmapOffset)).bytesRead < cmapLength) return null;
    const numSubtables = cmapBuf.readUInt16BE(2);
    let bestFormat12 = -1, bestFormat4 = -1;
    for (let i = 0; i < numSubtables; i++) {
      const rec = 4 + i * 8;
      if (rec + 8 > cmapBuf.length) break;
      const platform = cmapBuf.readUInt16BE(rec);
      const encoding = cmapBuf.readUInt16BE(rec + 2);
      const subOff = cmapBuf.readUInt32BE(rec + 4);
      if (subOff + 2 > cmapBuf.length) continue;
      const format = cmapBuf.readUInt16BE(subOff);
      if (format === 12 && ((platform === 3 && encoding === 10) || (platform === 0 && encoding === 4))) {
        bestFormat12 = subOff;
      } else if (format === 4 && ((platform === 3 && encoding === 1) || (platform === 0 && encoding === 3))) {
        if (bestFormat4 < 0) bestFormat4 = subOff;
      }
    }
    if (bestFormat12 >= 0) return parseCmapFormat12(cmapBuf, bestFormat12);
    if (bestFormat4 >= 0) return parseCmapFormat4(cmapBuf, bestFormat4);
    return null;
  } catch {
    return null;
  } finally {
    await fh.close();
  }
}

function extractVisibleCodePoints(rawText) {
  if (!rawText || typeof rawText !== 'string') return [];
  const cleaned = rawText
    .replace(/\\[fFHWCQAT][^;]*;/g, '')
    .replace(/\\[PL~OolKk]/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/%%c/gi, 'Ø')
    .replace(/%%d/gi, '°')
    .replace(/%%p/gi, '±')
    .replace(/%%[uo]/gi, '');
  const points = new Set();
  for (const ch of cleaned) {
    const cp = ch.codePointAt(0);
    if (cp > 0x20 && cp !== 0x7F) points.add(cp);
  }
  return [...points];
}

const shxBuiltInSymbols = new Set([0x00B0, 0x00B1, 0x00D8, 0x03A6, 0x03C6, 0x2300]);

export async function detectMissingFonts(data, drawing, autoCADDir) {
  if (!Array.isArray(data.textStyles)) return [];
  const textItems = [];
  for (const entity of data.entities ?? []) {
    if ((entity.type === 'TEXT' || entity.type === 'MTEXT') && entity.text) {
      textItems.push({ handle: entity.handle, styleName: entity.textStyle ?? 'Standard', text: entity.text });
    } else if (entity.type === 'INSERT' && Array.isArray(entity.attributes)) {
      for (const att of entity.attributes) {
        if (att.text) textItems.push({ handle: att.handle ?? entity.handle, styleName: att.textStyle ?? 'Standard', text: att.text });
      }
    } else if (entity.type === 'DIMENSION' && entity.dimensionText) {
      textItems.push({ handle: entity.handle, styleName: entity.textStyle ?? 'Standard', text: entity.dimensionText });
    }
  }
  if (!textItems.length) return [];
  const styleByName = new Map(data.textStyles.map(s => [String(s.name).toLowerCase(), s]));
  const available = await availableFontFiles(drawing, autoCADDir);
  const resolveFontPath = raw => {
    const base = path.basename(String(raw ?? '').trim()).toLowerCase();
    if (!base) return null;
    if (available.has(base)) return available.get(base);
    if (!path.extname(base) && available.has(base + '.shx')) return available.get(base + '.shx');
    return null;
  };
  const missing = new Map();
  const addIssue = (key, meta, styleName, handle, chars = []) => {
    if (!missing.has(key)) {
      missing.set(key, { ...meta, styles: new Set(), affectedCount: 0, sampleHandles: [], missingChars: new Set() });
    }
    const entry = missing.get(key);
    entry.styles.add(styleName);
    entry.affectedCount++;
    if (entry.sampleHandles.length < 20 && !entry.sampleHandles.includes(handle)) entry.sampleHandles.push(handle);
    for (const ch of chars) if (entry.missingChars.size < 16) entry.missingChars.add(ch);
  };
  const glyphCheckers = new Map();
  const getChecker = async fullPath => {
    if (!glyphCheckers.has(fullPath)) glyphCheckers.set(fullPath, await loadFontGlyphChecker(fullPath));
    return glyphCheckers.get(fullPath);
  };
  for (const item of textItems) {
    const style = styleByName.get(String(item.styleName).toLowerCase());
    if (!style) continue;
    let fileMissing = false;
    for (const [kind, fontName] of [['font', style.font], ['bigFont', style.bigFont]]) {
      if (!fontName) continue;
      if (!resolveFontPath(fontName)) {
        fileMissing = true;
        addIssue(`${kind}:missing:${fontName.toLowerCase()}`, { font: fontName, kind, reason: 'file_not_found' }, style.name, item.handle);
      }
    }
    if (fileMissing || !style.font) continue;
    const codePoints = extractVisibleCodePoints(item.text);
    if (!codePoints.length) continue;
    const fontPath = resolveFontPath(style.font);
    const ext = path.extname(fontPath ?? style.font).toLowerCase();
    if (['.ttf', '.ttc', '.otf'].includes(ext) && fontPath) {
      const hasGlyph = await getChecker(fontPath);
      if (hasGlyph) {
        const absent = codePoints.filter(cp => !hasGlyph(cp)).map(cp => String.fromCodePoint(cp));
        if (absent.length) {
          addIssue(`font:glyphs:${style.font.toLowerCase()}`, { font: style.font, kind: 'font', reason: 'missing_glyphs' }, style.name, item.handle, absent);
        }
      }
    } else if (!style.bigFont) {
      const cjkMissing = codePoints.filter(cp => cp > 0x7F && !shxBuiltInSymbols.has(cp)).map(cp => String.fromCodePoint(cp));
      if (cjkMissing.length) {
        addIssue(`bigFont:cjk:${style.font.toLowerCase()}`, { font: style.font, kind: 'bigFont', reason: 'missing_bigfont_for_cjk' }, style.name, item.handle, cjkMissing);
      }
    }
  }
  return [...missing.values()].map(item => ({
    font: item.font,
    kind: item.kind,
    reason: item.reason,
    styles: [...item.styles],
    affectedCount: item.affectedCount,
    sampleHandles: item.sampleHandles,
    ...(item.missingChars.size ? { missingChars: [...item.missingChars] } : {}),
  }));
}

export function detectProxyDiagnostics(data) {
  const proxies = (data.entities ?? []).filter(e => e.type === 'ACAD_PROXY_ENTITY');
  const proxyShow = Number.isInteger(data.proxyShow) ? data.proxyShow : 1;
  if (!proxies.length) {
    return {
      proxyShow, totalCount: 0, renderableCount: 0, boundingBoxOnlyCount: 0, unrenderableCount: 0,
      status: 'none', affectedHandles: [],
    };
  }
  const byClass = new Map();
  const renderableHandles = [];
  const boundingBoxOnlyHandles = [];
  const unrenderableHandles = [];
  for (const p of proxies) {
    const cls = p.originalClassName || p.originalDxfName || 'unknown';
    byClass.set(cls, (byClass.get(cls) ?? 0) + 1);
    const gtype = p.graphicsMetafileType;
    if (proxyShow === 0 || gtype === 'NoGraphics') {
      unrenderableHandles.push(p.handle);
    } else if (proxyShow === 2 || gtype === 'BoundingBox') {
      boundingBoxOnlyHandles.push(p.handle);
    } else {
      renderableHandles.push(p.handle);
    }
  }
  const affected = [...unrenderableHandles, ...boundingBoxOnlyHandles];
  const status = unrenderableHandles.length === proxies.length
    ? 'unrenderable'
    : (unrenderableHandles.length > 0 || boundingBoxOnlyHandles.length > 0)
      ? 'partial'
      : 'rendered_with_proxy_graphics';
  const note = status === 'rendered_with_proxy_graphics'
    ? `图纸含 ${proxies.length} 个代理实体（PROXYSHOW=${proxyShow}），均带代理图形缓存（FullGraphics），预览按缓存图形渲染；如需读取其内部文字/图元请先 explodeEntities 炸开到副本。`
    : `图纸含 ${proxies.length} 个代理实体（PROXYSHOW=${proxyShow}），其中 ${unrenderableHandles.length} 个无代理图形、${boundingBoxOnlyHandles.length} 个仅显示外包框，预览可能缺失或失真。`;
  return {
    proxyShow,
    totalCount: proxies.length,
    renderableCount: renderableHandles.length,
    boundingBoxOnlyCount: boundingBoxOnlyHandles.length,
    unrenderableCount: unrenderableHandles.length,
    status,
    note,
    byClass: Object.fromEntries(byClass),
    affectedHandles: (affected.length ? affected : renderableHandles).slice(0, 30),
    ...(unrenderableHandles.length ? { unrenderableHandles: unrenderableHandles.slice(0, 30) } : {}),
    ...(boundingBoxOnlyHandles.length ? { boundingBoxOnlyHandles: boundingBoxOnlyHandles.slice(0, 30) } : {}),
  };
}

export async function createDrawingPreview(drawing, args, { runDrawing, readExport, sha256, autoCAD }) {
  const views = viewRequests(args);
  const before = await sha256(drawing);
  const previewId = randomUUID();
  await mkdir(directory, { recursive: true });
  const root = await realpath(directory);
  const staging = path.join(root, '.pending-' + previewId);
  const output = path.join(root, previewId);
  await mkdir(staging);
  try {
    const requestPath = path.join(staging, 'request.json');
    await writeFile(requestPath, JSON.stringify({
      windows: views.map(view => view.window),
      annotateHandles: Boolean(args.annotateHandles),
    }), { flag: 'wx' });
    const env = { DSHCAD_EXPORT_DIR: staging, DSHCAD_PREVIEW_REQUEST: requestPath };
    const stdout = await runDrawing(drawing, ['DSHREAD', 'DSHPREVIEW'], { env });
    const status = stdout.match(/^DSHPREVIEW OK: (\d+)\r?$/m);
    if (!status || Number(status[1]) !== views.length) {
      throw new Error(stdout.match(/^DSHPREVIEW ERROR: ([^\r\n]+)/m)?.[1] ?? 'AutoCAD 未报告预览成功。');
    }
    const { data, jsonPath: exported } = await readExport(drawing, stdout);
    if (await sha256(drawing) !== before) throw new Error('出图时源图发生变化，请重新生成预览。');
    const jsonPath = path.join(output, 'drawing.json');
    const reportPath = path.join(output, 'report.json');
    await writeFile(path.join(staging, 'drawing.json'), JSON.stringify(data, null, 2) + '\n', { flag: 'wx', encoding: 'utf8' });
    await rm(exported, { force: true }).catch(() => {});
    const previews = await Promise.all(views.map(async (view, index) => {
      const name = 'view-' + (index + 1) + '.png';
      return { ...view, path: path.join(output, name), ...await pngSize(path.join(staging, name)) };
    }));
    const dimensions = data.entities.filter(entity => entity.type === 'DIMENSION')
      .map(({ handle, measurement, layer }) => ({ handle, measurement, layer }));
    const textEntityCount = data.entities.filter(entity => entity.type === 'TEXT' || entity.type === 'MTEXT').length;
    const missingFonts = textEntityCount ? await detectMissingFonts(data, drawing, autoCAD) : [];
    const proxyRenderingDiagnostics = detectProxyDiagnostics(data);
    const summary = analyzeDrawing(data);
    const result = { previewId, drawing, sourceSha256: before, jsonPath, reportPath, previews,
      entityCount: summary.entityCount, types: summary.types, geometryBox: summary.geometryBox, insunits: data.insunits,
      dimensionCount: dimensions.length, dimensions: dimensions.slice(0, 8),
      proxyRenderingDiagnostics,
      ...(textEntityCount ? {
        textEntityCount,
        missingFonts,
        textRenderingNote: missingFonts.length
          ? `检测到 ${missingFonts.length} 个缺失字体（${missingFonts.map(f => f.font).join(', ')}），受影响文字请以 inspect/read 为准。`
          : 'AutoCAD Core Console 无界面出图已核对全部文字样式字体均存在，关键文字仍建议以 inspect/read 为准。',
      } : {}) };
    await writeFile(path.join(staging, 'report.json'), JSON.stringify({ ...result, dimensions, analysis: summary }, null, 2),
      { flag: 'wx', encoding: 'utf8' });
    await rm(requestPath);
    for (const entry of await readdir(staging)) {
      if (!previewArtifact.test(entry)) await rm(path.join(staging, entry), { recursive: true, force: true });
    }
    await rename(staging, output);
    return result;
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
  }
}

export async function cleanupDrawingPreview(previewId) {
  if (typeof previewId !== 'string' || !jobPattern.test(previewId)) throw new Error('请传入 preview 返回的有效 previewId。');
  const root = await realpath(directory).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!root) return { previewId, removed: false };
  const folder = path.join(root, previewId);
  const entry = await lstat(folder).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!entry) return { previewId, removed: false };
  if (!entry.isDirectory() || entry.isSymbolicLink() || (await realpath(folder)).toLowerCase() !== folder.toLowerCase()) {
    throw new Error('预览目录不是工具生成的正常目录。');
  }
  const files = await readdir(folder, { withFileTypes: true });
  if (!files.length || !files.every(file => file.isFile() && previewArtifact.test(file.name))
      || !files.some(file => file.name === 'report.json')) {
    throw new Error('预览目录存在未知项目，未清理。');
  }
  const report = JSON.parse(await readFile(path.join(folder, 'report.json'), 'utf8'));
  if (report.previewId !== previewId) throw new Error('预览标识与报告不一致，未清理。');
  for (const file of files.filter(file => file.name !== 'report.json')) await rm(path.join(folder, file.name), { force: true });
  await rm(path.join(folder, 'report.json'));
  await rmdir(folder);
  return { previewId, removed: true, fileCount: files.length };
}
