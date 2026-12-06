// Xuất AutoCAD DXF R12 (AC1009) — mở được trên AutoCAD, ZWCAD, BricsCAD, GstarCAD, LibreCAD.
// Mặt bằng kiến trúc: tường 2 nét có ngắt tại lỗ cửa, ký hiệu cửa đi (cánh + cung mở), cửa sổ 3 nét,
// đường kích thước từng tường + kích thước tổng, tên phòng + diện tích, nội thất, ghim ảnh.
import { edges, offsetPolygon, solidSpans, area, centroid, bbox, quantities } from './geometry.js';

/** Mã hoá ký tự tiếng Việt theo cú pháp \U+XXXX của AutoCAD (giữ dấu). */
export function dxfText(str) {
  let out = '';
  for (const ch of String(str ?? '')) {
    const c = ch.codePointAt(0);
    out += c < 128 ? ch : `\\U+${c.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return out;
}

const LAYERS = [
  ['A-WALL', 7], ['A-WALL-JAMB', 8], ['A-DOOR', 30], ['A-GLAZ', 4], ['A-FURN', 2],
  ['A-DIMS', 1], ['A-ANNO-TEXT', 3], ['A-AREA', 6], ['A-PHOTO', 5], ['A-MEAS', 94]
];

export function buildDXF(project, { unit = 'mm' } = {}) {
  const k = unit === 'mm' ? 1000 : 1; // hệ số đổi từ mét
  const out = [];
  const push = (...a) => out.push(...a.map(String));
  const f = (v) => (v * k).toFixed(unit === 'mm' ? 1 : 4);
  const X = (room, x) => x + room.ox;
  const Y = (room, z) => -(z + room.oz); // DXF trục Y hướng lên = -z của mặt bằng

  // HEADER
  push('0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$INSUNITS', '70', unit === 'mm' ? 4 : 6,
    '9', '$MEASUREMENT', '70', 1,
    '9', '$DWGCODEPAGE', '3', 'ANSI_1258',
    '0', 'ENDSEC');
  // TABLES
  push('0', 'SECTION', '2', 'TABLES',
    '0', 'TABLE', '2', 'LTYPE', '70', 1,
    '0', 'LTYPE', '2', 'CONTINUOUS', '70', 0, '3', 'Solid line', '72', 65, '73', 0, '40', '0.0',
    '0', 'ENDTAB',
    '0', 'TABLE', '2', 'LAYER', '70', LAYERS.length);
  LAYERS.forEach(([name, color]) => push('0', 'LAYER', '2', name, '70', 0, '62', color, '6', 'CONTINUOUS'));
  push('0', 'ENDTAB',
    '0', 'TABLE', '2', 'STYLE', '70', 1,
    '0', 'STYLE', '2', 'STANDARD', '70', 0, '40', '0.0', '41', '1.0', '50', '0.0', '71', 0, '42', '2.5', '3', 'arial.ttf', '4', '',
    '0', 'ENDTAB',
    '0', 'ENDSEC');
  push('0', 'SECTION', '2', 'ENTITIES');

  const line = (layer, x1, y1, x2, y2) =>
    push('0', 'LINE', '8', layer, '10', f(x1), '20', f(y1), '30', '0.0', '11', f(x2), '21', f(y2), '31', '0.0');
  const poly = (layer, pts, closed = true) => {
    push('0', 'POLYLINE', '8', layer, '66', 1, '10', '0.0', '20', '0.0', '30', '0.0', '70', closed ? 1 : 0);
    pts.forEach((p) => push('0', 'VERTEX', '8', layer, '10', f(p[0]), '20', f(p[1]), '30', '0.0'));
    push('0', 'SEQEND', '8', layer);
  };
  const arc = (layer, cx, cy, r, a1, a2) =>
    push('0', 'ARC', '8', layer, '10', f(cx), '20', f(cy), '30', '0.0', '40', f(r), '50', a1.toFixed(3), '51', a2.toFixed(3));
  const circle = (layer, cx, cy, r) => push('0', 'CIRCLE', '8', layer, '10', f(cx), '20', f(cy), '30', '0.0', '40', f(r));
  // Chữ: h tính bằng mét trên bản vẽ thực (0.18m ≈ 1.8mm khi in 1:100). align 1 = giữa.
  const text = (layer, x, y, h, str, rot = 0, center = true) => {
    push('0', 'TEXT', '8', layer, '10', f(x), '20', f(y), '30', '0.0', '40', f(h), '1', dxfText(str), '50', rot.toFixed(3));
    if (center) push('72', 1, '73', 2, '11', f(x), '21', f(y), '31', '0.0');
  };

  // Đường kích thước kiểu kiến trúc: đường ghi + đường dóng + nét gạch 45°.
  const dim = (x1, y1, x2, y2, off, label, th) => {
    const L = Math.hypot(x2 - x1, y2 - y1);
    if (L < 1e-6) return;
    const ux = (x2 - x1) / L, uy = (y2 - y1) / L;
    const nx = -uy, ny = ux; // pháp tuyến trái
    const ax = x1 + nx * off, ay = y1 + ny * off, bx = x2 + nx * off, by = y2 + ny * off;
    const ext = Math.sign(off) * 0.08;
    line('A-DIMS', x1 + nx * Math.sign(off) * 0.05, y1 + ny * Math.sign(off) * 0.05, ax + nx * ext, ay + ny * ext);
    line('A-DIMS', x2 + nx * Math.sign(off) * 0.05, y2 + ny * Math.sign(off) * 0.05, bx + nx * ext, by + ny * ext);
    line('A-DIMS', ax - ux * 0.08, ay - uy * 0.08, bx + ux * 0.08, by + uy * 0.08);
    const t = 0.06; // gạch chéo
    const dx = (ux + nx) * t, dy = (uy + ny) * t;
    line('A-DIMS', ax - dx, ay - dy, ax + dx, ay + dy);
    line('A-DIMS', bx - dx, by - dy, bx + dx, by + dy);
    let rot = (Math.atan2(uy, ux) * 180) / Math.PI;
    if (rot > 90.01 || rot < -89.99) rot += 180; // chữ luôn đọc được
    const lift = Math.sign(off) * th * 0.9;
    text('A-DIMS', (ax + bx) / 2 + nx * lift, (ay + by) / 2 + ny * lift, th, label, rot);
  };
  const mmLabel = (m) => String(Math.round(m * 1000));

  project.rooms.forEach((room) => {
    const pts = room.points;
    if (!pts || pts.length < 3) return;
    const E = edges(pts);
    const t = room.wallThickness || 0.2;
    const outer = offsetPolygon(pts, t);
    const P = (p) => [X(room, p.x), Y(room, p.z)];
    const ops = room.openings || [];

    E.forEach((e, i) => {
      const wallOps = ops.filter((o) => o.wall === i);
      const spans = solidSpans(e.len, wallOps);
      const at = (s, off = 0) => P({ x: e.a.x + e.ux * s + e.nx * off, z: e.a.z + e.uz * s + e.nz * off });
      // Mép trong
      spans.forEach(([s0, s1]) => { const a = at(s0), b = at(s1); line('A-WALL', a[0], a[1], b[0], b[1]); });
      // Mép ngoài: đầu/cuối dùng đỉnh miter của đa giác ngoài
      const oA = P(outer[i]), oB = P(outer[(i + 1) % pts.length]);
      spans.forEach(([s0, s1]) => {
        const a = s0 <= 1e-9 ? oA : at(s0, t);
        const b = s1 >= e.len - 1e-9 ? oB : at(s1, t);
        line('A-WALL', a[0], a[1], b[0], b[1]);
      });
      // Má cửa + ký hiệu
      wallOps.forEach((o) => {
        const s0 = Math.max(0, o.offset), s1 = Math.min(e.len, o.offset + o.width);
        const j0a = at(s0), j0b = at(s0, t), j1a = at(s1), j1b = at(s1, t);
        line('A-WALL-JAMB', j0a[0], j0a[1], j0b[0], j0b[1]);
        line('A-WALL-JAMB', j1a[0], j1a[1], j1b[0], j1b[1]);
        if (o.type === 'window') {
          [0.33, 0.5, 0.67].forEach((r) => { const a = at(s0, t * r), b = at(s1, t * r); line('A-GLAZ', a[0], a[1], b[0], b[1]); });
          text('A-ANNO-TEXT', ...at((s0 + s1) / 2, t + 0.25), 0.12, `S ${Math.round(o.width * 1000)}x${Math.round(o.height * 1000)} (bậu ${Math.round((o.sill || 0) * 1000)})`,
            labelRot(e));
        } else {
          // Cánh cửa mở vào trong phòng, bản lề ở đầu s0 (hoặc s1 nếu hinge='end')
          const hingeEnd = o.hinge === 'end';
          const hs = hingeEnd ? s1 : s0;
          const hinge = at(hs);
          const leafEnd = P({ x: e.a.x + e.ux * hs - e.nx * o.width, z: e.a.z + e.uz * hs - e.nz * o.width });
          line('A-DOOR', hinge[0], hinge[1], leafEnd[0], leafEnd[1]);
          const closed = at(hingeEnd ? s0 : s1);
          const a1 = Math.atan2(leafEnd[1] - hinge[1], leafEnd[0] - hinge[0]) * 180 / Math.PI;
          const a2 = Math.atan2(closed[1] - hinge[1], closed[0] - hinge[0]) * 180 / Math.PI;
          // ARC vẽ ngược chiều kim đồng hồ từ 50 tới 51: chọn cặp góc cho cung 90°
          let start = a1, end = a2;
          if (((end - start + 360) % 360) > 180) [start, end] = [end, start];
          arc('A-DOOR', hinge[0], hinge[1], o.width, (start + 360) % 360, (end + 360) % 360);
          text('A-ANNO-TEXT', ...at((s0 + s1) / 2, t + 0.25), 0.12, `D ${Math.round(o.width * 1000)}x${Math.round(o.height * 1000)}`, labelRot(e));
        }
      });
      // Kích thước từng tường (lòng tường) phía ngoài
      const a = P(e.a), b = P(e.b);
      const side = dimSide(a, b, P({ x: e.a.x + e.nx, z: e.a.z + e.nz }));
      dim(a[0], a[1], b[0], b[1], side * (t + 0.45), mmLabel(e.len), 0.14);
      // Chuỗi kích thước chi tiết cửa trên tường (nếu có)
      if (wallOps.length) {
        const cuts = [0];
        wallOps.slice().sort((p, q) => p.offset - q.offset).forEach((o) => cuts.push(Math.max(0, o.offset), Math.min(e.len, o.offset + o.width)));
        cuts.push(e.len);
        for (let c = 0; c < cuts.length - 1; c++) {
          if (cuts[c + 1] - cuts[c] < 0.005) continue;
          const p1 = at(cuts[c]), p2 = at(cuts[c + 1]);
          dim(p1[0], p1[1], p2[0], p2[1], side * (t + 0.85), mmLabel(cuts[c + 1] - cuts[c]), 0.11);
        }
      }
    });
    poly('A-AREA', pts.map(P), true);

    // Kích thước tổng phủ bì (mép ngoài) theo bbox
    const ob = bbox(outer);
    const yTop = Y(room, ob.minZ), xR = X(room, ob.maxX);
    dimRaw(dim, X(room, ob.minX), yTop, X(room, ob.maxX), yTop, 1.6, mmLabel(ob.w));
    dimRaw(dim, xR, Y(room, ob.minZ), xR, Y(room, ob.maxZ), 1.6, mmLabel(ob.d));

    // Tên phòng + diện tích + cao độ trần
    const c = centroid(pts);
    const q = quantities(room);
    text('A-ANNO-TEXT', X(room, c.x), Y(room, c.z) + 0.18, 0.25, room.name.toUpperCase());
    text('A-AREA', X(room, c.x), Y(room, c.z) - 0.18, 0.16, `S = ${area(pts).toFixed(2)} m2   H = ${Math.round(q.height * 1000)}`);

    // Nội thất / vật thể (xoay theo rot độ)
    (room.items || []).forEach((it) => {
      const r = ((it.rot || 0) * Math.PI) / 180;
      const cs = Math.cos(r), sn = Math.sin(r);
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => {
        const lx = (sx * it.w) / 2, lz = (sz * it.d) / 2;
        return P({ x: it.x + lx * cs - lz * sn, z: it.z + lx * sn + lz * cs });
      });
      poly('A-FURN', corners, true);
      text('A-FURN', X(room, it.x), Y(room, it.z), 0.1, `${it.name} ${Math.round(it.w * 1000)}x${Math.round(it.d * 1000)}`, 0);
    });

    // Đường đo bắt điểm
    (room.measures || []).forEach((m, idx) => {
      const a = P({ x: m.p1.x, z: m.p1.z }), b = P({ x: m.p2.x, z: m.p2.z });
      line('A-MEAS', a[0], a[1], b[0], b[1]);
      text('A-MEAS', (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.1, 0.1, `M${idx + 1}: ${Math.round(m.dist * 1000)}`, 0);
    });

    // Ghim ảnh hiện trạng
    (room.photos || []).forEach((ph) => {
      if (!Number.isFinite(ph.x)) return;
      const p = P(ph);
      circle('A-PHOTO', p[0], p[1], 0.15);
      text('A-PHOTO', p[0], p[1], 0.12, ph.label || 'P', 0);
    });
  });

  push('0', 'ENDSEC', '0', 'EOF');
  return out.join('\r\n');
}

function labelRot(e) {
  // Góc chữ theo hướng tường trong hệ DXF (y = -z)
  let rot = (Math.atan2(-e.uz, e.ux) * 180) / Math.PI;
  if (rot > 90.01 || rot < -89.99) rot += 180;
  return rot;
}

// Trả về dấu offset để đường kích thước nằm phía ngoài (cùng phía với điểm pháp tuyến ngoài).
function dimSide(a, b, outPt) {
  const ux = b[0] - a[0], uy = b[1] - a[1];
  const cross = ux * (outPt[1] - a[1]) - uy * (outPt[0] - a[0]);
  return cross >= 0 ? 1 : -1; // >0: điểm ngoài nằm bên trái
}

function dimRaw(dim, x1, y1, x2, y2, off, label) {
  dim(x1, y1, x2, y2, off, label, 0.16);
}

export function dxfFileName(project) {
  const slug = (project.name || 'du-an').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase();
  return `${slug || 'du-an'}-mat-bang-hien-trang.dxf`;
}
