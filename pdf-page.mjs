import { appendFile, readFile } from 'node:fs/promises';

const number = '[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)';
const box = '\\[\\s*(' + number + ')\\s+(' + number + ')\\s+(' + number + ')\\s+(' + number + ')\\s*\\]';
const mediaBox = new RegExp('/MediaBox\\s*' + box);
const boxes = new RegExp('/(MediaBox|CropBox|BleedBox|TrimBox|ArtBox|BBox)\\s*' + box, 'g');
const reference = '(\\d+)\\s+(\\d+)\\s+R';
const contentRef = /^\d+\s+\d+\s+R$/;
const contents = new RegExp('/Contents\\s*(\\[[^\\]]*\\]|' + reference + ')');

// DWG To PDF emits single-page, classic-xref documents. Read object offsets from
// its xref, so PDF operators and compressed streams cannot be mistaken for page keys.
function nativePage(pdf) {
  const marker = /startxref\s+(\d+)\s+%%EOF\s*$/.exec(pdf.slice(-2048));
  const start = Number(marker?.[1]);
  const table = pdf.slice(start);
  if (!marker || !/^xref\s/.test(table)) throw new Error('AutoCAD PDF does not have a classic xref table.');
  const [entries, trailer] = table.split(/\r?\ntrailer\b/, 2);
  const root = new RegExp('/Root\\s+' + reference).exec(trailer ?? '');
  const info = new RegExp('/Info\\s+' + reference).exec(trailer ?? '');
  const ids = /\/ID\s*(\[\s*<[a-f\d]+>\s*<[a-f\d]+>\s*\])/i.exec(trailer ?? '');
  const size = Number(/\/Size\s+(\d+)/.exec(trailer ?? '')?.[1]);
  if (!root || !Number.isSafeInteger(size) || /\/(?:Encrypt|Prev)\b/.test(trailer)) {
    throw new Error('Unexpected trailer in native AutoCAD PDF.');
  }
  const offsets = new Map();
  const rows = entries.trimEnd().split(/\r?\n/).slice(1);
  for (let i = 0; i < rows.length;) {
    const section = /^(\d+)\s+(\d+)\s*$/.exec(rows[i++]);
    if (!section) throw new Error('Invalid AutoCAD PDF xref section.');
    let object = Number(section[1]);
    const end = i + Number(section[2]);
    if (end > rows.length) throw new Error('Truncated AutoCAD PDF xref.');
    while (i < end) {
      const entry = /^(\d{10})\s+(\d{5})\s+([nf])\s*$/.exec(rows[i++]);
      if (!entry) throw new Error('Invalid AutoCAD PDF xref entry.');
      if (entry[3] === 'n') offsets.set(object + ':' + Number(entry[2]), Number(entry[1]));
      object++;
    }
  }
  const objectBody = (id, generation) => {
    const offset = offsets.get(id + ':' + generation);
    const head = new RegExp('^' + id + '\\s+' + generation + '\\s+obj\\b\\s*');
    const header = Number.isSafeInteger(offset) && head.exec(pdf.slice(offset, offset + 80));
    if (!header) throw new Error('Invalid AutoCAD PDF object reference.');
    const bodyStart = offset + header[0].length;
    const end = pdf.indexOf('endobj', bodyStart);
    if (end < 0) throw new Error('Truncated AutoCAD PDF object.');
    return pdf.slice(bodyStart, end).trimEnd();
  };
  const catalog = objectBody(root[1], root[2]);
  const pagesRef = new RegExp('/Pages\\s+' + reference).exec(catalog);
  if (!pagesRef) throw new Error('AutoCAD PDF has no page tree.');
  const pages = objectBody(pagesRef[1], pagesRef[2]);
  const pageRef = new RegExp('/Kids\\s*\\[\\s*' + reference + '\\s*\\]').exec(pages);
  if (!pageRef || !/\/Count\s+1\b/.test(pages)) throw new Error('Expected one page in native AutoCAD PDF.');
  const body = objectBody(pageRef[1], pageRef[2]);
  const match = mediaBox.exec(body);
  const media = match?.slice(1).map(Number);
  const rotation = ((Number(/\/Rotate\s+(-?\d+)/.exec(body)?.[1] ?? 0) % 360) + 360) % 360;
  if (!media || media[2] <= media[0] || media[3] <= media[1] || ![0, 90, 180, 270].includes(rotation)) {
    throw new Error('Invalid AutoCAD PDF page box or rotation.');
  }
  return { body, media, rotation, start, size, id: Number(pageRef[1]), generation: Number(pageRef[2]),
    root: root[1] + ' ' + root[2] + ' R', info: info && info[1] + ' ' + info[2] + ' R', ids: ids?.[1],
    inheritedRotation: /\/Rotate\b/.test(pages) };
}

function pageTransform({ media: [x0, y0, x1, y1], rotation }) {
  if (rotation === 90) return [0, -1, 1, 0, -y0, x1];
  if (rotation === 180) return [-1, 0, 0, -1, x1, y1];
  return [0, 1, -1, 0, y1, -x0];
}

function transformBox(matrix, [x0, y0, x1, y1]) {
  const [a, b, c, d, e, f] = matrix;
  const corners = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]].map(([x,y]) => [a*x + c*y + e, b*x + d*y + f]);
  const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)].map(value => Number(value.toFixed(8)));
}

function rotationUpdate(page, offset) {
  const streamRef = contents.exec(page.body);
  if (!streamRef || page.inheritedRotation || /\/(?:Annots|StructParents|UserUnit)\b/.test(page.body)) return null;
  const refs = streamRef[1].startsWith('[') ? streamRef[1].slice(1, -1).trim() : streamRef[1];
  if (!refs.split(/(?<=R)\s+/).every(item => contentRef.test(item))) return null;
  const matrix = pageTransform(page);
  const body = page.body.replace(/\/Rotate\s+-?\d+/, '/Rotate 0')
    .replace(contents, `/Contents [${page.size} 0 R ${refs} ${page.size + 1} 0 R]`)
    .replace(boxes, (_, name, ...values) => '/' + name + ' [' + transformBox(matrix, values.slice(0, 4).map(Number)).join(' ') + ']');
  const stream = content => `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  const objects = [[page.id, page.generation, body], [page.size, 0, stream('q\n' + matrix.join(' ') + ' cm\n')],
    [page.size + 1, 0, stream('Q\n')]];
  let update = '\n';
  const rows = [];
  for (const [id, generation, object] of objects) {
    rows.push(String(offset + update.length).padStart(10, '0') + ' ' + String(generation).padStart(5, '0') + ' n \n');
    update += `${id} ${generation} obj\n${object}\nendobj\n`;
  }
  const start = offset + update.length;
  update += `xref\n${page.id} 1\n${rows[0]}${page.size} 2\n${rows[1]}${rows[2]}`;
  update += `trailer\n<< /Size ${page.size + 2} /Root ${page.root} /Prev ${page.start}`;
  if (page.info) update += ' /Info ' + page.info;
  if (page.ids) update += ' /ID ' + page.ids;
  update += ` >>\nstartxref\n${start}\n%%EOF\n`;
  return update;
}

export async function orientNativePdf(file, orientation) {
  const buffer = await readFile(file);
  const page = nativePage(buffer.toString('latin1'));
  const raw = [page.media[2] - page.media[0], page.media[3] - page.media[1]];
  const [width, height] = page.rotation % 180 ? [raw[1], raw[0]] : raw;
  if ((width > height) !== (orientation === 'landscape')) throw new Error('AutoCAD PDF 页面方向与请求不符。');
  if (!page.rotation) return { pageWidthPt: width, pageHeightPt: height, pageRotation: 0, orientationNormalized: true };
  const normalized = rotationUpdate(page, buffer.length);
  if (!normalized) {
    return { pageWidthPt: raw[0], pageHeightPt: raw[1], pageRotation: page.rotation, orientationNormalized: false,
      orientationNote: '此 PDF 含不宜重写的页面属性，保留驱动页旋转。' };
  }
  await appendFile(file, normalized, 'latin1');
  return { pageWidthPt: width, pageHeightPt: height, pageRotation: 0, orientationNormalized: true };
}
