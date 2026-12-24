import { constants } from 'node:fs';
import { copyFile, link, mkdtemp, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalHandle } from './geometry-edit.mjs';
import { orientNativePdf } from './pdf-page.mjs';

const paperSizes = ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'];
const orientations = ['landscape', 'portrait'];
export const pdfExportSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    layout: { type: 'string', description: 'AutoCAD 布局名称，默认 Model。' },
    paper: { type: 'string', enum: paperSizes, default: 'A4' },
    orientation: { type: 'string', enum: orientations, default: 'landscape' },
    fit: { type: 'string', enum: ['printable', 'frame'], description: 'printable 延用打印机可打印区域，frame 按全纸幅和指定边距适配。' },
    marginMm: { type: 'number', minimum: 0, description: '距纸边的最小毫米数。提供时默认使用 frame。' },
    scale: { type: 'number', exclusiveMinimum: 0, description: '固定比例，单位为每绘图单位的纸面毫米数，例如毫米图的 1:1 为 1。' },
    frameHandle: { type: 'string', pattern: '^[0-9A-Fa-f]{1,16}$', description: '模型空间闭合图框的 Handle。' },
    window: { type: 'array', minItems: 4, maxItems: 4, items: { type: 'number' },
      description: '模型空间打印窗口 [minX,minY,maxX,maxY]，与 frameHandle 二选一。' },
  },
};

function plotOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)
      || Object.keys(options).some(key => !Object.hasOwn(pdfExportSchema.properties, key))) {
    throw new Error('pdf 须为有效的 PDF 出图选项。');
  }
  const { layout = 'Model', paper = 'A4', orientation = 'landscape', window, frameHandle, marginMm, scale,
    fit = marginMm !== undefined || scale !== undefined ? 'frame' : 'printable' } = options;
  if (typeof layout !== 'string' || !layout.trim() || /[\x00-\x1f]/.test(layout)) {
    throw new Error('pdf.layout 须为有效的布局名称。');
  }
  if (!paperSizes.includes(paper) || !orientations.includes(orientation)) {
    throw new Error('PDF 纸张须为 ISO A0 至 A5，方向须为 landscape 或 portrait。');
  }
  const model = layout.toLowerCase() === 'model';
  if ((window !== undefined && frameHandle !== undefined)
      || (!model && (window !== undefined || frameHandle !== undefined))) {
    throw new Error('仅 Model 支持 window 或 frameHandle，两者须二选一。');
  }
  if (window !== undefined && (!Array.isArray(window) || window.length !== 4
      || !window.every(Number.isFinite) || window[2] <= window[0] || window[3] <= window[1])) {
    throw new Error('pdf.window 须为正面积窗口 [minX,minY,maxX,maxY]。');
  }
  if (!['printable', 'frame'].includes(fit) || (marginMm !== undefined && (!Number.isFinite(marginMm) || marginMm < 0))
      || (scale !== undefined && (!Number.isFinite(scale) || scale <= 0))) {
    throw new Error('pdf.fit、marginMm 或 scale 无效。');
  }
  if (fit === 'frame' ? (!model || (frameHandle === undefined && window === undefined))
    : (marginMm !== undefined || scale !== undefined)) {
    throw new Error('精确出图需要 fit:"frame" 及模型空间的 frameHandle 或 window。');
  }
  return { layout: model ? 'Model' : layout, paper, orientation, window, fit, marginMm, scale,
    frameHandle: frameHandle === undefined ? undefined : canonicalHandle(frameHandle) };
}

async function verifyPdf(file) {
  const descriptor = await open(file, 'r');
  try {
    const { size } = await descriptor.stat();
    const head = Buffer.alloc(8);
    const tail = Buffer.alloc(Math.min(size, 2048));
    await descriptor.read(head, 0, head.length, 0);
    await descriptor.read(tail, 0, tail.length, size - tail.length);
    if (!/^%PDF-\d\.\d$/.test(head.toString('ascii')) || !tail.toString('ascii').trimEnd().endsWith('%%EOF')) {
      throw new Error('AutoCAD 生成的文件没有完整的 PDF 文件头和结束标记。');
    }
    return size;
  } finally {
    await descriptor.close();
  }
}

async function inspectPdfFonts(file) {
  const raw = (await readFile(file)).toString('latin1');
  const fonts = [...new Set([...raw.matchAll(/\/BaseFont\s*\/([^\s/<>\[\]()]+)/g)].map(m => m[1]))];
  const embeddedCount = (raw.match(/\/FontFile[23]?\s+\d+\s+\d+\s+R/g) ?? []).length;
  return {
    embeddedCount,
    fonts,
    ...(fonts.length === 0 && embeddedCount === 0
      ? { note: '图纸文字为 SHX 矢量字体，PDF 中已转为纯矢量路径，跨设备显示无缺字风险。' }
      : {}),
  };
}

export const dxfVersionSchema = {
  type: 'string',
  enum: ['R2007', 'R2013', 'R2018'],
  default: 'R2013',
  description: 'export_dxf 可选：DXF 版本，默认 R2013（兼容绝大多数激光切割/CNC 套料软件）。',
};

export async function exportDrawingDxf(source, { outputPath, dxfVersion = 'R2013', overwrite = false }, { runDrawing, pathExists, sha256 }) {
  if (!['R2007', 'R2013', 'R2018'].includes(dxfVersion)) {
    throw new Error('export_dxf 的 dxfVersion 须为 R2007、R2013 或 R2018。');
  }
  const allowOverwrite = overwrite === true;
  if (!(await stat(source)).isFile()) throw new Error('DWG 路径必须指向文件。');
  if (outputPath !== undefined && (typeof outputPath !== 'string' || !/^[A-Za-z]:[\\/]/.test(outputPath)
      || path.extname(outputPath).toLowerCase() !== '.dxf')) {
    throw new Error('export_dxf 的 outputPath 须为本地 DXF 的完整路径。');
  }
  const parsed = path.parse(source);
  const base = path.join(parsed.dir, parsed.name);
  let output = outputPath === undefined ? base + '.dxf' : path.normalize(outputPath);
  if (outputPath === undefined) {
    if (!allowOverwrite) {
      for (let index = 2; await pathExists(output); index++) output = base + '-' + index + '.dxf';
    }
  } else if (!allowOverwrite && await pathExists(output)) {
    throw new Error('输出 DXF 已存在。请选择新文件名（或显式传 overwrite:true 覆盖）。');
  }
  const sourceHash = await sha256(source);
  const scratch = await mkdtemp(path.join(path.dirname(output), '.dshcad-dxf-'));
  try {
    const request = path.join(scratch, 'request.json');
    const candidate = path.join(scratch, 'drawing.dxf');
    await writeFile(request, JSON.stringify({ output: candidate, version: dxfVersion }), { encoding: 'utf8', flag: 'wx' });
    const stdout = await runDrawing(source, ['DSHEXPORTDXF'], { env: { DSHCAD_DXF_REQUEST: request } });
    if (!/^DSHEXPORTDXF OK\r?$/m.test(stdout)) {
      throw new Error(stdout.match(/^DSHEXPORTDXF ERROR: ([^\r\n]+)/m)?.[1] ?? 'AutoCAD 未报告 DXF 导出成功。');
    }
    const { size: sizeBytes } = await stat(candidate);
    const content = await readFile(candidate, 'utf8');
    if (!content.includes('SECTION') || !content.trimEnd().endsWith('EOF')) {
      throw new Error('AutoCAD 生成的 DXF 文件结构不完整。');
    }
    if (await sha256(source) !== sourceHash) throw new Error('导出期间源 DWG 有变化，未发布 DXF。');
    if (allowOverwrite) {
      try {
        await rename(candidate, output);
      } catch (error) {
        if (['EXDEV', 'EPERM', 'ENOTSUP'].includes(error.code)) {
          await copyFile(candidate, output);
        } else if (['EBUSY', 'EACCES'].includes(error.code)) {
          throw new Error('目标 DXF 正被其他程序占用，无法覆盖。请关闭占用程序或改用新文件名。');
        } else {
          throw error;
        }
      }
    } else {
      try {
        await link(candidate, output);
      } catch (error) {
        if (['EXDEV', 'EPERM', 'ENOTSUP'].includes(error.code)) {
          await copyFile(candidate, output, constants.COPYFILE_EXCL);
        } else if (error.code === 'EEXIST') {
          throw new Error('DXF 输出路径已被占用。请选择新文件名（或显式传 overwrite:true 覆盖）。');
        } else {
          throw error;
        }
      }
    }
    return { drawing: source, dxfPath: output, dxfVersion, sizeBytes, sourceSha256: sourceHash };
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(error => {
      process.stderr.write(`Could not clean temporary DXF files: ${error.message}\n`);
    });
  }
}

export async function exportDrawingPdf(source, { outputPath, pdf = {}, overwrite = false }, { runDrawing, pathExists, sha256 }) {
  const options = plotOptions(pdf);
  const allowOverwrite = overwrite === true;
  if (!(await stat(source)).isFile()) throw new Error('DWG 路径必须指向文件。');
  if (outputPath !== undefined && (typeof outputPath !== 'string' || !/^[A-Za-z]:[\\/]/.test(outputPath)
      || path.extname(outputPath).toLowerCase() !== '.pdf')) {
    throw new Error('export_pdf 的 outputPath 须为本地 PDF 的完整路径。');
  }
  const parsed = path.parse(source);
  const base = path.join(parsed.dir, parsed.name);
  let output = outputPath === undefined ? base + '.pdf' : path.normalize(outputPath);
  if (outputPath === undefined) {
    if (!allowOverwrite) {
      for (let index = 2; await pathExists(output); index++) output = base + '-' + index + '.pdf';
    }
  } else if (!allowOverwrite && await pathExists(output)) {
    throw new Error('输出 PDF 已存在。请选择新文件名（或显式传 overwrite:true 覆盖）。');
  }
  const sourceHash = await sha256(source);
  const scratch = await mkdtemp(path.join(path.dirname(output), '.dshcad-pdf-'));
  try {
    const request = path.join(scratch, 'request.json');
    const candidate = path.join(scratch, 'drawing.pdf');
    await writeFile(request, JSON.stringify({ ...options, output: candidate }), { encoding: 'utf8', flag: 'wx' });
    const stdout = await runDrawing(source, ['DSHEXPORTPDF'], { env: { DSHCAD_PDF_REQUEST: request } });
    if (!/^DSHEXPORTPDF OK\r?$/m.test(stdout)) {
      throw new Error(stdout.match(/^DSHEXPORTPDF ERROR: ([^\r\n]+)/m)?.[1] ?? 'AutoCAD 未报告 PDF 出图成功。');
    }
    const page = await orientNativePdf(candidate, options.orientation);
    const sizeBytes = await verifyPdf(candidate);
    const pdfFonts = await inspectPdfFonts(candidate);
    if (await sha256(source) !== sourceHash) throw new Error('出图期间源 DWG 有变化，未发布 PDF。');
    if (allowOverwrite) {
      try {
        await rename(candidate, output);
      } catch (error) {
        if (['EXDEV', 'EPERM', 'ENOTSUP'].includes(error.code)) {
          await copyFile(candidate, output);
        } else if (['EBUSY', 'EACCES'].includes(error.code)) {
          throw new Error('目标 PDF 正被其他程序占用，无法覆盖。请关闭占用程序或改用新文件名。');
        } else {
          throw error;
        }
      }
    } else {
      try {
        await link(candidate, output);
      } catch (error) {
        if (['EXDEV', 'EPERM', 'ENOTSUP'].includes(error.code)) {
          await copyFile(candidate, output, constants.COPYFILE_EXCL);
        } else if (error.code === 'EEXIST') {
          throw new Error('PDF 输出路径已被占用。请选择新文件名（或显式传 overwrite:true 覆盖）。');
        } else {
          throw error;
        }
      }
    }
    const plotted = stdout.match(/^DSHEXPORTPDF SCALE: ([^\r\n]+)$/m);
    return { drawing: source, pdfPath: output, ...options, ...page,
      ...(plotted ? { appliedScale: Number(plotted[1].trim()), marginMm: options.marginMm ?? 0 } : {}),
      pdfFonts, sizeBytes, sourceSha256: sourceHash };
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(error => {
      process.stderr.write(`Could not clean temporary PDF files: ${error.message}\n`);
    });
  }
}
