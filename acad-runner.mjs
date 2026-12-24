import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { access, lstat, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { canonicalHandle } from './edit-schemas.mjs';

const run = promisify(execFile);
const project = path.dirname(fileURLToPath(import.meta.url));
export const plugin = process.env.DSHCAD_PLUGIN_DLL || path.join(project, 'bin', 'Release', 'net48', 'DSHCadReader.dll');
function detectAutoCADDir() {
  if (process.env.DSHCAD_AUTOCAD_DIR) return process.env.DSHCAD_AUTOCAD_DIR;
  const base = path.join(process.env.ProgramW6432 || process.env.ProgramFiles, 'Autodesk');
  for (const year of ['2024', '2023', '2022', '2021']) {
    const candidate = path.join(base, `AutoCAD ${year}`);
    if (existsSync(path.join(candidate, 'accoreconsole.exe'))) return candidate;
  }
  return path.join(base, 'AutoCAD 2024');
}

export const autoCAD = detectAutoCADDir();
export const core = path.join(autoCAD, 'accoreconsole.exe');

export function drawingPath(dwgPath) {
  if (typeof dwgPath !== 'string' || !/^[A-Za-z]:[\\/]/.test(dwgPath)
      || path.extname(dwgPath).toLowerCase() !== '.dwg') {
    throw new Error('请提供本地 DWG 的完整路径，例如 D:\\drawings\\sample.dwg。');
  }
  return path.normalize(dwgPath);
}

export async function runDrawing(drawing, commands, { readOnly = true, env = {}, timeout = 70000 } = {}) {
  await access(plugin);
  await access(core);

  const temp = await mkdtemp(path.join(tmpdir(), 'dshcad-'));
  try {
    const script = path.join(temp, 'read.scr');
    await writeFile(script, [
      '(setvar "TRUSTEDPATHS" (getenv "DSHCAD_PLUGIN_DIR"))',
      '(command "_NETLOAD" (getenv "DSHCAD_PLUGIN_DLL"))',
      ...commands,
      '',
    ].join('\r\n'), 'ascii');

    const { stdout } = await run(core, [
      ...(drawing ? ['/i', drawing] : []),
      '/s', script, '/l', process.env.DSHCAD_LANGUAGE || 'zh-CN',
      '/isolate', 'DSHCadReaderMcp', temp, ...(drawing && readOnly ? ['/readonly'] : []),
    ], {
      cwd: temp,
      env: { ...process.env, ...env, DSHCAD_PLUGIN_DIR: path.dirname(plugin), DSHCAD_PLUGIN_DLL: plugin },
      encoding: 'utf16le',
      windowsHide: true,
      timeout,
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout;
  } finally {
    // A CAD runtime lock must not mask the actual export result.
    await rm(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }).catch(error => {
      process.stderr.write(`Could not clean temporary AutoCAD files: ${error.message}\n`);
    });
  }
}

export async function readExport(drawing, stdout) {
  const exported = stdout.match(/DSHREAD OK: (\d+) entities\.\r?\n([^\r\n]+\.json)\s*(?:\r?\n|$)/);
  if (!exported) {
    const error = stdout.match(/DSHREAD ERROR: ([^\r\n]+)/);
    throw new Error(error?.[1] || 'AutoCAD 未报告导出成功。请检查 DWG、许可和 AutoCAD 命令行语言。');
  }
  const jsonPath = exported[2].trim();
  const data = JSON.parse(await readFile(jsonPath, 'utf8'));
  if (path.normalize(data.drawing).toLowerCase() !== drawing.toLowerCase()
      || data.entityCount !== Number(exported[1]) || data.entities.length !== data.entityCount) {
    throw new Error('导出 JSON 与请求的 DWG 或实体数量不一致。');
  }
  return { jsonPath, data };
}

export async function formatReadExport(jsonPath, data) {
  const temp = jsonPath + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
    await rename(temp, jsonPath);
  } catch (error) {
    // The Core Console export remains usable if another application locks the path.
    process.stderr.write('Could not format CAD export: ' + error.message + '\n');
  } finally {
    await rm(temp, { force: true }).catch(error => {
      process.stderr.write('Could not clean CAD export temporary file: ' + error.message + '\n');
    });
  }
}

export async function exportDrawing(dwgPath, blockReferences = [], layout) {
  const drawing = drawingPath(dwgPath);
  if (!(await stat(drawing)).isFile()) throw new Error('DWG 路径必须指向文件。');
  if (!Array.isArray(blockReferences)) throw new Error('blockReferences 须为 Handle 数组。');
  const env = {
    DSHCAD_BLOCK_REFERENCES: [...new Set(blockReferences.map(canonicalHandle))].join(','),
    ...(layout ? { DSHCAD_READ_LAYOUT: layout } : {}),
  };
  const { jsonPath, data } = await readExport(drawing, await runDrawing(drawing, ['DSHREAD'], { env }));
  await formatReadExport(jsonPath, data);
  return { drawing, jsonPath, data };
}

export async function loadDrawingExport(jsonPath) {
  if (typeof jsonPath !== 'string' || !/^[A-Za-z]:[\\/]/.test(jsonPath)
      || path.extname(jsonPath).toLowerCase() !== '.json') {
    throw new Error('请传入 CAD 工具返回的 JSON 完整路径。');
  }
  const file = path.normalize(jsonPath);
  return { jsonPath: file, data: JSON.parse(await readFile(file, 'utf8')) };
}

export async function resolveDrawingExport(args, blockReference) {
  if (args.dwgPath === undefined && args.jsonPath === undefined) {
    throw new Error('请传入 DWG 完整路径（dwgPath）或已有的 CAD 导出路径（jsonPath）。');
  }
  const blockReferences = args.blockReferences ?? (blockReference === undefined ? [] : [blockReference]);
  const { jsonPath, data } = args.jsonPath === undefined
    ? await exportDrawing(args.dwgPath, blockReferences)
    : await loadDrawingExport(args.jsonPath);
  if (args.dwgPath !== undefined && drawingPath(args.dwgPath).toLowerCase() !== String(data.drawing).toLowerCase()) {
    throw new Error('导出 JSON 与指定 DWG 不对应。');
  }
  return { jsonPath, data };
}

export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export async function dwgVersion(file) {
  const input = await open(file, 'r');
  try {
    const version = Buffer.alloc(6);
    const { bytesRead } = await input.read(version);
    if (bytesRead !== 6 || !/^AC\d{4}$/.test(version.toString('ascii'))) {
      throw new Error('文件头未识别为 DWG。');
    }
    return version.toString('ascii');
  } finally {
    await input.close();
  }
}

export function comparableSnapshot(data) {
  const { drawing, ...result } = data;
  result.layers = [...result.layers].sort((left, right) => left.name.localeCompare(right.name));
  if (result.textStyles) result.textStyles = [...result.textStyles].sort((left, right) => left.name.localeCompare(right.name));
  result.entities = [...result.entities].sort((left, right) => left.handle.localeCompare(right.handle));
  for (const block of Object.values(result.blockDefinitions ?? {})) {
    block.entities.sort((left, right) => left.handle.localeCompare(right.handle));
  }
  return result;
}

export async function pathExists(file) {
  try {
    await lstat(file);
    return true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

export async function unusedOutputPath(source, suffix) {
  const file = path.parse(source);
  const base = path.join(file.dir, file.name + suffix);
  let candidate = base + '.dwg';
  for (let index = 2; await pathExists(candidate); index++) candidate = base + '-' + index + '.dwg';
  return candidate;
}

export async function readForEdit(source, blockReferences = []) {
  const sourceHash = await sha256(source);
  const scratch = await mkdtemp(path.join(tmpdir(), 'dshcad-plan-'));
  try {
    const env = { DSHCAD_EXPORT_DIR: scratch, DSHCAD_BLOCK_REFERENCES: blockReferences.join(',') };
    const { data } = await readExport(source, await runDrawing(source, ['DSHREAD'], { env }));
    if (await sha256(source) !== sourceHash) throw new Error('读取尺寸期间源图发生变化。');
    return { data, sourceHash };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function listDwgs({ directory, recursive = true, limit = 200 } = {}) {
  if (typeof directory !== 'string' || !/^[A-Za-z]:[\\/]/.test(directory)) {
    throw new Error('请提供本地目录的完整路径，例如 D:\\drawings。');
  }
  if (typeof recursive !== 'boolean') throw new Error('recursive 须为布尔值。');
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error('limit 须为 1 到 500 的整数。');
  }
  const root = path.normalize(directory);
  if (!(await stat(root)).isDirectory()) throw new Error('directory 必须指向已有文件夹。');
  const found = [];
  const queue = [root];
  while (queue.length) {
    const current = queue.shift();
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (recursive && !entry.name.startsWith('.')) queue.push(full);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.dwg')) {
        const info = await stat(full).catch(() => null);
        if (!info) continue;
        found.push({
          path: full,
          name: entry.name,
          relativePath: path.relative(root, full),
          sizeBytes: info.size,
          modifiedAt: info.mtime.toISOString(),
        });
      }
    }
  }
  found.sort((a, b) => a.relativePath.localeCompare(b.relativePath, 'zh-CN'));
  return {
    directory: root,
    recursive,
    count: found.length,
    truncated: found.length > limit,
    files: found.slice(0, limit),
  };
}
