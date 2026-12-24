const TWO_PI = 2 * Math.PI;
const round6 = value => Math.abs(value) < 1e-9 ? 0 : Math.round(value * 1e6) / 1e6;
const pt = (x, y) => ({ x: round6(x), y: round6(y), z: 0 });
const vtx = (x, y, bulge = 0) => ({ x: round6(x), y: round6(y), z: 0, bulge: round6(bulge) });
const dist3 = (a, b) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
const dist2 = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);

function assertPositive(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new Error(`unfold.${name} 须为正数。`);
  }
}

function assertNonNegative(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`unfold.${name} 须为非负数。`);
  }
}

function adjustDiameter(diameter, thickness, kFactor, basis) {
  if (basis === 'inner') return diameter + 2 * kFactor * thickness;
  if (basis === 'outer') {
    const neutral = diameter - 2 * (1 - kFactor) * thickness;
    if (neutral <= 0) throw new Error('扣除板厚后的中性层直径必须大于 0。');
    return neutral;
  }
  return diameter;
}

function adjustSpan(span, thickness, kFactor, basis) {
  if (basis === 'inner') return span + 2 * kFactor * thickness;
  if (basis === 'outer') {
    const neutral = span - 2 * (1 - kFactor) * thickness;
    if (neutral <= 0) throw new Error('扣除板厚后的中性层尺寸必须大于 0。');
    return neutral;
  }
  return span;
}

function polygonArea(points) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function triangulateNext(u, v, dUW, dVW, side = 1) {
  const d = Math.hypot(v.x - u.x, v.y - u.y);
  if (d < 1e-9) throw new Error('三角形展开基线长度退化为 0。');
  const a = (dUW * dUW - dVW * dVW + d * d) / (2 * d);
  const hSq = dUW * dUW - a * a;
  if (hSq < -1e-4) throw new Error('三角形展开边长不满足三角不等式。');
  const h = Math.sqrt(Math.max(0, hSq));
  const ex = (v.x - u.x) / d;
  const ey = (v.y - u.y) / d;
  return {
    x: u.x + a * ex + side * (-ey) * h,
    y: u.y + a * ey + side * ex * h,
  };
}

function bboxOfPoints(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function alignedDim(a, b, offset, side = 1) {
  const len = dist2(a, b);
  if (len < 1e-3) return null;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const nx = (-(b.y - a.y) / len) * side;
  const ny = ((b.x - a.x) / len) * side;
  return {
    layer: 'DIM',
    definition: { kind: 'aligned', first: pt(a.x, a.y), second: pt(b.x, b.y), linePoint: pt(mx + nx * offset, my + ny * offset) },
    expectedMeasurement: round6(len),
  };
}

function samplePolylineDivisions(curvePts, divisions, tickHalf) {
  const cum = [0];
  for (let i = 1; i < curvePts.length; i++) {
    cum.push(cum[i - 1] + dist2(curvePts[i - 1], curvePts[i]));
  }
  const totalLen = cum[cum.length - 1];
  if (totalLen < 1e-3 || divisions < 2) return null;
  const stepLen = totalLen / divisions;
  const divPts = [];
  const ticks = [];
  for (let k = 0; k <= divisions; k++) {
    const target = k * stepLen;
    let idx = 0;
    while (idx < cum.length - 2 && cum[idx + 1] < target) idx++;
    const segLen = cum[idx + 1] - cum[idx];
    const t = segLen > 1e-9 ? Math.max(0, Math.min(1, (target - cum[idx]) / segLen)) : 0;
    const a = curvePts[idx], b = curvePts[idx + 1];
    const px = a.x + (b.x - a.x) * t;
    const py = a.y + (b.y - a.y) * t;
    divPts.push({ x: px, y: py });
    if (k > 0 && k < divisions && segLen > 1e-9) {
      const nx = -(b.y - a.y) / segLen;
      const ny = (b.x - a.x) / segLen;
      ticks.push({ start: pt(px - nx * tickHalf, py - ny * tickHalf), end: pt(px + nx * tickHalf, py + ny * tickHalf) });
    }
  }
  const firstChord = dist2(divPts[0], divPts[1]);
  return {
    totalLen: round6(totalLen),
    segmentArcLen: round6(stepLen),
    firstChord: round6(firstChord),
    divPts,
    ticks,
  };
}

function shiftPiece(piece, dx, dy) {
  const movePoint = p => pt(p.x + dx, p.y + dy);
  const moveVertex = v => vtx(v.x + dx, v.y + dy, v.bulge);
  const moveDim = d => ({
    ...d,
    definition: {
      ...d.definition,
      ...(d.definition.first ? { first: movePoint(d.definition.first) } : {}),
      ...(d.definition.second ? { second: movePoint(d.definition.second) } : {}),
      ...(d.definition.linePoint ? { linePoint: movePoint(d.definition.linePoint) } : {}),
      ...(d.definition.center ? { center: movePoint(d.definition.center) } : {}),
      ...(d.definition.chordPoint ? { chordPoint: movePoint(d.definition.chordPoint) } : {}),
      ...(d.definition.farChordPoint ? { farChordPoint: movePoint(d.definition.farChordPoint) } : {}),
    },
  });
  return {
    ...piece,
    contours: piece.contours.map(c => ({ ...c, vertices: c.vertices.map(moveVertex) })),
    circles: (piece.circles ?? []).map(c => ({ ...c, center: movePoint(c.center) })),
    bendLines: piece.bendLines.map(l => ({ ...l, start: movePoint(l.start), end: movePoint(l.end) })),
    centerLines: piece.centerLines.map(l => ({ ...l, start: movePoint(l.start), end: movePoint(l.end) })),
    extraDimLines: (piece.extraDimLines ?? []).map(l => ({ ...l, start: movePoint(l.start), end: movePoint(l.end) })),
    extraDimensions: (piece.extraDimensions ?? []).map(moveDim),
    labels: piece.labels.map(t => ({ ...t, position: movePoint(t.position) })),
    bbox: {
      minX: round6(piece.bbox.minX + dx),
      minY: round6(piece.bbox.minY + dy),
      maxX: round6(piece.bbox.maxX + dx),
      maxY: round6(piece.bbox.maxY + dy),
      width: round6(piece.bbox.width),
      height: round6(piece.bbox.height),
    },
  };
}

function normalizePieceToOrigin(piece) {
  return shiftPiece(piece, -piece.bbox.minX, -piece.bbox.minY);
}

function buildConeFrustum(spec, { thickness, kFactor, diameterBasis, seamAllowance, detailedDimensions, arcDivisions }) {
  const { topDiameter, bottomDiameter, height, splitCount = 1 } = spec;
  assertPositive(topDiameter, 'topDiameter');
  assertPositive(bottomDiameter, 'bottomDiameter');
  assertPositive(height, 'height');
  if (!Number.isInteger(splitCount) || splitCount < 1 || splitCount > 12) {
    throw new Error('unfold.splitCount 须为 1 到 12 的整数。');
  }
  const d1 = adjustDiameter(topDiameter, thickness, kFactor, diameterBasis);
  const d2 = adjustDiameter(bottomDiameter, thickness, kFactor, diameterBasis);
  const rBig = Math.max(d1, d2) / 2;
  const rSmall = Math.min(d1, d2) / 2;
  const dr = rBig - rSmall;
  const slant = Math.hypot(dr, height);

  if (dr < 1e-6) {
    // Degenerate cylinder
    const circ = Math.PI * 2 * rBig;
    const pieceW = circ / splitCount + 2 * seamAllowance;
    const vertices = [vtx(0, 0), vtx(pieceW, 0), vtx(pieceW, height), vtx(0, height)];
    const bendLines = seamAllowance > 0 ? [
      { start: pt(seamAllowance, 0), end: pt(seamAllowance, height) },
      { start: pt(pieceW - seamAllowance, 0), end: pt(pieceW - seamAllowance, height) },
    ] : [];
    const piece = normalizePieceToOrigin({
      name: splitCount > 1 ? `圆筒分片 (1/${splitCount}，共 ${splitCount} 件)` : '圆筒展开',
      quantity: splitCount,
      areaMm2: round6(pieceW * height),
      contours: [{ closed: true, vertices }],
      bendLines,
      centerLines: [{ start: pt(pieceW / 2, -height * 0.05), end: pt(pieceW / 2, height * 1.05) }],
      labels: [],
      bbox: { minX: 0, minY: 0, maxX: pieceW, maxY: height, width: pieceW, height },
      metrics: {
        neutralTopDiameter: round6(d1),
        neutralBottomDiameter: round6(d2),
        slantHeight: round6(height),
        arcLengthOuter: round6(circ / splitCount),
        arcLengthInner: round6(circ / splitCount),
      },
    });
    return { pieces: [piece], summary: { ...piece.metrics, splitCount } };
  }

  const rOut = (rBig * slant) / dr;
  const rIn = (rSmall * slant) / dr;
  const totalAngle = (TWO_PI * rBig) / rOut;
  const angle = totalAngle / splitCount;
  const a1 = Math.PI / 2 - angle / 2;
  const a2 = Math.PI / 2 + angle / 2;
  const bulge = Math.tan(angle / 4);

  const p0 = { x: rOut * Math.cos(a1), y: rOut * Math.sin(a1) };
  const p1 = { x: rOut * Math.cos(a2), y: rOut * Math.sin(a2) };
  const p2 = { x: rIn * Math.cos(a2), y: rIn * Math.sin(a2) };
  const p3 = { x: rIn * Math.cos(a1), y: rIn * Math.sin(a1) };

  const bendLines = [];
  let vertices;
  if (seamAllowance > 0) {
    // Tangent outward unit vectors at right edge (a1) and left edge (a2)
    const tx1 = Math.sin(a1), ty1 = -Math.cos(a1);
    const tx2 = -Math.sin(a2), ty2 = Math.cos(a2);
    const q0 = { x: p0.x + seamAllowance * tx1, y: p0.y + seamAllowance * ty1 };
    const q3 = { x: p3.x + seamAllowance * tx1, y: p3.y + seamAllowance * ty1 };
    const q1 = { x: p1.x + seamAllowance * tx2, y: p1.y + seamAllowance * ty2 };
    const q2 = { x: p2.x + seamAllowance * tx2, y: p2.y + seamAllowance * ty2 };
    vertices = [
      vtx(q3.x, q3.y), vtx(q0.x, q0.y), vtx(p0.x, p0.y, bulge),
      vtx(p1.x, p1.y), vtx(q1.x, q1.y), vtx(q2.x, q2.y),
      vtx(p2.x, p2.y, -bulge), vtx(p3.x, p3.y),
    ];
    bendLines.push({ start: pt(p3.x, p3.y), end: pt(p0.x, p0.y) });
    bendLines.push({ start: pt(p2.x, p2.y), end: pt(p1.x, p1.y) });
  } else {
    vertices = [
      vtx(p0.x, p0.y, bulge),
      vtx(p1.x, p1.y, 0),
      vtx(p2.x, p2.y, -bulge),
      vtx(p3.x, p3.y, 0),
    ];
  }

  // Exact bounding box sampling arcs + endpoints
  const samplePts = vertices.map(v => ({ x: v.x, y: v.y }));
  for (let i = 0; i <= 32; i++) {
    const a = a1 + (angle * i) / 32;
    samplePts.push({ x: rOut * Math.cos(a), y: rOut * Math.sin(a) });
    samplePts.push({ x: rIn * Math.cos(a), y: rIn * Math.sin(a) });
  }
  const bbox = bboxOfPoints(samplePts);
  const netArea = 0.5 * angle * (rOut * rOut - rIn * rIn) + 2 * seamAllowance * slant;
  const chordOuter = 2 * rOut * Math.sin(angle / 2);
  const chordInner = 2 * rIn * Math.sin(angle / 2);
  const extraDimensions = [];
  const extraDimLines = [];
  const extraLabels = [];
  const dimOff = Math.max(18, slant * 0.06);
  if (detailedDimensions) {
    const dSlant = alignedDim(p3, p0, dimOff, -1);
    const dChordOut = alignedDim(p0, p1, dimOff, -1);
    const dChordIn = alignedDim(p3, p2, dimOff, 1);
    if (dSlant) extraDimensions.push(dSlant);
    if (dChordOut) extraDimensions.push(dChordOut);
    if (dChordIn) extraDimensions.push(dChordIn);
  }
  let arcDivisionSummary;
  if (arcDivisions) {
    const tickHalf = Math.max(4, Math.min(14, slant * 0.012));
    for (let k = 1; k < arcDivisions; k++) {
      const a = a1 + (angle * k) / arcDivisions;
      const ca = Math.cos(a), sa = Math.sin(a);
      extraDimLines.push({ start: pt((rOut - tickHalf) * ca, (rOut - tickHalf) * sa), end: pt((rOut + tickHalf) * ca, (rOut + tickHalf) * sa) });
      extraDimLines.push({ start: pt((rIn - tickHalf) * ca, (rIn - tickHalf) * sa), end: pt((rIn + tickHalf) * ca, (rIn + tickHalf) * sa) });
    }
    const da = angle / arcDivisions;
    const qA = { x: rOut * Math.cos(a1), y: rOut * Math.sin(a1) };
    const qB = { x: rOut * Math.cos(a1 + da), y: rOut * Math.sin(a1 + da) };
    const firstDim = alignedDim(qA, qB, dimOff * 0.75, -1);
    if (firstDim) extraDimensions.push(firstDim);
    arcDivisionSummary = {
      divisions: arcDivisions,
      outerSegmentArcLen: round6((rOut * angle) / arcDivisions),
      outerSegmentChord: round6(2 * rOut * Math.sin(da / 2)),
      innerSegmentArcLen: round6((rIn * angle) / arcDivisions),
    };
    extraLabels.push({
      text: `外弧 ${arcDivisions} 等分：每份弧长 ${arcDivisionSummary.outerSegmentArcLen}（弦长 ${arcDivisionSummary.outerSegmentChord}）mm`,
      position: pt(bbox.minX, bbox.maxY + Math.max(8, slant * 0.025)),
      height: round6(Math.max(3.5, Math.min(28, slant * 0.02))),
    });
  }

  const piece = normalizePieceToOrigin({
    name: splitCount > 1 ? `圆锥台分片 (1/${splitCount}，共 ${splitCount} 件)` : '圆锥台展开',
    quantity: splitCount,
    areaMm2: round6(netArea),
    contours: [{ closed: true, vertices }],
    bendLines,
    centerLines: [{ start: pt(0, rIn - slant * 0.08), end: pt(0, rOut + slant * 0.08) }],
    extraDimLines,
    extraDimensions,
    labels: extraLabels,
    bbox,
    metrics: {
      neutralTopDiameter: round6(d1),
      neutralBottomDiameter: round6(d2),
      slantHeight: round6(slant),
      outerRadius: round6(rOut),
      innerRadius: round6(rIn),
      sectorAngleDeg: round6((angle * 180) / Math.PI),
      totalAngleDeg: round6((totalAngle * 180) / Math.PI),
      arcLengthOuter: round6(rOut * angle),
      arcLengthInner: round6(rIn * angle),
      chordOuter: round6(chordOuter),
      chordInner: round6(chordInner),
      ...(arcDivisionSummary ? { arcDivisions: arcDivisionSummary } : {}),
    },
  });
  return { pieces: [piece], summary: { ...piece.metrics, splitCount } };
}

function buildSquareToRoundHalf(rectCorners, startMid, endMid, circlePts, seamAllowance, bendLineDensity) {
  // rectCorners: [C_a, C_b] (2 corners for a half), circlePts: length 2q+1
  const q = (circlePts.length - 1) / 2;
  const [cA, cB] = rectCorners;
  const mStart2d = { x: 0, y: 0 };
  const p0_2d = { x: 0, y: dist3(startMid, circlePts[0]) };
  const cA_2d = triangulateNext(mStart2d, p0_2d, dist3(startMid, cA), dist3(circlePts[0], cA), 1);

  const sparseStep = Math.max(1, Math.round(q / 3));
  const keepBend = stepIdx => bendLineDensity === 'all'
    || stepIdx === 0 || stepIdx === q
    || (bendLineDensity === 'sparse' && stepIdx % sparseStep === 0);

  const topCurve = [p0_2d];
  const bendLines = [{ start: pt(cA_2d.x, cA_2d.y), end: pt(p0_2d.x, p0_2d.y) }];
  let prevP = p0_2d;
  for (let i = 1; i <= q; i++) {
    const nextP = triangulateNext(cA_2d, prevP, dist3(cA, circlePts[i]), dist3(circlePts[i - 1], circlePts[i]), 1);
    topCurve.push(nextP);
    if (keepBend(i)) bendLines.push({ start: pt(cA_2d.x, cA_2d.y), end: pt(nextP.x, nextP.y) });
    prevP = nextP;
  }

  const cB_2d = triangulateNext(cA_2d, prevP, dist3(cA, cB), dist3(circlePts[q], cB), 1);
  bendLines.push({ start: pt(cB_2d.x, cB_2d.y), end: pt(prevP.x, prevP.y) });

  for (let i = q + 1; i <= 2 * q; i++) {
    const nextP = triangulateNext(cB_2d, prevP, dist3(cB, circlePts[i]), dist3(circlePts[i - 1], circlePts[i]), 1);
    topCurve.push(nextP);
    if (keepBend(i - q)) bendLines.push({ start: pt(cB_2d.x, cB_2d.y), end: pt(nextP.x, nextP.y) });
    prevP = nextP;
  }

  const mEnd2d = triangulateNext(cB_2d, prevP, dist3(cB, endMid), dist3(circlePts[2 * q], endMid), 1);
  const polyPts = [mStart2d, ...topCurve, mEnd2d, cB_2d, cA_2d];

  if (seamAllowance > 0) {
    // Expand start edge (mStart2d -> p0_2d) outward (+X) and end edge (prevP -> mEnd2d) outward
    const addSeamEdge = (u, v) => {
      const len = dist2(u, v);
      const nx = (v.y - u.y) / len;
      const ny = -(v.x - u.x) / len;
      return [{ x: u.x + seamAllowance * nx, y: u.y + seamAllowance * ny }, { x: v.x + seamAllowance * nx, y: v.y + seamAllowance * ny }];
    };
    const [s0, s1] = addSeamEdge(mStart2d, p0_2d);
    const [e0, e1] = addSeamEdge(prevP, mEnd2d);
    bendLines.push({ start: pt(mStart2d.x, mStart2d.y), end: pt(p0_2d.x, p0_2d.y) });
    bendLines.push({ start: pt(prevP.x, prevP.y), end: pt(mEnd2d.x, mEnd2d.y) });
    const withSeam = [s0, s1, ...topCurve, e0, e1, mEnd2d, cB_2d, cA_2d, mStart2d];
    return {
      polyPts: withSeam, bendLines, topCurve,
      keyEdges: [[mStart2d, cA_2d], [cA_2d, cB_2d], [cB_2d, mEnd2d], [mStart2d, p0_2d], [cA_2d, p0_2d], [cA_2d, topCurve[q]]],
      arcLen: topCurve.reduce((acc, p, idx) => idx ? acc + dist2(topCurve[idx - 1], p) : 0, 0),
    };
  }

  const arcLen = topCurve.reduce((acc, p, idx) => idx ? acc + dist2(topCurve[idx - 1], p) : 0, 0);
  return {
    polyPts, bendLines, topCurve,
    keyEdges: [[mStart2d, cA_2d], [cA_2d, cB_2d], [cB_2d, mEnd2d], [mStart2d, p0_2d], [cA_2d, p0_2d], [cA_2d, topCurve[q]]],
    arcLen,
  };
}

function buildSquareToRound(spec, { thickness, kFactor, diameterBasis, seamAllowance, segments, bendLineDensity, detailedDimensions, arcDivisions }) {
  const { rectLength, rectWidth, roundDiameter, height, offsetX = 0, offsetY = 0, splitCount = 2 } = spec;
  assertPositive(rectLength, 'rectLength');
  assertPositive(rectWidth, 'rectWidth');
  assertPositive(roundDiameter, 'roundDiameter');
  assertPositive(height, 'height');
  if (!Number.isFinite(offsetX) || !Number.isFinite(offsetY)) throw new Error('unfold.offsetX / offsetY 须为有限数值。');
  if (![1, 2].includes(splitCount)) throw new Error('天圆地方 splitCount 仅支持 1（整片）或 2（对半两片）。');
  const n = Math.max(12, Math.round(segments / 4) * 4);
  const q = n / 4;

  const A = adjustSpan(rectLength, thickness, kFactor, diameterBasis);
  const B = adjustSpan(rectWidth, thickness, kFactor, diameterBasis);
  const D = adjustDiameter(roundDiameter, thickness, kFactor, diameterBasis);
  const r = D / 2;

  const circlePts = Array.from({ length: n + 1 }, (_, i) => {
    const a = (TWO_PI * i) / n;
    return { x: offsetX + r * Math.cos(a), y: offsetY + r * Math.sin(a), z: height };
  });
  const C0 = { x: A / 2, y: B / 2, z: 0 };
  const C1 = { x: -A / 2, y: B / 2, z: 0 };
  const C2 = { x: -A / 2, y: -B / 2, z: 0 };
  const C3 = { x: A / 2, y: -B / 2, z: 0 };
  const M0 = { x: A / 2, y: 0, z: 0 };
  const M1 = { x: 0, y: B / 2, z: 0 };
  const M2 = { x: -A / 2, y: 0, z: 0 };
  const M3 = { x: 0, y: -B / 2, z: 0 };

  // Key true lengths for workshop verification (corner-to-quadrant & side-midpoint-to-circle)
  const cornerTrueLengths = [
    dist3(C0, circlePts[0]), dist3(C0, circlePts[q]),
    dist3(C1, circlePts[q]), dist3(C1, circlePts[2 * q]),
    dist3(C2, circlePts[2 * q]), dist3(C2, circlePts[3 * q]),
    dist3(C3, circlePts[3 * q]), dist3(C3, circlePts[0]),
  ];
  const midEdgeTrueLengths = {
    rightMidToCircle: round6(dist3(M0, circlePts[0])),
    topMidToCircle: round6(dist3(M1, circlePts[q])),
    leftMidToCircle: round6(dist3(M2, circlePts[2 * q])),
    bottomMidToCircle: round6(dist3(M3, circlePts[3 * q])),
  };
  const keyTrueLengths = {
    cornerMin: round6(Math.min(...cornerTrueLengths)),
    cornerMax: round6(Math.max(...cornerTrueLengths)),
    ...midEdgeTrueLengths,
  };

  const symmetric = Math.abs(offsetX) < 1e-6 && Math.abs(offsetY) < 1e-6;
  const pieces = [];

  const decorateSq2rPiece = (res, name, quantity) => {
    const vertices = res.polyPts.map(p => vtx(p.x, p.y));
    const bbox = bboxOfPoints(res.polyPts);
    const span = Math.max(bbox.width, bbox.height, 100);
    const dimOff = Math.max(18, span * 0.035);
    const extraDimensions = [];
    const extraDimLines = [];
    const extraLabels = [];
    if (detailedDimensions && Array.isArray(res.keyEdges)) {
      for (const [idx, [u, v]] of res.keyEdges.entries()) {
        const d = alignedDim(u, v, idx < 4 ? dimOff : dimOff * 0.55, idx === 3 ? -1 : 1);
        if (d) extraDimensions.push(d);
      }
      const arcStart = res.topCurve[0];
      const arcEnd = res.topCurve[res.topCurve.length - 1];
      const chordDim = alignedDim(arcStart, arcEnd, dimOff * 1.1, -1);
      if (chordDim) extraDimensions.push(chordDim);
      extraLabels.push({
        text: `圆弧展开长 ${round6(res.arcLen)} mm（弦长 ${round6(dist2(arcStart, arcEnd))} mm）`,
        position: pt((arcStart.x + arcEnd.x) / 2 - span * 0.14, Math.max(arcStart.y, arcEnd.y) + dimOff * 1.35),
        height: round6(Math.max(3.5, Math.min(24, span * 0.018))),
      });
    }
    let arcDivInfo;
    if (arcDivisions && res.topCurve?.length >= 2) {
      const tickHalf = Math.max(4, Math.min(12, span * 0.008));
      const div = samplePolylineDivisions(res.topCurve, arcDivisions, tickHalf);
      if (div) {
        extraDimLines.push(...div.ticks);
        const firstDim = alignedDim(div.divPts[0], div.divPts[1], dimOff * 0.7, -1);
        if (firstDim) extraDimensions.push(firstDim);
        arcDivInfo = { divisions: arcDivisions, segmentArcLen: div.segmentArcLen, firstChord: div.firstChord };
        extraLabels.push({
          text: `圆弧 ${arcDivisions} 等分：每份弧长 ${div.segmentArcLen}（弦长 ${div.firstChord}）mm，刻度为等分点`,
          position: pt(bbox.minX, bbox.maxY + Math.max(12, span * 0.045)),
          height: round6(Math.max(3.5, Math.min(22, span * 0.017))),
        });
      }
    }
    return normalizePieceToOrigin({
      name,
      quantity,
      areaMm2: round6(polygonArea(res.polyPts)),
      contours: [{ closed: true, vertices }],
      bendLines: res.bendLines,
      centerLines: [],
      extraDimLines,
      extraDimensions,
      labels: extraLabels,
      bbox,
      metrics: {
        neutralRect: `${round6(A)}×${round6(B)}`,
        neutralRoundDiameter: round6(D),
        arcChordSum: round6(res.arcLen),
        segments: n,
        bendLineCount: res.bendLines.length,
        keyTrueLengths,
        ...(arcDivInfo ? { arcDivisions: arcDivInfo } : {}),
      },
    });
  };

  if (splitCount === 2) {
    const h1 = buildSquareToRoundHalf([C0, C1], M0, M2, circlePts.slice(0, 2 * q + 1), seamAllowance, bendLineDensity);
    if (symmetric) {
      pieces.push(decorateSq2rPiece(h1, '天圆地方半片展开 (对称，共 2 件)', 2));
    } else {
      const h2 = buildSquareToRoundHalf([C2, C3], M2, M0, circlePts.slice(2 * q, 4 * q + 1), seamAllowance, bendLineDensity);
      pieces.push(decorateSq2rPiece(h1, '天圆地方前半片 (件 1/2)', 1));
      pieces.push(decorateSq2rPiece(h2, '天圆地方后半片 (件 2/2)', 1));
    }
  } else {
    // Full single-piece unfolding: M0 -> C0 -> C1 -> C2 -> C3 -> M0
    const sparseStep = Math.max(1, Math.round(q / 3));
    const keepBend = stepIdx => bendLineDensity === 'all'
      || stepIdx === 0 || stepIdx === q
      || (bendLineDensity === 'sparse' && stepIdx % sparseStep === 0);
    const mStart2d = { x: 0, y: 0 };
    const p0_2d = { x: 0, y: dist3(M0, circlePts[0]) };
    const c0_2d = triangulateNext(mStart2d, p0_2d, dist3(M0, C0), dist3(circlePts[0], C0), 1);
    const topCurve = [p0_2d];
    const bendLines = [{ start: pt(c0_2d.x, c0_2d.y), end: pt(p0_2d.x, p0_2d.y) }];
    const corners = [C0, C1, C2, C3];
    const corners2d = [c0_2d];
    let prevP = p0_2d;
    for (let quad = 0; quad < 4; quad++) {
      const c3d = corners[quad];
      const c2d = corners2d[quad];
      for (let step = 1; step <= q; step++) {
        const idx = quad * q + step;
        const nextP = triangulateNext(c2d, prevP, dist3(c3d, circlePts[idx]), dist3(circlePts[idx - 1], circlePts[idx]), 1);
        topCurve.push(nextP);
        if (keepBend(step)) bendLines.push({ start: pt(c2d.x, c2d.y), end: pt(nextP.x, nextP.y) });
        prevP = nextP;
      }
      if (quad < 3) {
        const nextC3d = corners[quad + 1];
        const nextC2d = triangulateNext(c2d, prevP, dist3(c3d, nextC3d), dist3(circlePts[(quad + 1) * q], nextC3d), 1);
        corners2d.push(nextC2d);
        bendLines.push({ start: pt(nextC2d.x, nextC2d.y), end: pt(prevP.x, prevP.y) });
      }
    }
    const mEnd2d = triangulateNext(corners2d[3], prevP, dist3(C3, M0), dist3(circlePts[n], M0), 1);
    const polyPts = [mStart2d, ...topCurve, mEnd2d, ...[...corners2d].reverse()];
    const arcLen = topCurve.reduce((acc, p, idx) => idx ? acc + dist2(topCurve[idx - 1], p) : 0, 0);
    const fullRes = {
      polyPts, bendLines, topCurve, arcLen,
      keyEdges: [
        [mStart2d, corners2d[0]], [corners2d[0], corners2d[1]], [corners2d[1], corners2d[2]],
        [corners2d[2], corners2d[3]], [corners2d[3], mEnd2d], [mStart2d, p0_2d],
        [corners2d[0], p0_2d], [corners2d[0], topCurve[q]],
      ],
    };
    pieces.push(decorateSq2rPiece(fullRes, '天圆地方整片展开 (共 1 件)', 1));
  }

  return {
    pieces,
    summary: {
      neutralRectLength: round6(A),
      neutralRectWidth: round6(B),
      neutralRoundDiameter: round6(D),
      height: round6(height),
      offsetX: round6(offsetX),
      offsetY: round6(offsetY),
      splitCount,
      segments: n,
      bendLineDensity,
      keyTrueLengths,
    },
  };
}

function buildMiterElbow(spec, { thickness, kFactor, diameterBasis, seamAllowance, segments }) {
  const { diameter, bendRadius, bendAngleDeg = 90, sections = 3 } = spec;
  assertPositive(diameter, 'diameter');
  assertPositive(bendRadius, 'bendRadius');
  if (typeof bendAngleDeg !== 'number' || !Number.isFinite(bendAngleDeg) || bendAngleDeg <= 0 || bendAngleDeg > 180) {
    throw new Error('unfold.bendAngleDeg 须在 (0, 180] 度范围内。');
  }
  if (!Number.isInteger(sections) || sections < 2 || sections > 12) {
    throw new Error('unfold.sections 须为 2 到 12 的整数。');
  }
  const D = adjustDiameter(diameter, thickness, kFactor, diameterBasis);
  const r = D / 2;
  if (bendRadius <= r) throw new Error('弯头弯曲半径 bendRadius 必须大于管子中性层半径。');
  const alpha = ((bendAngleDeg * Math.PI) / 180) / (2 * (sections - 1));
  const tanA = Math.tan(alpha);
  const circ = Math.PI * D;
  const n = Math.max(16, segments);

  const makeEndPiece = () => {
    const pts = [];
    const bendLines = [];
    for (let i = 0; i <= n; i++) {
      const theta = (TWO_PI * i) / n;
      const x = seamAllowance + (circ * i) / n;
      const y = (bendRadius - r * Math.cos(theta)) * tanA;
      pts.push({ x, y });
      if (i > 0 && i < n && i % Math.max(1, Math.round(n / 12)) === 0) {
        bendLines.push({ start: pt(x, 0), end: pt(x, y) });
      }
    }
    const hSeam = (bendRadius - r) * tanA;
    const polyPts = seamAllowance > 0
      ? [{ x: 0, y: 0 }, { x: 0, y: hSeam }, ...pts, { x: circ + 2 * seamAllowance, y: hSeam }, { x: circ + 2 * seamAllowance, y: 0 }]
      : [{ x: 0, y: 0 }, ...pts, { x: circ, y: 0 }];
    if (seamAllowance > 0) {
      bendLines.push({ start: pt(seamAllowance, 0), end: pt(seamAllowance, hSeam) });
      bendLines.push({ start: pt(circ + seamAllowance, 0), end: pt(circ + seamAllowance, hSeam) });
    }
    const bbox = bboxOfPoints(polyPts);
    return normalizePieceToOrigin({
      name: '虾米弯头端节 (共 2 件)',
      quantity: 2,
      areaMm2: round6(polygonArea(polyPts)),
      contours: [{ closed: true, vertices: polyPts.map(p => vtx(p.x, p.y)) }],
      bendLines,
      centerLines: [{ start: pt(seamAllowance + circ / 2, -bbox.height * 0.05), end: pt(seamAllowance + circ / 2, bbox.height * 1.05) }],
      labels: [],
      bbox,
      metrics: {
        minHeight: round6((bendRadius - r) * tanA),
        maxHeight: round6((bendRadius + r) * tanA),
        circumference: round6(circ),
      },
    });
  };

  const pieces = [makeEndPiece()];
  if (sections >= 3) {
    const maxHalf = (bendRadius + r) * tanA;
    const topPts = [];
    const botPts = [];
    const bendLines = [];
    for (let i = 0; i <= n; i++) {
      const theta = (TWO_PI * i) / n;
      const x = seamAllowance + (circ * i) / n;
      const half = (bendRadius - r * Math.cos(theta)) * tanA;
      topPts.push({ x, y: maxHalf + half });
      botPts.push({ x, y: maxHalf - half });
      if (i > 0 && i < n && i % Math.max(1, Math.round(n / 12)) === 0) {
        bendLines.push({ start: pt(x, maxHalf - half), end: pt(x, maxHalf + half) });
      }
    }
    const hSeam = (bendRadius - r) * tanA;
    const polyPts = seamAllowance > 0
      ? [
          { x: 0, y: maxHalf - hSeam }, { x: 0, y: maxHalf + hSeam },
          ...topPts,
          { x: circ + 2 * seamAllowance, y: maxHalf + hSeam }, { x: circ + 2 * seamAllowance, y: maxHalf - hSeam },
          ...[...botPts].reverse(),
        ]
      : [...topPts, ...[...botPts].reverse()];
    if (seamAllowance > 0) {
      bendLines.push({ start: pt(seamAllowance, maxHalf - hSeam), end: pt(seamAllowance, maxHalf + hSeam) });
      bendLines.push({ start: pt(circ + seamAllowance, maxHalf - hSeam), end: pt(circ + seamAllowance, maxHalf + hSeam) });
    }
    const bbox = bboxOfPoints(polyPts);
    pieces.push(normalizePieceToOrigin({
      name: `虾米弯头中节 (共 ${sections - 2} 件)`,
      quantity: sections - 2,
      areaMm2: round6(polygonArea(polyPts)),
      contours: [{ closed: true, vertices: polyPts.map(p => vtx(p.x, p.y)) }],
      bendLines,
      centerLines: [{ start: pt(-circ * 0.03, maxHalf), end: pt(circ + 2 * seamAllowance + circ * 0.03, maxHalf) }],
      labels: [],
      bbox,
      metrics: {
        minHeight: round6(2 * (bendRadius - r) * tanA),
        maxHeight: round6(2 * (bendRadius + r) * tanA),
        circumference: round6(circ),
      },
    }));
  }

  return {
    pieces,
    summary: {
      neutralDiameter: round6(D),
      bendRadius: round6(bendRadius),
      bendAngleDeg: round6(bendAngleDeg),
      sections,
      miterAngleDeg: round6((alpha * 180) / Math.PI),
      circumference: round6(circ),
    },
  };
}

function buildTeeBranch(spec, { thickness, kFactor, diameterBasis, seamAllowance, segments }) {
  const { mainDiameter, branchDiameter, branchHeight } = spec;
  assertPositive(mainDiameter, 'mainDiameter');
  assertPositive(branchDiameter, 'branchDiameter');
  assertPositive(branchHeight, 'branchHeight');
  const Dm = adjustDiameter(mainDiameter, thickness, kFactor, diameterBasis);
  const Db = adjustDiameter(branchDiameter, thickness, kFactor, diameterBasis);
  const Rm = Dm / 2;
  const rb = Db / 2;
  if (rb > Rm + 1e-6) throw new Error('支管直径 branchDiameter 不能大于主管直径 mainDiameter。');
  if (branchHeight <= Rm) throw new Error('支管中心高度 branchHeight 须大于主管半径。');

  const n = Math.max(24, segments);
  const circ = Math.PI * Db;
  const minSaddle = Math.sqrt(Math.max(0, Rm * Rm - rb * rb));
  const yTop = branchHeight - minSaddle;

  // Piece 1: branch flat pattern
  const curvePts = [];
  const bendLines = [];
  for (let i = 0; i <= n; i++) {
    const theta = (TWO_PI * i) / n;
    const x = seamAllowance + (circ * i) / n;
    const saddle = Math.sqrt(Math.max(0, Rm * Rm - Math.pow(rb * Math.sin(theta), 2)));
    const y = saddle - minSaddle;
    curvePts.push({ x, y });
    if (i > 0 && i < n && i % Math.max(1, Math.round(n / 12)) === 0) {
      bendLines.push({ start: pt(x, y), end: pt(x, yTop) });
    }
  }
  const ySeam = Rm - minSaddle;
  const branchPoly = seamAllowance > 0
    ? [
        { x: 0, y: yTop }, { x: 0, y: ySeam },
        ...curvePts,
        { x: circ + 2 * seamAllowance, y: ySeam }, { x: circ + 2 * seamAllowance, y: yTop },
      ]
    : [{ x: 0, y: yTop }, ...curvePts, { x: circ, y: yTop }];
  if (seamAllowance > 0) {
    bendLines.push({ start: pt(seamAllowance, ySeam), end: pt(seamAllowance, yTop) });
    bendLines.push({ start: pt(circ + seamAllowance, ySeam), end: pt(circ + seamAllowance, yTop) });
  }
  const branchBbox = bboxOfPoints(branchPoly);
  const branchPiece = normalizePieceToOrigin({
    name: '三通支管展开 (共 1 件)',
    quantity: 1,
    areaMm2: round6(polygonArea(branchPoly)),
    contours: [{ closed: true, vertices: branchPoly.map(p => vtx(p.x, p.y)) }],
    bendLines,
    centerLines: [{ start: pt(seamAllowance + circ / 2, -branchBbox.height * 0.05), end: pt(seamAllowance + circ / 2, yTop + branchBbox.height * 0.05) }],
    labels: [],
    bbox: branchBbox,
    metrics: {
      branchCircumference: round6(circ),
      minWallHeight: round6(branchHeight - Rm),
      maxWallHeight: round6(branchHeight - minSaddle),
    },
  });

  // Piece 2: main pipe cutout opening template
  const holePts = [];
  for (let i = 0; i < n; i++) {
    const theta = (TWO_PI * i) / n;
    const x = rb * Math.cos(theta);
    const ratio = Math.max(-1, Math.min(1, (rb * Math.sin(theta)) / Rm));
    const y = Rm * Math.asin(ratio);
    holePts.push({ x, y });
  }
  const holeBbox = bboxOfPoints(holePts);
  const holePiece = normalizePieceToOrigin({
    name: '主管开孔样板 (共 1 件)',
    quantity: 1,
    areaMm2: round6(polygonArea(holePts)),
    contours: [{ closed: true, vertices: holePts.map(p => vtx(p.x, p.y)) }],
    bendLines: [],
    centerLines: [
      { start: pt(holeBbox.minX - holeBbox.width * 0.1, 0), end: pt(holeBbox.maxX + holeBbox.width * 0.1, 0) },
      { start: pt(0, holeBbox.minY - holeBbox.height * 0.1), end: pt(0, holeBbox.maxY + holeBbox.height * 0.1) },
    ],
    labels: [],
    bbox: holeBbox,
    metrics: {
      openingAxialLength: round6(holeBbox.width),
      openingArcWidth: round6(holeBbox.height),
    },
  });

  return {
    pieces: [branchPiece, holePiece],
    summary: {
      neutralMainDiameter: round6(Dm),
      neutralBranchDiameter: round6(Db),
      branchHeight: round6(branchHeight),
      branchCircumference: round6(circ),
      openingAxialLength: round6(holeBbox.width),
      openingArcWidth: round6(holeBbox.height),
    },
  };
}

function buildTaperedTee(spec, { thickness, kFactor, diameterBasis, seamAllowance, seamAt = 'shortest', seamAngleDeg, segments, detailedDimensions, arcDivisions }) {
  const {
    mainStartDiameter,
    mainEndDiameter = mainStartDiameter,
    mainLength,
    branchDiameter,
    branchAngleDeg = 45,
    branchOffset,
    branchOffsetRef = 'axis',
    branchLength,
  } = spec;
  assertPositive(mainStartDiameter, 'mainStartDiameter');
  assertPositive(mainEndDiameter, 'mainEndDiameter');
  assertPositive(mainLength, 'mainLength');
  assertPositive(branchDiameter, 'branchDiameter');
  assertPositive(branchLength, 'branchLength');
  if (typeof branchAngleDeg !== 'number' || !Number.isFinite(branchAngleDeg) || branchAngleDeg <= 5 || branchAngleDeg >= 175) {
    throw new Error('unfold.branchAngleDeg 须在 (5, 175) 度范围内（如 30、45、60、90）。');
  }
  if (!['axis', 'wall'].includes(branchOffsetRef)) {
    throw new Error('unfold.branchOffsetRef 须为 axis（两管轴线交点，默认）或 wall（支管轴线与主管外壁交点）。');
  }
  const rawOffset = branchOffset ?? (mainLength / 2);
  if (typeof rawOffset !== 'number' || !Number.isFinite(rawOffset)) {
    throw new Error('unfold.branchOffset 须为有限数值（允许 0 或负值以支持浅角斜支管）。');
  }

  const dStart = adjustDiameter(mainStartDiameter, thickness, kFactor, diameterBasis);
  const dEnd = adjustDiameter(mainEndDiameter, thickness, kFactor, diameterBasis);
  const dBranch = adjustDiameter(branchDiameter, thickness, kFactor, diameterBasis);
  const rStart = dStart / 2;
  const rEnd = dEnd / 2;
  const rb = dBranch / 2;
  const kSlope = (rEnd - rStart) / mainLength;
  const alpha = (branchAngleDeg * Math.PI) / 180;
  const cA = Math.cos(alpha);
  const sA = Math.sin(alpha);
  const n = Math.max(24, segments);

  // Convert wall-intersection datum to axis-intersection datum when branchOffsetRef === 'wall'
  let x0 = rawOffset;
  let effectiveBranchLength = branchLength;
  if (branchOffsetRef === 'wall') {
    const rWall = rStart + kSlope * rawOffset;
    if (rWall <= 1e-6) throw new Error('branchOffsetRef="wall" 指定位置处主管半径无效。');
    x0 = rawOffset - (rWall * cA) / sA;
    effectiveBranchLength = branchLength + rWall / sA;
  }

  // Solve branch-cylinder vs main-cone intersection analytically for each angle phi in [0, 2π]
  const inter3d = [];
  const sVals = [];
  for (let i = 0; i <= n; i++) {
    const phi = (TWO_PI * i) / n;
    const cP = Math.cos(phi);
    const sP = Math.sin(phi);
    const px = x0 - rb * sA * cP;
    const py = rb * sP;
    const pz = rb * cA * cP;
    const rAtPx = rStart + kSlope * px;
    const m = kSlope * cA;
    const qa = sA * sA - m * m;
    const qb = 2 * (pz * sA - rAtPx * m);
    const qc = py * py + pz * pz - rAtPx * rAtPx;
    let s;
    if (Math.abs(qa) > 1e-9) {
      const disc = qb * qb - 4 * qa * qc;
      if (disc < -1e-6) {
        throw new Error('支管直径过大或夹角过小，支管与主管无法完全相贯。');
      }
      const root = Math.sqrt(Math.max(0, disc));
      const s1 = (-qb + root) / (2 * qa);
      const s2 = (-qb - root) / (2 * qa);
      // Pick intersection on +Z side (z > 0) with valid positive cone radius
      const z1 = pz + s1 * sA;
      const z2 = pz + s2 * sA;
      s = z1 >= z2 ? s1 : s2;
    } else {
      if (Math.abs(qb) < 1e-9) throw new Error('支管母线与主管锥面平行，无唯一相贯线。');
      s = -qc / qb;
    }
    const x = px + s * cA;
    const y = py;
    const z = pz + s * sA;
    const rx = rStart + kSlope * x;
    inter3d.push({ x, y, z, rx, s, phi });
    sVals.push(s);
  }

  // Evaluate global bounds across the entire 0..2π intersection curve before reporting errors
  const minX = Math.min(...inter3d.map(p => p.x));
  const maxX = Math.max(...inter3d.map(p => p.x));
  const minRx = Math.min(...inter3d.map(p => p.rx));
  const minS = Math.min(...sVals);
  const maxS = Math.max(...sVals);
  const violations = [];
  if (minRx <= 1e-6) {
    violations.push(`相贯线处主管锥面已缩至零半径（minR=${round6(minRx)}），请增大 mainEndDiameter 或将 branchOffset 向大端移动`);
  }
  if (minX < -1e-3) {
    const overA = round6(-minX);
    violations.push(`相贯线 X 范围 [${round6(minX)}, ${round6(maxX)}] 超出起始端(A端) ${overA} mm（建议将 branchOffset 向 B 端增大至 >= ${Math.ceil(x0 + overA)} mm）`);
  }
  if (maxX > mainLength + 1e-3) {
    const overB = round6(maxX - mainLength);
    violations.push(`相贯线 X 范围 [${round6(minX)}, ${round6(maxX)}] 超出终止端(B端) ${overB} mm（建议将 mainLength 增至 >= ${Math.ceil(maxX)} mm，或将 branchOffset 向 A 端减小至 <= ${Math.floor(rawOffset - overB)} mm；若图纸标的是外壁交点，请传 branchOffsetRef:"wall"）`);
  }
  if (effectiveBranchLength <= maxS + 1e-3) {
    const reqLen = branchOffsetRef === 'wall' ? Math.ceil(maxS - (effectiveBranchLength - branchLength) + 5) : Math.ceil(maxS + 5);
    violations.push(`支管长度 branchLength=${branchLength} 小于相贯线全局最大轴向距离 ${round6(maxS)} mm（建议 branchLength >= ${reqLen} mm）`);
  }
  if (violations.length) {
    throw new Error(`渐缩/斜三通几何校验未通过（全局相贯 X=[${round6(minX)}, ${round6(maxX)}], 支管轴向距离 S=[${round6(minS)}, ${round6(maxS)}]）：${violations.join('；')}。`);
  }
  const marginWarnings = [];
  const marginA = round6(minX);
  const marginB = round6(mainLength - maxX);
  const marginBranch = round6(effectiveBranchLength - maxS);
  if (marginA < 5 || marginB < 5 || marginBranch < 5) {
    marginWarnings.push(`相贯线接近管端边界（距A端 ${marginA} mm、距B端 ${marginB} mm、支管余量 ${marginBranch} mm），建议复核法兰厚度与交点位置。`);
  }

  // Piece 1: Branch pipe flat pattern (straight pipe end at bottom y=0, saddle curve at top y=wallHeight)
  const circB = Math.PI * dBranch;
  const wallHeights = inter3d.slice(0, n).map(p => effectiveBranchLength - p.s);
  const minH = Math.min(...wallHeights);
  const maxH = Math.max(...wallHeights);
  let seamIdx = 0;
  if (seamAngleDeg !== undefined) {
    seamIdx = Math.round((((seamAngleDeg % 360) + 360) % 360) / 360 * n) % n;
  } else if (seamAt === 'longest') {
    seamIdx = wallHeights.indexOf(maxH);
  } else {
    seamIdx = wallHeights.indexOf(minH);
  }
  const rotatedH = Array.from({ length: n + 1 }, (_, k) => wallHeights[(seamIdx + k) % n]);
  const hSeam = rotatedH[0];
  const branchCurve = [];
  const branchBendLines = [];
  for (let i = 0; i <= n; i++) {
    const x = seamAllowance + (circB * i) / n;
    const y = rotatedH[i];
    branchCurve.push({ x, y });
    if (i > 0 && i < n && i % Math.max(1, Math.round(n / 12)) === 0) {
      branchBendLines.push({ start: pt(x, 0), end: pt(x, y) });
    }
  }
  const curveReversed = [...branchCurve].reverse();
  const branchPoly = seamAllowance > 0
    ? [
        { x: 0, y: 0 }, { x: circB + 2 * seamAllowance, y: 0 },
        { x: circB + 2 * seamAllowance, y: hSeam },
        ...curveReversed,
        { x: 0, y: hSeam },
      ]
    : [{ x: 0, y: 0 }, { x: circB, y: 0 }, ...curveReversed];
  if (seamAllowance > 0) {
    branchBendLines.push({ start: pt(seamAllowance, 0), end: pt(seamAllowance, hSeam) });
    branchBendLines.push({ start: pt(circB + seamAllowance, 0), end: pt(circB + seamAllowance, hSeam) });
  }
  const branchBbox = bboxOfPoints(branchPoly);
  const branchExtraDimLines = [];
  const branchExtraDims = [];
  const labelH = round6(Math.max(3.5, Math.min(20, circB * 0.018)));
  const seamDesc = seamAngleDeg !== undefined ? `${round6(seamAngleDeg)}°` : (seamAt === 'longest' ? '最长母线' : '最短母线');
  const branchExtraLabels = [
    {
      text: `合缝(${seamDesc}) L=${round6(hSeam)} | 母线范围 ${round6(minH)}~${round6(maxH)} mm`,
      position: pt(branchBbox.minX, branchBbox.minY - labelH * 1.6),
      height: labelH,
    },
  ];
  if (arcDivisions) {
    const div = samplePolylineDivisions(branchCurve, arcDivisions, Math.max(4, Math.min(12, circB * 0.008)));
    if (div) {
      branchExtraDimLines.push(...div.ticks);
      const firstDim = alignedDim(div.divPts[0], div.divPts[1], Math.max(16, circB * 0.03), 1);
      if (firstDim) branchExtraDims.push(firstDim);
      branchExtraLabels.push({
        text: `相贯曲线 ${arcDivisions} 等分：每份弧长 ${div.segmentArcLen}（弦长 ${div.firstChord}）mm`,
        position: pt(branchBbox.minX, branchBbox.maxY + Math.max(12, branchBbox.height * 0.04)),
        height: labelH,
      });
    }
  }
  const branchPiece = normalizePieceToOrigin({
    name: `斜支管展开 (${branchAngleDeg}°，合缝=${seamDesc}，共 1 件)`,
    quantity: 1,
    areaMm2: round6(polygonArea(branchPoly)),
    contours: [{ closed: true, vertices: branchPoly.map(p => vtx(p.x, p.y)) }],
    bendLines: branchBendLines,
    centerLines: [{ start: pt(seamAllowance + circB / 2, -branchBbox.height * 0.05), end: pt(seamAllowance + circB / 2, maxH + branchBbox.height * 0.05) }],
    extraDimLines: branchExtraDimLines,
    extraDimensions: branchExtraDims,
    labels: branchExtraLabels,
    bbox: branchBbox,
    metrics: {
      branchCircumference: round6(circB),
      seamAt: seamAngleDeg !== undefined ? `angle:${round6(seamAngleDeg)}` : seamAt,
      seamLength: round6(hSeam),
      minWallHeight: round6(minH),
      maxWallHeight: round6(maxH),
      branchAngleDeg: round6(branchAngleDeg),
    },
  });

  // Piece 2: Main pipe flat pattern with exact mapped cutout hole
  const dr = Math.abs(rStart - rEnd);
  let mainPiece;
  let mainOpeningBox;
  if (dr < 1e-6) {
    // Cylindrical oblique tee
    const circM = Math.PI * dStart;
    const halfC = circM / 2;
    const holePts = inter3d.slice(0, n).map(p => {
      const psi = Math.atan2(p.y, p.z);
      return { x: p.x, y: halfC + rStart * psi };
    });
    mainOpeningBox = bboxOfPoints(holePts);
    const outerVerts = [vtx(0, 0), vtx(mainLength, 0), vtx(mainLength, circM), vtx(0, circM)];
    const holeVerts = holePts.map(p => vtx(p.x, p.y));
    const mainBbox = { minX: 0, minY: 0, maxX: mainLength, maxY: circM, width: mainLength, height: circM };
    const holeArea = polygonArea(holePts);
    mainPiece = normalizePieceToOrigin({
      name: '主管展开 (含斜三通相贯开孔，共 1 件)',
      quantity: 1,
      areaMm2: round6(Math.max(0, mainLength * circM - holeArea)),
      contours: [{ closed: true, vertices: outerVerts }, { closed: true, vertices: holeVerts }],
      bendLines: [],
      centerLines: [{ start: pt(-mainLength * 0.03, halfC), end: pt(mainLength * 1.03, halfC) }],
      extraDimensions: detailedDimensions ? [
        alignedDim({ x: mainOpeningBox.minX, y: mainOpeningBox.minY }, { x: mainOpeningBox.maxX, y: mainOpeningBox.minY }, 18, -1),
      ].filter(Boolean) : [],
      labels: [],
      bbox: mainBbox,
      metrics: {
        mainCircumference: round6(circM),
        openingWidthMm: round6(mainOpeningBox.width),
        openingHeightMm: round6(mainOpeningBox.height),
        openingAreaMm2: round6(holeArea),
      },
    });
  } else {
    // Conical tapered main pipe + mapped cutout hole (ρ = R(x)/sinβ, θ = π/2 - ψ·sinβ)
    const slant = Math.hypot(dr, mainLength);
    const sinBeta = dr / slant;
    const rBig = Math.max(rStart, rEnd);
    const rSmall = Math.min(rStart, rEnd);
    const rOut = rBig / sinBeta;
    const rIn = rSmall / sinBeta;
    const totalAngle = TWO_PI * sinBeta;
    const a1 = Math.PI / 2 - totalAngle / 2;
    const a2 = Math.PI / 2 + totalAngle / 2;
    const bulge = Math.tan(totalAngle / 4);
    const p0 = { x: rOut * Math.cos(a1), y: rOut * Math.sin(a1) };
    const p1 = { x: rOut * Math.cos(a2), y: rOut * Math.sin(a2) };
    const p2 = { x: rIn * Math.cos(a2), y: rIn * Math.sin(a2) };
    const p3 = { x: rIn * Math.cos(a1), y: rIn * Math.sin(a1) };
    const outerVerts = [vtx(p0.x, p0.y, bulge), vtx(p1.x, p1.y, 0), vtx(p2.x, p2.y, -bulge), vtx(p3.x, p3.y, 0)];

    const holePts = inter3d.slice(0, n).map(p => {
      const rho = p.rx / sinBeta;
      const psi = Math.atan2(p.y, p.z);
      const thetaMap = Math.PI / 2 - psi * sinBeta;
      return { x: rho * Math.cos(thetaMap), y: rho * Math.sin(thetaMap) };
    });
    mainOpeningBox = bboxOfPoints(holePts);
    const holeVerts = holePts.map(p => vtx(p.x, p.y));
    const samplePts = [...outerVerts, ...holePts];
    for (let i = 0; i <= 32; i++) {
      const a = a1 + (totalAngle * i) / 32;
      samplePts.push({ x: rOut * Math.cos(a), y: rOut * Math.sin(a) });
      samplePts.push({ x: rIn * Math.cos(a), y: rIn * Math.sin(a) });
    }
    const mainBbox = bboxOfPoints(samplePts);
    const holeArea = polygonArea(holePts);
    const sectorArea = 0.5 * totalAngle * (rOut * rOut - rIn * rIn);
    const mainExtraDims = detailedDimensions ? [
      alignedDim(p3, p0, Math.max(18, slant * 0.06), -1),
      alignedDim(p0, p1, Math.max(18, slant * 0.06), -1),
    ].filter(Boolean) : [];
    mainPiece = normalizePieceToOrigin({
      name: '渐缩主管展开 (含相贯开孔，共 1 件)',
      quantity: 1,
      areaMm2: round6(Math.max(0, sectorArea - holeArea)),
      contours: [{ closed: true, vertices: outerVerts }, { closed: true, vertices: holeVerts }],
      bendLines: [],
      centerLines: [{ start: pt(0, rIn - slant * 0.08), end: pt(0, rOut + slant * 0.08) }],
      extraDimensions: mainExtraDims,
      labels: [],
      bbox: mainBbox,
      metrics: {
        slantHeight: round6(slant),
        outerRadius: round6(rOut),
        innerRadius: round6(rIn),
        sectorAngleDeg: round6((totalAngle * 180) / Math.PI),
        openingWidthMm: round6(mainOpeningBox.width),
        openingHeightMm: round6(mainOpeningBox.height),
        openingAreaMm2: round6(holeArea),
      },
    });
  }

  return {
    pieces: [branchPiece, mainPiece],
    summary: {
      neutralMainStartDiameter: round6(dStart),
      neutralMainEndDiameter: round6(dEnd),
      mainLength: round6(mainLength),
      neutralBranchDiameter: round6(dBranch),
      branchAngleDeg: round6(branchAngleDeg),
      branchOffset: round6(rawOffset),
      branchOffsetRef,
      axisIntersectionX: round6(x0),
      branchLength: round6(branchLength),
      intersectionXRange: [round6(minX), round6(maxX)],
      branchAxialRange: [round6(minS), round6(maxS)],
      openingWidthMm: round6(mainOpeningBox.width),
      openingHeightMm: round6(mainOpeningBox.height),
      ...(marginWarnings.length ? { warnings: marginWarnings } : {}),
    },
  };
}

function buildBendProfile(spec, { thickness, kFactor, detailedDimensions }) {
  const { flanges, anglesDeg, width, bendRadius = thickness } = spec;
  if (!Array.isArray(flanges) || flanges.length < 2 || flanges.length > 20) {
    throw new Error('unfold.flanges 须为 2 到 20 个正数外尺寸的数组。');
  }
  flanges.forEach((f, idx) => assertPositive(f, `flanges[${idx}]`));
  assertPositive(width, 'width');
  assertPositive(thickness, 'thickness');
  assertPositive(bendRadius, 'bendRadius');
  const bendCount = flanges.length - 1;
  const angles = anglesDeg ?? Array(bendCount).fill(90);
  if (!Array.isArray(angles) || angles.length !== bendCount) {
    throw new Error(`unfold.anglesDeg 长度须为 ${bendCount}（flanges.length - 1）。`);
  }
  angles.forEach((a, idx) => {
    if (typeof a !== 'number' || !Number.isFinite(a) || a === 0 || Math.abs(a) >= 180) {
      throw new Error(`unfold.anglesDeg[${idx}] 须在 (-180, 180) 且非 0。`);
    }
  });

  const ossbs = angles.map(deg => Math.tan((Math.abs(deg) * Math.PI) / 360) * (bendRadius + thickness));
  const bas = angles.map(deg => ((Math.abs(deg) * Math.PI) / 180) * (bendRadius + kFactor * thickness));
  const flatSegments = flanges.map((f, i) => {
    const subLeft = i > 0 ? ossbs[i - 1] : 0;
    const subRight = i < bendCount ? ossbs[i] : 0;
    const rem = f - subLeft - subRight;
    if (rem < -1e-6) {
      throw new Error(`第 ${i + 1} 段折弯边长 ${f} 小于两侧折弯回退量之和 ${round6(subLeft + subRight)}。`);
    }
    return Math.max(0, rem);
  });

  const bendPositions = [];
  let cursor = flatSegments[0];
  for (let i = 0; i < bendCount; i++) {
    bendPositions.push({
      index: i + 1,
      x: round6(cursor + bas[i] / 2),
      angleDeg: angles[i],
      bendAllowance: round6(bas[i]),
      bendDeduction: round6(2 * ossbs[i] - bas[i]),
    });
    cursor += bas[i] + flatSegments[i + 1];
  }
  const flatLength = round6(cursor);

  const vertices = [vtx(0, 0), vtx(flatLength, 0), vtx(flatLength, width), vtx(0, width)];
  const bendLines = bendPositions.map(b => ({ start: pt(b.x, 0), end: pt(b.x, width) }));
  const textH = Math.max(2.5, Math.min(8, width * 0.04));
  const labels = bendPositions.map(b => ({
    text: `B${b.index} ${b.angleDeg > 0 ? '上折' : '下折'}${Math.abs(b.angleDeg)}°`,
    position: pt(b.x + textH * 0.4, width * 0.5),
    height: round6(textH),
    rotation: Math.PI / 2,
  }));

  const extraDimensions = detailedDimensions
    ? bendPositions.map((b, idx) => ({
        layer: 'DIM',
        definition: {
          kind: 'rotated',
          first: pt(0, width),
          second: pt(b.x, width),
          linePoint: pt(b.x / 2, width + 14 + idx * 12),
        },
        rotation: 0,
        expectedMeasurement: b.x,
      }))
    : [];

  const piece = normalizePieceToOrigin({
    name: `折弯件展开 (${bendCount} 道折弯，共 1 件)`,
    quantity: 1,
    areaMm2: round6(flatLength * width),
    contours: [{ closed: true, vertices }],
    bendLines,
    centerLines: [],
    extraDimensions,
    labels,
    bbox: { minX: 0, minY: 0, maxX: flatLength, maxY: width, width: flatLength, height: width },
    metrics: {
      flatLength,
      width: round6(width),
      bendRadius: round6(bendRadius),
      bends: bendPositions,
    },
  });

  return {
    pieces: [piece],
    summary: {
      flatLength,
      width: round6(width),
      thickness: round6(thickness),
      bendRadius: round6(bendRadius),
      kFactor: round6(kFactor),
      bends: bendPositions,
    },
  };
}

function buildFlangeRing(spec, opts) {
  const {
    outerDiameter,
    innerDiameter = 0,
    boltCircleDiameter,
    boltCount,
    boltDiameter,
    boltStartAngleDeg,
    quantity = 1,
  } = spec;
  assertPositive(outerDiameter, 'outerDiameter');
  assertNonNegative(innerDiameter, 'innerDiameter');
  if (innerDiameter >= outerDiameter) {
    throw new Error('unfold.innerDiameter 须小于 outerDiameter。');
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) {
    throw new Error('unfold.quantity 须为 1 到 1000 的整数。');
  }
  const hasBolts = boltCircleDiameter !== undefined || boltCount !== undefined || boltDiameter !== undefined;
  if (hasBolts) {
    assertPositive(boltCircleDiameter, 'boltCircleDiameter');
    assertPositive(boltDiameter, 'boltDiameter');
    if (!Number.isInteger(boltCount) || boltCount < 1 || boltCount > 120) {
      throw new Error('unfold.boltCount 须为 1 到 120 的整数。');
    }
    if (boltCircleDiameter - boltDiameter <= innerDiameter || boltCircleDiameter + boltDiameter >= outerDiameter) {
      throw new Error('法兰螺栓孔分布圆与孔径超出环面范围（须满足 innerDiameter < BCD ± boltDiameter < outerDiameter）。');
    }
  }
  const rOut = outerDiameter / 2;
  const rIn = innerDiameter / 2;
  const cx = rOut;
  const cy = rOut;
  const circles = [{ layer: 'CUT_OUTER', center: pt(cx, cy), radius: round6(rOut) }];
  if (rIn > 0) circles.push({ layer: 'CUT_OUTER', center: pt(cx, cy), radius: round6(rIn) });
  let boltHoleArea = 0;
  if (hasBolts) {
    const rBcd = boltCircleDiameter / 2;
    const rBolt = boltDiameter / 2;
    const startDeg = boltStartAngleDeg !== undefined ? boltStartAngleDeg : 180 / boltCount;
    circles.push({ layer: 'CENTER', center: pt(cx, cy), radius: round6(rBcd) });
    for (let i = 0; i < boltCount; i++) {
      const ang = ((startDeg + (360 * i) / boltCount) * Math.PI) / 180;
      circles.push({
        layer: 'CUT_OUTER',
        center: pt(cx + rBcd * Math.cos(ang), cy + rBcd * Math.sin(ang)),
        radius: round6(rBolt),
      });
    }
    boltHoleArea = boltCount * Math.PI * rBolt * rBolt;
  }
  const ext = round6(Math.max(10, rOut * 0.08));
  const centerLines = [
    { start: pt(cx - rOut - ext, cy), end: pt(cx + rOut + ext, cy) },
    { start: pt(cx, cy - rOut - ext), end: pt(cx, cy + rOut + ext) },
  ];
  const extraDimensions = [];
  if (opts.detailedDimensions) {
    const s45 = Math.SQRT1_2;
    extraDimensions.push({
      layer: 'DIM',
      definition: {
        kind: 'diameter',
        chordPoint: pt(cx + rOut * s45, cy + rOut * s45),
        farChordPoint: pt(cx - rOut * s45, cy - rOut * s45),
      },
      expectedMeasurement: round6(outerDiameter),
    });
    if (rIn > 0) {
      extraDimensions.push({
        layer: 'DIM',
        definition: {
          kind: 'diameter',
          chordPoint: pt(cx + rIn * s45, cy - rIn * s45),
          farChordPoint: pt(cx - rIn * s45, cy + rIn * s45),
        },
        expectedMeasurement: round6(innerDiameter),
      });
    }
  }
  const areaMm2 = round6(Math.PI * (rOut * rOut - rIn * rIn) - boltHoleArea);
  const boltDesc = hasBolts ? ` / ${boltCount}×Ø${round6(boltDiameter)}@BCD${round6(boltCircleDiameter)}` : '';
  const piece = normalizePieceToOrigin({
    name: `法兰环下料 (OD${round6(outerDiameter)}/ID${round6(innerDiameter)}${boltDesc})${quantity > 1 ? ` ×${quantity}` : ''}`,
    quantity,
    skipEnvelopeDims: true,
    contours: [],
    circles,
    bendLines: [],
    centerLines,
    extraDimensions,
    labels: [],
    areaMm2,
    bbox: { minX: 0, minY: 0, maxX: round6(outerDiameter), maxY: round6(outerDiameter), width: round6(outerDiameter), height: round6(outerDiameter) },
    metrics: {
      outerDiameter: round6(outerDiameter),
      innerDiameter: round6(innerDiameter),
      ...(hasBolts ? { boltCircleDiameter: round6(boltCircleDiameter), boltCount, boltDiameter: round6(boltDiameter) } : {}),
    },
  });
  return {
    pieces: [piece],
    summary: {
      outerDiameter: round6(outerDiameter),
      innerDiameter: round6(innerDiameter),
      ...(hasBolts ? { boltCircleDiameter: round6(boltCircleDiameter), boltCount, boltDiameter: round6(boltDiameter) } : {}),
    },
  };
}

export const unfoldSchema = {
  type: 'object',
  description: '参数化钣金展开放样配置（支持 7 类标准构件）。生成 CNC 友好分图层展开下料图（CUT_OUTER / BEND_LINE / CENTER / DIM / TEXT）。',
  required: ['partType'],
  properties: {
    partType: {
      type: 'string',
      enum: ['cone_frustum', 'square_to_round', 'miter_elbow', 'tee_branch', 'tapered_tee', 'bend_profile', 'flange_ring'],
      description: '构件类型：cone_frustum(圆锥台/锥形斗)、square_to_round(天圆地方)、miter_elbow(多节虾米弯头)、tee_branch(正交圆管三通)、tapered_tee(渐缩/等径斜支管三通含主管相贯开孔)、bend_profile(L/U/Z 多段折弯件)、flange_ring(带螺栓孔圆法兰环下料)。',
    },
    thickness: { type: 'number', minimum: 0, default: 0, description: '板厚 (mm)。bend_profile 必传正数；其余构件传 0 表示直接按中性层尺寸展开。' },
    kFactor: { type: 'number', exclusiveMinimum: 0, maximum: 1, default: 0.5, description: '中性层系数 K（0~1，默认 0.5；折弯件常用 0.35~0.5）。' },
    diameterBasis: { type: 'string', enum: ['neutral', 'inner', 'outer'], default: 'neutral', description: '输入口径基准：neutral(中性层，默认)、inner(内径/内空)、outer(外径/外形)。' },
    seamAllowance: { type: 'number', minimum: 0, default: 0, description: '每侧焊缝/咬口余量 (mm)，默认 0。' },
    seamAt: { type: 'string', enum: ['shortest', 'longest'], default: 'shortest', description: '[tapered_tee] 支管合缝位置：shortest(默认，最短母线处合缝，焊缝最短) 或 longest(最长母线处合缝)。' },
    seamAngleDeg: { type: 'number', description: '[tapered_tee] 可选。自定义支管合缝母线角度（度，覆盖 seamAt）。' },
    segments: { type: 'integer', minimum: 12, maximum: 180, default: 36, description: '曲线等分段数（默认 36；天圆地方自动对齐 4 的倍数）。' },
    densityKgPerM3: { type: 'number', exclusiveMinimum: 0, default: 7850, description: '板材密度 kg/m³（默认碳钢 7850，不锈钢可传 7930），用于估算单重。' },
    origin: {
      type: 'object',
      properties: { x: { type: 'number' }, y: { type: 'number' } },
      description: '可选。展开图左下角插入原点，默认 {x:0, y:0}。',
    },
    cncOnly: { type: 'boolean', default: false, description: '可选。设为 true 时仅输出 CUT_OUTER 与 BEND_LINE（不输出标注与说明文字），便于直接进激光切割机。' },
    bendLineDensity: { type: 'string', enum: ['key', 'sparse', 'all'], default: 'key', description: '可选。天圆地方折弯素线密度：key(默认，仅核心折弯脊线，图面清爽)、sparse(每象限抽稀约 3 条)、all(全量三角素线)。外轮廓始终保持完整 segments 精度。' },
    bendLineColor: { type: 'integer', minimum: 1, maximum: 255, default: 8, description: '可选。BEND_LINE 图层 ACI 颜色索引，默认 8（深灰细虚线，兼顾屏幕区分与黑白打印）。' },
    detailedDimensions: { type: 'boolean', default: true, description: '可选。非 cncOnly 模式下是否自动标注详细展开尺寸（直边真长、关键折弯素线真长、圆弧弦长/弧长或折弯线定位尺寸），默认 true。' },
    arcDivisions: { type: 'integer', minimum: 2, maximum: 60, description: '可选。在圆锥台或天圆地方的展开圆弧边按指定份数（如 10）自动绘制等分刻度线、首份弦长标注与每份弧长说明。' },
    withFrame: { type: 'boolean', default: false, description: '可选。设为 true 时按展开包络自动选配 GB/T A4–A0 图框、简化标题栏及下料技术要求（模型空间保持 1:1 真尺寸，与 cncOnly 互斥）。' },
    standalone: { type: 'boolean', description: '可选。同时传入 dwgPath 与 outputPath 时：true 表示仅用 dwgPath 做 sourceCheck 核验并输出纯净独立展开图（不复制源图实体）；false 表示追加到源图副本。withFrame:true 且未设 inPlace:true 时默认 true，否则默认 false。' },
    titleBlock: {
      type: 'object',
      description: '可选。withFrame:true 时的标题栏字段。',
      properties: {
        title: { type: 'string', description: '图名，默认按构件类型生成。' },
        drawingNo: { type: 'string', description: '图号，例如 FTY-001-UNFOLD。' },
        material: { type: 'string', description: '材料牌号，例如 Q235B 或 304。' },
        date: { type: 'string', description: '日期，默认当天 YYYY-MM-DD。' },
      },
    },
    // cone_frustum
    topDiameter: { type: 'number', exclusiveMinimum: 0, description: '[cone_frustum] 上口直径 (mm)。' },
    bottomDiameter: { type: 'number', exclusiveMinimum: 0, description: '[cone_frustum] 下口直径 (mm)。' },
    height: { type: 'number', exclusiveMinimum: 0, description: '[cone_frustum / square_to_round] 构件垂直高度 (mm)。' },
    splitCount: { type: 'integer', minimum: 1, maximum: 12, description: '[cone_frustum] 分片数(默认 1)；[square_to_round] 1(整片) 或 2(对半两片，默认 2)。' },
    // square_to_round
    rectLength: { type: 'number', exclusiveMinimum: 0, description: '[square_to_round] 矩形口 X 向边长 (mm)。' },
    rectWidth: { type: 'number', exclusiveMinimum: 0, description: '[square_to_round] 矩形口 Y 向边长 (mm)。' },
    roundDiameter: { type: 'number', exclusiveMinimum: 0, description: '[square_to_round] 圆口直径 (mm)。' },
    offsetX: { type: 'number', default: 0, description: '[square_to_round] 圆心相对矩形中心的 X 向偏心距 (mm)。' },
    offsetY: { type: 'number', default: 0, description: '[square_to_round] 圆心相对矩形中心的 Y 向偏心距 (mm)。' },
    // miter_elbow
    diameter: { type: 'number', exclusiveMinimum: 0, description: '[miter_elbow] 管径 (mm)。' },
    bendRadius: { type: 'number', exclusiveMinimum: 0, description: '[miter_elbow] 弯头中心线弯曲半径 (mm)；[bend_profile] 折弯内圆角半径 R (默认等于板厚)。' },
    bendAngleDeg: { type: 'number', exclusiveMinimum: 0, maximum: 180, default: 90, description: '[miter_elbow] 总弯曲角度（度，默认 90）。' },
    sections: { type: 'integer', minimum: 2, maximum: 12, default: 3, description: '[miter_elbow] 总节数（默认 3，含 2 个端节与 sections-2 个中节）。' },
    // tee_branch / tapered_tee
    mainDiameter: { type: 'number', exclusiveMinimum: 0, description: '[tee_branch] 主管直径 (mm)。' },
    branchDiameter: { type: 'number', exclusiveMinimum: 0, description: '[tee_branch / tapered_tee] 支管直径 (mm)。' },
    branchHeight: { type: 'number', exclusiveMinimum: 0, description: '[tee_branch] 支管顶面到主管中心线的高度 (mm)。' },
    mainStartDiameter: { type: 'number', exclusiveMinimum: 0, description: '[tapered_tee] 主管起始端（A端/大端）直径 (mm)。' },
    mainEndDiameter: { type: 'number', exclusiveMinimum: 0, description: '[tapered_tee] 主管终止端（B端/小端）直径 (mm)，省略时等于 mainStartDiameter（等径斜三通）。' },
    mainLength: { type: 'number', exclusiveMinimum: 0, description: '[tapered_tee] 主管管身轴向长度 (mm，不含两端法兰厚度)。' },
    branchAngleDeg: { type: 'number', exclusiveMinimum: 5, maximum: 175, default: 45, description: '[tapered_tee] 支管与主管轴线夹角（度，从B端方向起算，如 30、45、60、90）。' },
    branchOffset: { type: 'number', description: '[tapered_tee] 支管定位距主管A端管身起点的距离 (mm，允许 0 或负值以支持浅角斜支管；基准由 branchOffsetRef 指定，默认 mainLength/2)。' },
    branchOffsetRef: { type: 'string', enum: ['axis', 'wall'], default: 'axis', description: '[tapered_tee] branchOffset 与 branchLength 的定位基准：axis(两管轴线交点，默认) 或 wall(支管轴线与主管外壁交点，直接对应常见施工图标注)。' },
    branchLength: { type: 'number', exclusiveMinimum: 0, description: '[tapered_tee] 支管管身端面到定位基准点（axis 交点或 wall 外壁交点）的轴向长度 (mm)。' },
    // bend_profile
    flanges: { type: 'array', minItems: 2, maxItems: 20, items: { type: 'number', exclusiveMinimum: 0 }, description: '[bend_profile] 各段外尺寸数组 (mm)，例如 U 形槽传 [50, 120, 50]。' },
    anglesDeg: { type: 'array', items: { type: 'number' }, description: '[bend_profile] 各折弯角（度，长度=flanges.length-1，正为上折、负为下折，默认全 90）。' },
    width: { type: 'number', exclusiveMinimum: 0, description: '[bend_profile] 折弯件宽度 (mm)。' },
    // flange_ring
    outerDiameter: { type: 'number', exclusiveMinimum: 0, description: '[flange_ring] 法兰外径 OD (mm)。' },
    innerDiameter: { type: 'number', minimum: 0, default: 0, description: '[flange_ring] 法兰内孔直径 ID (mm，0 表示盲板)。' },
    boltCircleDiameter: { type: 'number', exclusiveMinimum: 0, description: '[flange_ring] 可选。螺栓孔分布圆直径 BCD (mm)。' },
    boltCount: { type: 'integer', minimum: 1, maximum: 120, description: '[flange_ring] 可选。均布螺栓孔数量。' },
    boltDiameter: { type: 'number', exclusiveMinimum: 0, description: '[flange_ring] 可选。螺栓孔直径 (mm)。' },
    boltStartAngleDeg: { type: 'number', description: '[flange_ring] 可选。首孔起始角（度），默认 180/boltCount 跨中线均布。' },
    quantity: { type: 'integer', minimum: 1, maximum: 1000, default: 1, description: '[flange_ring] 可选。下料数量（默认 1，用于净面积与重量汇总）。' },
  },
};

const gbtSheets = [
  { name: 'A4', w: 297, h: 210 },
  { name: 'A3', w: 420, h: 297 },
  { name: 'A2', w: 594, h: 420 },
  { name: 'A1', w: 841, h: 594 },
  { name: 'A0', w: 1189, h: 841 },
];
const gbtScales = [1, 2, 2.5, 5, 10, 20, 25, 50];

function buildGbtFrameForUnfold(contentBox, { partType, thickness, kFactor, diameterBasis, totalAreaMm2, estimatedWeightKg, titleBlock = {} }) {
  const reqW = contentBox.width * 1.16;
  const reqH = contentBox.height * 1.18;
  let picked = null;
  for (const scale of gbtScales) {
    for (const sheet of gbtSheets) {
      const innerW = (sheet.w - 35) * scale; // 25mm binding + 10mm right
      const innerH = (sheet.h - 20) * scale; // 10mm top + 10mm bottom
      const tbH = 56 * scale;
      if (innerW >= reqW && innerH - tbH * 0.65 >= reqH) {
        picked = { sheet, scale, innerW, innerH };
        break;
      }
    }
    if (picked) break;
  }
  if (!picked) {
    const scale = Math.ceil(Math.max(reqW / 1154, reqH / 760));
    picked = { sheet: gbtSheets[4], scale, innerW: 1154 * scale, innerH: 821 * scale };
  }
  const { sheet, scale, innerW, innerH } = picked;
  const tbW = 180 * scale;
  const tbH = 56 * scale;
  const cx = (contentBox.minX + contentBox.maxX) / 2;
  const cy = (contentBox.minY + contentBox.maxY) / 2;
  const innerMinX = round6(cx - innerW / 2);
  const innerMinY = round6(cy - (innerH - tbH * 0.35) / 2);
  const innerMaxX = round6(innerMinX + innerW);
  const innerMaxY = round6(innerMinY + innerH);
  const outerMinX = round6(innerMinX - 25 * scale);
  const outerMinY = round6(innerMinY - 10 * scale);
  const outerMaxX = round6(innerMaxX + 10 * scale);
  const outerMaxY = round6(innerMaxY + 10 * scale);

  const rectPoly = (x0, y0, x1, y1, layer) => ({
    type: 'LWPOLYLINE', layer, closed: true,
    vertices: [vtx(x0, y0), vtx(x1, y0), vtx(x1, y1), vtx(x0, y1)],
  });

  const tbX0 = round6(innerMaxX - tbW);
  const tbY0 = innerMinY;
  const tbY1 = round6(innerMinY + tbH);
  const rowH = round6(tbH / 4);
  const col1 = round6(tbX0 + 60 * scale);
  const col2 = round6(tbX0 + 120 * scale);
  const th = round6(3.5 * scale);
  const thTitle = round6(5 * scale);

  const partLabels = {
    cone_frustum: '圆锥台展开放样图',
    square_to_round: '天圆地方展开放样图',
    miter_elbow: '虾米弯头展开放样图',
    tee_branch: '正交圆管三通展开放样图',
    tapered_tee: '渐缩斜三通展开放样图',
    bend_profile: '钣金折弯件展开放样图',
    flange_ring: '法兰环下料展开图',
  };
  const title = titleBlock.title || partLabels[partType] || '钣金展开放样图';
  const drawingNo = titleBlock.drawingNo || 'UNFOLD-001';
  const material = titleBlock.material || (thickness > 0 ? `Q235B δ=${thickness}` : '待定');
  const dateStr = titleBlock.date || new Date().toISOString().slice(0, 10);
  const weightStr = estimatedWeightKg !== null ? `${estimatedWeightKg} kg` : '-';

  const geometries = [
    rectPoly(outerMinX, outerMinY, outerMaxX, outerMaxY, 'FRAME_THIN'),
    rectPoly(innerMinX, innerMinY, innerMaxX, innerMaxY, 'FRAME'),
    rectPoly(tbX0, tbY0, innerMaxX, tbY1, 'FRAME'),
  ];
  const lines = [
    { layer: 'FRAME', start: pt(tbX0, tbY0 + rowH), end: pt(innerMaxX, tbY0 + rowH) },
    { layer: 'FRAME', start: pt(tbX0, tbY0 + rowH * 2), end: pt(innerMaxX, tbY0 + rowH * 2) },
    { layer: 'FRAME', start: pt(tbX0, tbY0 + rowH * 3), end: pt(innerMaxX, tbY0 + rowH * 3) },
    { layer: 'FRAME', start: pt(col1, tbY0), end: pt(col1, tbY1) },
    { layer: 'FRAME', start: pt(col2, tbY0), end: pt(col2, tbY1) },
  ];
  const padX = 3 * scale;
  const padY = 4 * scale;
  const texts = [
    { layer: 'TEXT', text: title, position: pt(tbX0 + padX, tbY0 + rowH * 3 + padY), height: thTitle },
    { layer: 'TEXT', text: `图号: ${drawingNo}`, position: pt(col2 + padX, tbY0 + rowH * 3 + padY), height: th },
    { layer: 'TEXT', text: `材料: ${material}`, position: pt(tbX0 + padX, tbY0 + rowH * 2 + padY), height: th },
    { layer: 'TEXT', text: `比例: 1:${scale}`, position: pt(col1 + padX, tbY0 + rowH * 2 + padY), height: th },
    { layer: 'TEXT', text: `图幅: ${sheet.name}`, position: pt(col2 + padX, tbY0 + rowH * 2 + padY), height: th },
    { layer: 'TEXT', text: `净面积: ${round6(totalAreaMm2 / 1e6)} m2`, position: pt(tbX0 + padX, tbY0 + rowH + padY), height: th },
    { layer: 'TEXT', text: `单重: ${weightStr}`, position: pt(col1 + padX, tbY0 + rowH + padY), height: th },
    { layer: 'TEXT', text: `日期: ${dateStr}`, position: pt(col2 + padX, tbY0 + rowH + padY), height: th },
    { layer: 'TEXT', text: `基准: K=${kFactor} (${diameterBasis})`, position: pt(tbX0 + padX, tbY0 + padY), height: th },
    { layer: 'TEXT', text: '单位: mm (1:1放样)', position: pt(col1 + padX, tbY0 + padY), height: th },
    { layer: 'TEXT', text: 'GB/T 14689', position: pt(col2 + padX, tbY0 + padY), height: th },
    // Standard sheet-metal fabrication technical notes above title block
    { layer: 'TEXT', text: '下料技术要求:', position: pt(tbX0, tbY1 + 24 * scale), height: round6(4 * scale) },
    { layer: 'TEXT', text: `1. 展开轮廓按中性层(K=${kFactor}) 1:1 输出，CUT_OUTER 为切割线，BEND_LINE 为折弯/素线。`, position: pt(tbX0, tbY1 + 17 * scale), height: round6(3 * scale) },
    { layer: 'TEXT', text: '2. 下料后清除切割熔渣与毛刺，折弯/卷圆前按标注包络及关键真长线复核。', position: pt(tbX0, tbY1 + 11 * scale), height: round6(3 * scale) },
    { layer: 'TEXT', text: '3. 未注公差按 GB/T 1804-m；焊缝坡口及成型工艺按总图要求执行。', position: pt(tbX0, tbY1 + 5 * scale), height: round6(3 * scale) },
  ];
  return {
    frameInfo: {
      size: sheet.name,
      scale: `1:${scale}`,
      scaleFactor: scale,
      innerBox: [innerMinX, innerMinY, innerMaxX, innerMaxY],
      outerBox: [outerMinX, outerMinY, outerMaxX, outerMaxY],
    },
    layers: [
      { name: 'FRAME', linetype: 'Continuous', colorIndex: 7, lineweightMm: 0.7 },
      { name: 'FRAME_THIN', linetype: 'Continuous', colorIndex: 8, lineweightMm: 0.25 },
    ],
    geometries,
    lines,
    texts,
  };
}

export function verifyUnfoldAgainstSource(sourceData, spec) {
  const entities = sourceData?.entities ?? [];
  const dimValues = [];
  const geomValues = [];
  const textValues = [];
  const frameLayerPattern = /^(frame|border|title|图框|标题栏)/i;
  for (const e of entities) {
    if (frameLayerPattern.test(String(e.layer ?? ''))) continue;
    if (e.type === 'DIMENSION' && Number.isFinite(e.measurement) && e.measurement > 0) {
      dimValues.push({ value: round6(e.measurement), handle: e.handle, source: 'DIMENSION' });
    } else if (e.type === 'CIRCLE' && Number.isFinite(e.radius) && e.radius > 0) {
      geomValues.push({ value: round6(e.radius * 2), handle: e.handle, source: 'CIRCLE_D' });
    } else if (e.type === 'LINE' && e.start && e.end) {
      const len = dist2(e.start, e.end);
      if (len > 1) geomValues.push({ value: round6(len), handle: e.handle, source: 'LINE' });
    } else if ((e.type === 'TEXT' || e.type === 'MTEXT') && typeof e.text === 'string') {
      for (const m of e.text.matchAll(/\d+(?:\.\d+)?/g)) {
        const num = Number(m[0]);
        if (Number.isFinite(num) && num > 0) textValues.push({ value: round6(num), handle: e.handle, source: e.type });
      }
    }
  }
  const paramKeys = [
    'topDiameter', 'bottomDiameter', 'rectLength', 'rectWidth', 'roundDiameter',
    'height', 'diameter', 'bendRadius', 'mainDiameter', 'branchDiameter', 'branchHeight',
    'mainStartDiameter', 'mainEndDiameter', 'mainLength', 'branchAngleDeg', 'branchLength', 'width',
  ];
  const checked = paramKeys.filter(k => typeof spec[k] === 'number' && Number.isFinite(spec[k]));
  const scaleFactors = [1, 0.5, 0.2, 0.1, 2, 5, 10];
  const matched = [];
  const unmatched = [];
  for (const key of checked) {
    const val = spec[key];
    const tol = Math.max(2, val * 0.015);
    if (key === 'branchAngleDeg') {
      const textHit = textValues.find(t => Math.abs(t.value - val) <= 0.5);
      if (textHit) matched.push({ param: key, value: val, matchedValue: textHit.value, source: textHit.source, handle: textHit.handle });
      else unmatched.push({ param: key, value: val });
      continue;
    }
    const dimHit = dimValues.find(d => Math.abs(d.value - val) <= tol);
    if (dimHit) {
      matched.push({ param: key, value: val, matchedValue: dimHit.value, source: dimHit.source, handle: dimHit.handle });
      continue;
    }
    const geomHit = geomValues.find(g => scaleFactors.some(sf => Math.abs(g.value * sf - val) <= tol));
    if (geomHit) {
      matched.push({ param: key, value: val, matchedValue: geomHit.value, source: geomHit.source, handle: geomHit.handle });
      continue;
    }
    const textHit = textValues.find(t => Math.abs(t.value - val) <= Math.max(1, val * 0.01));
    if (textHit) {
      matched.push({ param: key, value: val, matchedValue: textHit.value, source: textHit.source, handle: textHit.handle });
    } else {
      unmatched.push({ param: key, value: val });
    }
  }
  const warnings = unmatched.length
    ? [`以下展开参数未在源 DWG 标注/几何中找到直接匹配，请人工复核：${unmatched.map(u => `${u.param}=${u.value}`).join('、')}。`]
    : [];
  const uniqueDims = [...new Set(dimValues.map(d => d.value))].sort((a, b) => b - a).slice(0, 20);
  return { matched, unmatched, warnings, sourceDimensions: uniqueDims };
}

export function planSheetMetalUnfold(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error('请提供 unfold 钣金展开参数对象。');
  }
  const {
    partType,
    thickness = 0,
    kFactor = 0.5,
    diameterBasis = 'neutral',
    seamAllowance = 0,
    seamAt = 'shortest',
    seamAngleDeg,
    segments = 36,
    densityKgPerM3 = 7850,
    origin = { x: 0, y: 0 },
    cncOnly = false,
    bendLineDensity = 'key',
    bendLineColor = 8,
    detailedDimensions = true,
    arcDivisions,
    withFrame = false,
    titleBlock,
  } = spec;

  if (cncOnly && withFrame) {
    throw new Error('unfold.cncOnly 与 unfold.withFrame 互斥，请二选一。');
  }
  if (!['key', 'sparse', 'all'].includes(bendLineDensity)) {
    throw new Error('unfold.bendLineDensity 须为 key、sparse 或 all。');
  }
  if (!Number.isInteger(bendLineColor) || bendLineColor < 1 || bendLineColor > 255) {
    throw new Error('unfold.bendLineColor 须为 1 到 255 的整数 ACI 颜色索引。');
  }
  if (arcDivisions !== undefined && (!Number.isInteger(arcDivisions) || arcDivisions < 2 || arcDivisions > 60)) {
    throw new Error('unfold.arcDivisions 须为 2 到 60 的整数。');
  }

  assertNonNegative(thickness, 'thickness');
  if (typeof kFactor !== 'number' || !Number.isFinite(kFactor) || kFactor <= 0 || kFactor > 1) {
    throw new Error('unfold.kFactor 须在 (0, 1] 范围内。');
  }
  if (!['neutral', 'inner', 'outer'].includes(diameterBasis)) {
    throw new Error('unfold.diameterBasis 须为 neutral、inner 或 outer。');
  }
  assertNonNegative(seamAllowance, 'seamAllowance');
  if (!['shortest', 'longest'].includes(seamAt)) {
    throw new Error('unfold.seamAt 须为 shortest 或 longest。');
  }
  if (seamAngleDeg !== undefined && (typeof seamAngleDeg !== 'number' || !Number.isFinite(seamAngleDeg))) {
    throw new Error('unfold.seamAngleDeg 须为有限数值。');
  }
  if (!Number.isInteger(segments) || segments < 12 || segments > 180) {
    throw new Error('unfold.segments 须为 12 到 180 的整数。');
  }
  assertPositive(densityKgPerM3, 'densityKgPerM3');
  const ox = Number.isFinite(origin?.x) ? origin.x : 0;
  const oy = Number.isFinite(origin?.y) ? origin.y : 0;

  const opts = {
    thickness, kFactor, diameterBasis, seamAllowance, seamAt, seamAngleDeg, segments, bendLineDensity,
    detailedDimensions: !cncOnly && detailedDimensions !== false,
    arcDivisions: cncOnly ? undefined : arcDivisions,
  };
  let built;
  switch (partType) {
    case 'cone_frustum': built = buildConeFrustum(spec, opts); break;
    case 'square_to_round': built = buildSquareToRound(spec, opts); break;
    case 'miter_elbow': built = buildMiterElbow(spec, opts); break;
    case 'tee_branch': built = buildTeeBranch(spec, opts); break;
    case 'tapered_tee': built = buildTaperedTee(spec, opts); break;
    case 'bend_profile': built = buildBendProfile(spec, opts); break;
    case 'flange_ring': built = buildFlangeRing(spec, opts); break;
    default:
      throw new Error('unfold.partType 须为 cone_frustum、square_to_round、miter_elbow、tee_branch、tapered_tee、bend_profile 或 flange_ring。');
  }

  // Layout multiple pieces horizontally with clear spacing
  const maxSpan = Math.max(...built.pieces.map(p => Math.max(p.bbox.width, p.bbox.height)), 100);
  const gap = round6(Math.max(40, maxSpan * 0.12));
  const textH = round6(Math.max(3.5, Math.min(35, maxSpan * 0.022)));
  const dimOffset = round6(Math.max(20, textH * 2.4));

  const placedPieces = [];
  let cursorX = ox;
  for (const piece of built.pieces) {
    const shifted = shiftPiece(piece, cursorX, oy);
    placedPieces.push(shifted);
    cursorX += shifted.bbox.width + gap;
  }

  const totalAreaMm2 = round6(placedPieces.reduce((sum, p) => sum + p.areaMm2 * p.quantity, 0));
  const estimatedWeightKg = thickness > 0
    ? round6((totalAreaMm2 * 1e-6) * (thickness * 1e-3) * densityKgPerM3)
    : null;

  const newLayers = cncOnly
    ? [
        { name: 'CUT_OUTER', linetype: 'Continuous', colorIndex: 7, lineweightMm: 0.5 },
        { name: 'BEND_LINE', linetype: 'HIDDEN', colorIndex: bendLineColor, lineweightMm: 0.25 },
      ]
    : [
        { name: 'CUT_OUTER', linetype: 'Continuous', colorIndex: 7, lineweightMm: 0.5 },
        { name: 'BEND_LINE', linetype: 'HIDDEN', colorIndex: bendLineColor, lineweightMm: 0.25 },
        { name: 'CENTER', linetype: 'CENTER', colorIndex: 3, lineweightMm: 0.25 },
        { name: 'DIM', linetype: 'Continuous', colorIndex: 4, lineweightMm: 0.25 },
        { name: 'TEXT', linetype: 'Continuous', colorIndex: 2, lineweightMm: 0.25 },
      ];

  const newGeometry = [];
  const newLines = [];
  const newTexts = [];
  const newDimensions = [];

  for (const p of placedPieces) {
    for (const c of p.contours) {
      newGeometry.push({ type: 'LWPOLYLINE', layer: 'CUT_OUTER', closed: c.closed, vertices: c.vertices });
    }
    for (const c of p.circles ?? []) {
      if (cncOnly && c.layer !== 'CUT_OUTER') continue;
      newGeometry.push({ type: 'CIRCLE', layer: c.layer, center: c.center, radius: c.radius });
    }
    for (const l of p.bendLines) {
      newLines.push({ layer: 'BEND_LINE', start: l.start, end: l.end });
    }
    if (!cncOnly) {
      for (const l of p.centerLines) {
        newLines.push({ layer: 'CENTER', start: l.start, end: l.end });
      }
      for (const l of p.extraDimLines ?? []) {
        newLines.push({ layer: 'DIM', start: l.start, end: l.end });
      }
      for (const d of p.extraDimensions ?? []) {
        newDimensions.push(d);
      }
      for (const lbl of p.labels) {
        newTexts.push({ ...lbl, layer: 'TEXT' });
      }
      newTexts.push({
        text: `${p.name} | 包络 ${round6(p.bbox.width)}×${round6(p.bbox.height)} mm | 净面积 ${round6(p.areaMm2 / 1e6)} m2`,
        position: pt(p.bbox.minX, p.bbox.maxY + textH * 1.4),
        height: textH,
        layer: 'TEXT',
      });
      if (!p.skipEnvelopeDims && p.bbox.width > 1e-3) {
        newDimensions.push({
          layer: 'DIM',
          definition: {
            kind: 'rotated',
            first: pt(p.bbox.minX, p.bbox.minY),
            second: pt(p.bbox.maxX, p.bbox.minY),
            linePoint: pt((p.bbox.minX + p.bbox.maxX) / 2, p.bbox.minY - dimOffset),
          },
          rotation: 0,
          expectedMeasurement: round6(p.bbox.width),
        });
      }
      if (!p.skipEnvelopeDims && p.bbox.height > 1e-3) {
        newDimensions.push({
          layer: 'DIM',
          definition: {
            kind: 'rotated',
            first: pt(p.bbox.maxX, p.bbox.minY),
            second: pt(p.bbox.maxX, p.bbox.maxY),
            linePoint: pt(p.bbox.maxX + dimOffset, (p.bbox.minY + p.bbox.maxY) / 2),
          },
          rotation: Math.PI / 2,
          expectedMeasurement: round6(p.bbox.height),
        });
      }
    }
  }

  let frameInfo;
  let frameGeometryStartIndex;
  if (!cncOnly) {
    const overallMinX = Math.min(...placedPieces.map(p => p.bbox.minX));
    const overallMinY = Math.min(...placedPieces.map(p => p.bbox.minY));
    const overallMaxX = Math.max(...placedPieces.map(p => p.bbox.maxX));
    const overallMaxY = Math.max(...placedPieces.map(p => p.bbox.maxY));
    const noteY = overallMinY - dimOffset - textH * 2.2;
    const basisNote = thickness > 0 ? `板厚 t=${thickness}mm, K=${kFactor}(${diameterBasis})` : '按中性层尺寸展开';
    const seamNote = seamAllowance > 0 ? `, 两侧焊缝/咬口余量各 ${seamAllowance}mm` : ', 无附加余量';
    const weightNote = estimatedWeightKg !== null ? `, 估算总重 ${estimatedWeightKg} kg` : '';
    const trueLenNote = built.summary.keyTrueLengths
      ? `；核对真长: 角点 ${built.summary.keyTrueLengths.cornerMin}~${built.summary.keyTrueLengths.cornerMax} / 边中点 ${built.summary.keyTrueLengths.rightMidToCircle}, ${built.summary.keyTrueLengths.topMidToCircle} mm`
      : '';
    newTexts.push({
      text: `钣金展开放样说明：${basisNote}${seamNote}；展开总净面积 ${round6(totalAreaMm2 / 1e6)} m2${weightNote}${trueLenNote}。`,
      position: pt(overallMinX, noteY),
      height: round6(textH * 0.9),
      layer: 'TEXT',
    });

    if (withFrame) {
      const contentBox = {
        minX: overallMinX,
        minY: noteY - textH * 2,
        maxX: overallMaxX + dimOffset + textH * 3,
        maxY: overallMaxY + textH * 3,
      };
      contentBox.width = contentBox.maxX - contentBox.minX;
      contentBox.height = contentBox.maxY - contentBox.minY;
      const frame = buildGbtFrameForUnfold(contentBox, {
        partType, thickness, kFactor, diameterBasis, totalAreaMm2, estimatedWeightKg, titleBlock,
      });
      frameInfo = frame.frameInfo;
      newLayers.push(...frame.layers);
      frameGeometryStartIndex = newGeometry.length;
      newGeometry.push(...frame.geometries);
      newLines.push(...frame.lines);
      newTexts.push(...frame.texts);
    }
  }

  const ltscale = round6(Math.max(1, Math.min(50, maxSpan / 40)));
  const dimStyle = cncOnly ? undefined : {
    textHeight: round6(Math.max(2.5, textH * 0.85)),
    arrowSize: round6(Math.max(2, textH * 0.7)),
    extensionOffset: round6(Math.max(1, textH * 0.3)),
    extensionExtend: round6(Math.max(1.5, textH * 0.4)),
    textGap: round6(Math.max(1, textH * 0.25)),
    decimals: 1,
    textInsideHorizontal: true,
    textOutsideHorizontal: true,
  };

  return {
    partType,
    cncOnly,
    withFrame,
    ...(frameInfo ? { frame: frameInfo } : {}),
    ...(frameGeometryStartIndex !== undefined ? { frameGeometryStartIndex } : {}),
    summary: {
      ...built.summary,
      thickness: round6(thickness),
      kFactor: round6(kFactor),
      diameterBasis,
      seamAllowance: round6(seamAllowance),
      ...(seamAllowance === 0 ? { seamNote: '未含焊缝余量（seamAllowance=0）' } : {}),
      pieceCount: placedPieces.length,
      totalPieceInstances: placedPieces.reduce((sum, p) => sum + p.quantity, 0),
      totalAreaMm2,
      totalAreaM2: round6(totalAreaMm2 / 1e6),
      ...(estimatedWeightKg !== null ? { estimatedWeightKg } : {}),
    },
    pieces: placedPieces.map(p => ({
      name: p.name,
      quantity: p.quantity,
      areaMm2: p.areaMm2,
      boundingBoxMm: { width: p.bbox.width, height: p.bbox.height },
      metrics: p.metrics,
    })),
    editPayload: {
      newLayers,
      newGeometry,
      newLines,
      ...(newTexts.length ? { newTexts } : {}),
      ...(newDimensions.length ? { newDimensions } : {}),
      ltscale,
      ...(dimStyle ? { dimStyle } : {}),
    },
  };
}
