// Hình học mặt bằng 2D (toạ độ x, z tính bằng mét). Không phụ thuộc Three.js để chạy được cả trong Node (test).

export const EPS = 1e-9;

export function signedArea(pts) {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.z - b.x * a.z;
  }
  return s / 2;
}

export function area(pts) {
  return Math.abs(signedArea(pts));
}

export function perimeter(pts) {
  let p = 0;
  for (let i = 0; i < pts.length; i++) p += dist(pts[i], pts[(i + 1) % pts.length]);
  return p;
}

export function dist(a, b) {
  return Math.hypot(b.x - a.x, b.z - a.z);
}

export function centroid(pts) {
  const A = signedArea(pts);
  if (Math.abs(A) < EPS) {
    const n = pts.length || 1;
    return { x: pts.reduce((s, p) => s + p.x, 0) / n, z: pts.reduce((s, p) => s + p.z, 0) / n };
  }
  let cx = 0, cz = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const f = a.x * b.z - b.x * a.z;
    cx += (a.x + b.x) * f;
    cz += (a.z + b.z) * f;
  }
  return { x: cx / (6 * A), z: cz / (6 * A) };
}

export function bbox(pts) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
  }
  return { minX, maxX, minZ, maxZ, w: maxX - minX, d: maxZ - minZ };
}

/** Thông tin từng cạnh tường: điểm đầu/cuối, chiều dài, vector đơn vị, pháp tuyến hướng ra ngoài phòng. */
export function edges(pts) {
  const out = [];
  const sgn = signedArea(pts) >= 0 ? 1 : -1;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const len = dist(a, b);
    const ux = len > EPS ? (b.x - a.x) / len : 1;
    const uz = len > EPS ? (b.z - a.z) / len : 0;
    // Đa giác dương (theo công thức shoelace x,z): pháp tuyến ngoài = (uz, -ux)
    out.push({ i, a, b, len, ux, uz, nx: uz * sgn, nz: -ux * sgn, angle: Math.atan2(uz, ux) });
  }
  return out;
}

function lineIntersect(p, r, q, s) {
  // p + t r = q + u s
  const den = r.x * s.z - r.z * s.x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((q.x - p.x) * s.z - (q.z - p.z) * s.x) / den;
  return { x: p.x + t * r.x, z: p.z + t * r.z };
}

/** Offset đa giác ra ngoài một khoảng d (giao điểm miter). Dùng cho mép ngoài tường. */
export function offsetPolygon(pts, d) {
  const E = edges(pts);
  const n = pts.length;
  const res = [];
  for (let i = 0; i < n; i++) {
    const prev = E[(i - 1 + n) % n];
    const cur = E[i];
    const p1 = { x: prev.a.x + prev.nx * d, z: prev.a.z + prev.nz * d };
    const p2 = { x: cur.a.x + cur.nx * d, z: cur.a.z + cur.nz * d };
    const hit = lineIntersect(p1, { x: prev.ux, z: prev.uz }, p2, { x: cur.ux, z: cur.uz });
    if (!hit) {
      res.push(p2);
    } else {
      // Giới hạn miter quá dài ở góc nhọn
      const lim = Math.abs(d) * 4;
      const dx = hit.x - pts[i].x, dz = hit.z - pts[i].z;
      const m = Math.hypot(dx, dz);
      res.push(m > lim ? { x: pts[i].x + (dx / m) * lim, z: pts[i].z + (dz / m) * lim } : hit);
    }
  }
  return res;
}

function normAngle(a) {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a <= -Math.PI) a += 2 * Math.PI;
  return a;
}

/**
 * Bình sai khép kín kiểu Bowditch: dựng lại đa giác từ chiều dài + hướng từng cạnh,
 * rồi phân bổ sai số khép theo chiều dài tích luỹ. Trả về { points, closure }.
 * closure = sai số khép (m) trước khi bình sai.
 */
export function traverse(lengths, angles, start = { x: 0, z: 0 }) {
  const pts = [{ x: start.x, z: start.z }];
  let cur = { ...start };
  for (let i = 0; i < lengths.length; i++) {
    cur = { x: cur.x + Math.cos(angles[i]) * lengths[i], z: cur.z + Math.sin(angles[i]) * lengths[i] };
    pts.push(cur);
  }
  const end = pts.pop();
  const ex = end.x - start.x, ez = end.z - start.z;
  const total = lengths.reduce((s, l) => s + l, 0) || 1;
  let acc = 0;
  const out = [{ ...start }];
  for (let i = 1; i < pts.length; i++) {
    acc += lengths[i - 1];
    const k = acc / total;
    out.push({ x: pts[i].x - ex * k, z: pts[i].z - ez * k });
  }
  return { points: out, closure: Math.hypot(ex, ez) };
}

/**
 * Vuông góc hoá: hướng cạnh nào lệch ≤ tolDeg so với bội số 90° của cạnh dài nhất thì nắn về đúng 90°.
 * Sau đó bình sai khép kín. Trả về { points, closure, snapped } (snapped = số cạnh đã nắn).
 */
export function orthogonalize(pts, tolDeg = 8) {
  if (pts.length < 3) return { points: pts.map((p) => ({ ...p })), closure: 0, snapped: 0 };
  const E = edges(pts);
  const ref = E.reduce((m, e) => (e.len > m.len ? e : m), E[0]).angle;
  const tol = (tolDeg * Math.PI) / 180;
  let snapped = 0;
  const angles = E.map((e) => {
    const rel = normAngle(e.angle - ref);
    const q = Math.round(rel / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(rel - q) <= tol) {
      if (Math.abs(rel - q) > 1e-9) snapped++;
      return ref + q;
    }
    return e.angle;
  });
  const lengths = E.map((e) => e.len);
  const r = traverse(lengths, angles, pts[0]);
  return { ...r, snapped };
}

/**
 * Dựng đa giác từ danh sách cạnh đo bằng thước laser.
 * walls: [{ length, turn }] — turn: góc rẽ (độ) SAU cạnh đó, + = rẽ trái, − = rẽ phải. Mặc định 90.
 * Cạnh cuối được khép kín tự động nếu autoClose (bỏ qua chiều dài nhập của cạnh cuối khi chỉ có n-1 cạnh).
 */
export function polygonFromWalls(walls) {
  let heading = 0;
  const lengths = [];
  const angles = [];
  walls.forEach((w) => {
    lengths.push(w.length);
    angles.push(heading);
    const turn = Number.isFinite(w.turn) ? w.turn : 90;
    heading -= (turn * Math.PI) / 180; // trục z hướng xuống trên mặt bằng nên rẽ trái = trừ góc
  });
  // Nếu chưa khép, thêm cạnh khép kín tự động
  let cur = { x: 0, z: 0 };
  const raw = [{ ...cur }];
  for (let i = 0; i < lengths.length; i++) {
    cur = { x: cur.x + Math.cos(angles[i]) * lengths[i], z: cur.z + Math.sin(angles[i]) * lengths[i] };
    raw.push(cur);
  }
  const gap = Math.hypot(cur.x, cur.z);
  const avg = lengths.reduce((s, l) => s + l, 0) / Math.max(1, lengths.length);
  if (gap > Math.max(0.15, avg * 0.25)) {
    // Thiếu cạnh cuối: tự khép bằng một cạnh thẳng
    raw.pop();
    raw.push(cur);
    return { points: raw, closure: 0, autoClosed: true, closingLength: gap };
  }
  const r = traverse(lengths, angles);
  return { ...r, autoClosed: false };
}

/**
 * Đổi chiều dài cạnh i: dời chuỗi đỉnh i+1..k theo hướng cạnh, với k là đỉnh đầu của cạnh song song gần nhất
 * phía sau (cạnh đó dài/ngắn theo) → phòng vuông góc vẫn giữ vuông góc. Không có cạnh song song thì cạnh khép tự đổi.
 */
export function setEdgeLength(pts, i, newLen) {
  const n = pts.length;
  const out = pts.map((p) => ({ ...p }));
  const a = out[i];
  const b = out[(i + 1) % n];
  const len = dist(a, b);
  if (len < EPS || !(newLen > 0)) return out;
  const ux = (b.x - a.x) / len, uz = (b.z - a.z) / len;
  const dx = ux * (newLen - len), dz = uz * (newLen - len);
  // Tìm cạnh song song đầu tiên phía sau cạnh i
  let stop = -1;
  for (let step = 1; step < n - 1; step++) {
    const k = (i + 1 + step) % n;
    const p = out[(k - 1 + n) % n], q = out[k];
    // cạnh (k-1 → k)
    const L = dist(p, q);
    if (L < EPS) continue;
    const cross = ((q.x - p.x) / L) * uz - ((q.z - p.z) / L) * ux;
    if (Math.abs(cross) < 0.02) { stop = (k - 1 + n) % n; break; }
  }
  if (stop < 0) {
    if (i === n - 1) {
      out[n - 1] = { x: out[0].x - ux * newLen, z: out[0].z - uz * newLen };
      return out;
    }
    stop = n - 1;
  }
  for (let k = (i + 1) % n; ; k = (k + 1) % n) {
    out[k] = { x: out[k].x + dx, z: out[k].z + dz };
    if (k === stop) break;
  }
  return out;
}

/** Chuẩn hoá: đặt đỉnh 0 tại gốc, xoay cho cạnh đầu nằm theo trục X, đưa bbox về toạ độ dương. */
export function normalizePolygon(pts, { alignFirstEdge = true } = {}) {
  if (pts.length < 2) return pts.map((p) => ({ ...p }));
  let out = pts.map((p) => ({ x: p.x - pts[0].x, z: p.z - pts[0].z }));
  if (alignFirstEdge) {
    const ang = Math.atan2(out[1].z, out[1].x);
    const c = Math.cos(-ang), s = Math.sin(-ang);
    out = out.map((p) => ({ x: p.x * c - p.z * s, z: p.x * s + p.z * c }));
  }
  const bb = bbox(out);
  return out.map((p) => ({ x: round(p.x - bb.minX), z: round(p.z - bb.minZ) }));
}

export function round(v, step = 0.001) {
  return Math.round(v / step) * step;
}

export function rectPolygon(w, d) {
  return [{ x: 0, z: 0 }, { x: w, z: 0 }, { x: w, z: d }, { x: 0, z: d }];
}

export function pointInPolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i], b = pts[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z + 1e-300) + a.x) inside = !inside;
  }
  return inside;
}

/** Khoảng cách điểm-đoạn và tham số t (0..1) của hình chiếu. */
export function pointSegment(p, a, b) {
  const dx = b.x - a.x, dz = b.z - a.z;
  const L2 = dx * dx + dz * dz;
  let t = L2 > EPS ? ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2 : 0;
  t = Math.max(0, Math.min(1, t));
  const q = { x: a.x + t * dx, z: a.z + t * dz };
  return { d: Math.hypot(p.x - q.x, p.z - q.z), t, q };
}

/** Các khoảng đặc (không có lỗ cửa) dọc một bức tường dài L. openings đã lọc theo tường. */
export function solidSpans(L, openings) {
  const ops = openings
    .map((o) => ({ s: Math.max(0, o.offset), e: Math.min(L, o.offset + o.width) }))
    .filter((o) => o.e > o.s)
    .sort((a, b) => a.s - b.s);
  const spans = [];
  let cur = 0;
  for (const o of ops) {
    if (o.s > cur) spans.push([cur, o.s]);
    cur = Math.max(cur, o.e);
  }
  if (cur < L) spans.push([cur, L]);
  return spans;
}

/** Bảng khối lượng hiện trạng của một phòng. */
export function quantities(room) {
  const pts = room.points || [];
  const h = room.height || 0;
  const floor = area(pts);
  const per = perimeter(pts);
  const ops = room.openings || [];
  const openingArea = ops.reduce((s, o) => s + o.width * o.height, 0);
  const doorWidth = ops.filter((o) => o.type === 'door').reduce((s, o) => s + o.width, 0);
  const wallGross = per * h;
  return {
    floorArea: floor,
    ceilingArea: floor,
    perimeter: per,
    height: h,
    volume: floor * h,
    wallGross,
    openingArea,
    wallNet: Math.max(0, wallGross - openingArea),
    skirting: Math.max(0, per - doorWidth),
    doors: ops.filter((o) => o.type === 'door').length,
    windows: ops.filter((o) => o.type === 'window').length
  };
}

/** Kiểm tra cửa có nằm gọn trong tường không; trả về danh sách cảnh báo. */
export function validateOpenings(room) {
  const E = edges(room.points || []);
  const warn = [];
  (room.openings || []).forEach((o, k) => {
    const e = E[o.wall];
    if (!e) { warn.push(`Cửa #${k + 1}: tường T${o.wall + 1} không tồn tại`); return; }
    if (o.offset < -1e-6 || o.offset + o.width > e.len + 1e-6) warn.push(`Cửa #${k + 1} vượt ra ngoài tường T${o.wall + 1}`);
    if ((o.sill || 0) + o.height > room.height + 1e-6) warn.push(`Cửa #${k + 1} cao hơn trần`);
  });
  return warn;
}

/**
 * Góc trong (độ) tại từng đỉnh: 90 = góc vuông, >180 = góc lồi vào trong phòng.
 */
export function cornerAngles(pts) {
  const n = pts.length;
  const s = signedArea(pts) >= 0 ? 1 : -1;
  const out = [];
  for (let i = 0; i < n; i++) {
    const p = pts[(i - 1 + n) % n], c = pts[i], q = pts[(i + 1) % n];
    const ax = c.x - p.x, az = c.z - p.z, bx = q.x - c.x, bz = q.z - c.z;
    const turn = Math.atan2(ax * bz - az * bx, ax * bx + az * bz);
    out.push(180 - s * (turn * 180) / Math.PI);
  }
  return out;
}

/** Góc (0..180°) giữa hai đoạn a→b và b→c, dùng khi đang chấm điểm (chưa khép kín). */
export function angleAt(a, b, c) {
  const ux = a.x - b.x, uz = a.z - b.z, vx = c.x - b.x, vz = c.z - b.z;
  const d = Math.hypot(ux, uz) * Math.hypot(vx, vz);
  if (d < EPS) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uz * vz) / d))) * 180) / Math.PI;
}
