// Xuất hồ sơ khảo sát hiện trạng PDF (vector, tiếng Việt có dấu, tỷ lệ chuẩn):
// Trang tổng mặt bằng + bảng thống kê, mỗi phòng 1 trang mặt bằng chi tiết + trang mặt đứng triển khai,
// trang ảnh hiện trạng có đánh số khớp ghim trên mặt bằng.
import { edges, offsetPolygon, solidSpans, centroid, bbox, quantities, signedArea } from './geometry.js';

const SCALES = [10, 20, 25, 50, 75, 100, 125, 150, 200, 250, 500];
let fontCache = null;

async function loadFonts() {
  if (fontCache) return fontCache;
  const toB64 = (buf) => {
    let bin = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  };
  try {
    const [r, b] = await Promise.all(['fonts/Roboto-Regular.ttf', 'fonts/Roboto-Bold.ttf'].map((u) => fetch(u).then((x) => {
      if (!x.ok) throw new Error(u);
      return x.arrayBuffer();
    })));
    fontCache = { regular: toB64(r), bold: toB64(b) };
  } catch {
    fontCache = false;
  }
  return fontCache;
}

function stripAccents(s) {
  return String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

export async function buildPDF(project, { paper = 'a3', includePhotos = true } = {}) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: paper });
  const fonts = await loadFonts();
  let FONT = 'helvetica';
  if (fonts) {
    doc.addFileToVFS('Roboto-Regular.ttf', fonts.regular);
    doc.addFont('Roboto-Regular.ttf', 'Roboto', 'normal');
    doc.addFileToVFS('Roboto-Bold.ttf', fonts.bold);
    doc.addFont('Roboto-Bold.ttf', 'Roboto', 'bold');
    FONT = 'Roboto';
  }
  const T = fonts ? (s) => String(s ?? '') : stripAccents; // không có font → bỏ dấu để không lỗi chữ
  const PW = doc.internal.pageSize.getWidth();
  const PH = doc.internal.pageSize.getHeight();
  const M = 10;
  const TB_W = paper === 'a3' ? 120 : 95; // khung tên bên phải
  const sheets = [];
  let first = true;

  const font = (style = 'normal', size = 9) => { doc.setFont(FONT, style); doc.setFontSize(size); };
  const color = (r, g, b) => { doc.setTextColor(r, g, b); };

  function newSheet(title, scaleText) {
    if (!first) doc.addPage();
    first = false;
    sheets.push({ title, scaleText, page: doc.getNumberOfPages() });
    doc.setDrawColor(20, 20, 20);
    doc.setLineWidth(0.5);
    doc.rect(M, M, PW - 2 * M, PH - 2 * M);
    // Khung tên
    const x = PW - M - TB_W;
    doc.setLineWidth(0.3);
    doc.line(x, M, x, PH - M);
    return { x: M + 4, y: M + 4, w: PW - 2 * M - TB_W - 8, h: PH - 2 * M - 8, tbX: x };
  }

  function titleBlock(sheet, idx, total) {
    doc.setPage(sheet.page);
    const x = PW - M - TB_W + 4;
    const w = TB_W - 8;
    let y = PH - M - 62;
    doc.setDrawColor(20, 20, 20);
    doc.setLineWidth(0.3);
    doc.rect(x - 4, y - 6, TB_W, 62 + 6);
    color(15, 23, 42);
    font('bold', 11); doc.text(T('HỒ SƠ KHẢO SÁT HIỆN TRẠNG'), x, y); y += 7;
    font('bold', 9.5); doc.text(doc.splitTextToSize(T(project.name || ''), w), x, y); y += 6;
    font('normal', 8);
    const rows = [
      ['Địa chỉ', project.address || '—'],
      ['Chủ đầu tư', project.client || '—'],
      ['Người khảo sát', project.surveyor || '—'],
      ['Ngày xuất', new Date().toLocaleDateString('vi-VN')],
      ['Bản vẽ', sheet.title],
      ['Tỷ lệ', sheet.scaleText || '—'],
      ['Tờ số', `${idx + 1}/${total}`]
    ];
    rows.forEach(([k, v]) => {
      doc.text(T(k), x, y);
      doc.text(doc.splitTextToSize(T(v), w - 28)[0], x + 28, y);
      y += 5.2;
    });
    color(100, 116, 139);
    font('normal', 6.5);
    doc.text(T('Đơn vị kích thước: mm • Cao độ: m • Lập bằng Camera Hiện Trạng'), x, PH - M - 2);
  }

  // ---------- Vẽ mặt bằng ----------
  function pickScale(wM, hM, boxW, boxH) {
    for (const s of SCALES) if ((wM * 1000) / s <= boxW && (hM * 1000) / s <= boxH) return s;
    return SCALES[SCALES.length - 1];
  }

  function poly(pts, style = 'S') {
    if (pts.length < 2) return;
    const rel = [];
    for (let i = 1; i < pts.length; i++) rel.push([pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]]);
    doc.lines(rel, pts[0][0], pts[0][1], [1, 1], style, true);
  }

  function rotatedText(str, mx, my, ux, uy, size, lift = 0) {
    // ux,uy: hướng trên giấy (y xuống). Giữ chữ đọc được từ dưới/phải.
    if (ux < -1e-6 || (Math.abs(ux) < 1e-6 && uy > 0)) { ux = -ux; uy = -uy; }
    const nx = uy, ny = -ux; // pháp tuyến "phía trên" chữ
    font('normal', size);
    const tw = doc.getTextWidth(str);
    const x = mx - (ux * tw) / 2 + nx * lift;
    const y = my - (uy * tw) / 2 + ny * lift;
    const angle = (-Math.atan2(uy, ux) * 180) / Math.PI;
    doc.text(str, x, y, { angle });
  }

  function dimLine(a, b, off, label, size = 6.5) {
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (L < 0.5) return;
    const ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
    const nx = -uy, ny = ux;
    const A = [a[0] + nx * off, a[1] + ny * off], B = [b[0] + nx * off, b[1] + ny * off];
    doc.setDrawColor(2, 132, 199);
    doc.setLineWidth(0.12);
    const sg = Math.sign(off);
    doc.line(a[0] + nx * sg * 0.8, a[1] + ny * sg * 0.8, A[0] + nx * sg * 1.2, A[1] + ny * sg * 1.2);
    doc.line(b[0] + nx * sg * 0.8, b[1] + ny * sg * 0.8, B[0] + nx * sg * 1.2, B[1] + ny * sg * 1.2);
    doc.line(A[0] - ux * 1.2, A[1] - uy * 1.2, B[0] + ux * 1.2, B[1] + uy * 1.2);
    doc.setLineWidth(0.3);
    const t = 0.9;
    [A, B].forEach((P) => doc.line(P[0] - (ux + nx) * t, P[1] - (uy + ny) * t, P[0] + (ux + nx) * t, P[1] + (uy + ny) * t));
    color(2, 100, 160);
    // Chữ nằm phía ngoài đường kích thước
    const mid = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    let rux = ux, ruy = uy;
    if (rux < -1e-6 || (Math.abs(rux) < 1e-6 && ruy > 0)) { rux = -rux; ruy = -ruy; }
    const upx = ruy, upy = -rux; // hướng "lên" của chữ
    const outward = (nx * sg) * upx + (ny * sg) * upy > 0 ? 1 : -1;
    rotatedText(label, mid[0], mid[1], ux, uy, size, outward > 0 ? 0.8 : -(size * 0.35 + 0.6));
  }

  /**
   * Vẽ các phòng vào khung box. detail: kích thước từng tường + cửa; numbering: đánh số ghim ảnh.
   * Trả về { scale, toPaper }.
   */
  function drawPlan(rooms, box, { detail = true, photoLabels = null, forceScale = null } = {}) {
    const all = [];
    rooms.forEach((r) => offsetPolygon(r.points, r.wallThickness || 0.2).forEach((p) => all.push({ x: p.x + r.ox, z: p.z + r.oz })));
    const bb = bbox(all);
    const margin = detail ? 2.6 : 1.2; // chừa chỗ ghi kích thước (m)
    const scale = forceScale || pickScale(bb.w + 2 * margin, bb.d + 2 * margin, box.w, box.h);
    const k = 1000 / scale;
    const ox = box.x + (box.w - bb.w * k) / 2 - bb.minX * k;
    const oy = box.y + (box.h - bb.d * k) / 2 - bb.minZ * k;

    rooms.forEach((room) => {
      const toP = (p) => [ox + (p.x + room.ox) * k, oy + (p.z + room.oz) * k];
      const pts = room.points;
      const E = edges(pts);
      const t = room.wallThickness || 0.2;
      const outer = offsetPolygon(pts, t);
      const ops = room.openings || [];

      // Sàn
      doc.setFillColor(248, 250, 252);
      poly(pts.map(toP), 'F');

      // Tường đặc (tô xám) theo từng đoạn không có cửa
      doc.setFillColor(71, 85, 105);
      doc.setDrawColor(15, 23, 42);
      doc.setLineWidth(0.25);
      E.forEach((e, i) => {
        const at = (s, off = 0) => toP({ x: e.a.x + e.ux * s + e.nx * off, z: e.a.z + e.uz * s + e.nz * off });
        const spans = solidSpans(e.len, ops.filter((o) => o.wall === i));
        spans.forEach(([s0, s1]) => {
          const oA = s0 <= 1e-9 ? toP(outer[i]) : at(s0, t);
          const oB = s1 >= e.len - 1e-9 ? toP(outer[(i + 1) % pts.length]) : at(s1, t);
          poly([at(s0), at(s1), oB, oA], 'FD');
        });
        // Cửa
        ops.filter((o) => o.wall === i).forEach((o) => {
          const s0 = Math.max(0, o.offset), s1 = Math.min(e.len, o.offset + o.width);
          doc.setLineWidth(0.2);
          if (o.type === 'window') {
            doc.setDrawColor(14, 116, 144);
            [0, 0.5, 1].forEach((r) => { const a = at(s0, t * r), b = at(s1, t * r); doc.line(a[0], a[1], b[0], b[1]); });
            [s0, s1].forEach((s) => { const a = at(s), b = at(s, t); doc.line(a[0], a[1], b[0], b[1]); });
          } else {
            doc.setDrawColor(180, 83, 9);
            const hs = o.hinge === 'end' ? s1 : s0;
            const hinge = at(hs);
            const leaf = toP({ x: e.a.x + e.ux * hs - e.nx * o.width, z: e.a.z + e.uz * hs - e.nz * o.width });
            doc.line(hinge[0], hinge[1], leaf[0], leaf[1]);
            // Cung mở cửa (xấp xỉ 16 đoạn)
            const closed = at(o.hinge === 'end' ? s0 : s1);
            const a1 = Math.atan2(leaf[1] - hinge[1], leaf[0] - hinge[0]);
            let a2 = Math.atan2(closed[1] - hinge[1], closed[0] - hinge[0]);
            let da = a2 - a1;
            while (da > Math.PI) da -= 2 * Math.PI;
            while (da < -Math.PI) da += 2 * Math.PI;
            const R = o.width * k;
            doc.setLineWidth(0.12);
            let prev = leaf;
            for (let s = 1; s <= 16; s++) {
              const ang = a1 + (da * s) / 16;
              const p = [hinge[0] + Math.cos(ang) * R, hinge[1] + Math.sin(ang) * R];
              doc.line(prev[0], prev[1], p[0], p[1]);
              prev = p;
            }
          }
        });

        if (detail) {
          const a = toP(e.a), b = toP(e.b);
          const outPt = toP({ x: e.a.x + e.nx, z: e.a.z + e.nz });
          const cross = (b[0] - a[0]) * (outPt[1] - a[1]) - (b[1] - a[1]) * (outPt[0] - a[0]);
          const side = cross >= 0 ? 1 : -1;
          dimLine(a, b, side * (t * k + 5), String(Math.round(e.len * 1000)));
          const wallOps = ops.filter((o) => o.wall === i).sort((p, q) => p.offset - q.offset);
          if (wallOps.length) {
            const cuts = [0];
            wallOps.forEach((o) => cuts.push(Math.max(0, o.offset), Math.min(e.len, o.offset + o.width)));
            cuts.push(e.len);
            for (let c = 0; c < cuts.length - 1; c++) {
              if (cuts[c + 1] - cuts[c] < 0.005) continue;
              dimLine(at(cuts[c]), at(cuts[c + 1]), side * (t * k + 10), String(Math.round((cuts[c + 1] - cuts[c]) * 1000)), 5.5);
            }
          }
          // Tên tường T1, T2... ở phía trong
          const mid = at(e.len / 2, -0.35);
          font('bold', 6); color(100, 116, 139);
          doc.text(`T${i + 1}`, mid[0], mid[1], { align: 'center', baseline: 'middle' });
        }
      });

      // Nội thất
      (room.items || []).forEach((it) => {
        const r = ((it.rot || 0) * Math.PI) / 180, cs = Math.cos(r), sn = Math.sin(r);
        const cs4 = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => {
          const lx = (sx * it.w) / 2, lz = (sz * it.d) / 2;
          return toP({ x: it.x + lx * cs - lz * sn, z: it.z + lx * sn + lz * cs });
        });
        doc.setFillColor(254, 243, 199); doc.setDrawColor(217, 119, 6); doc.setLineWidth(0.15);
        poly(cs4, 'FD');
        if (detail) {
          const c = toP(it);
          font('normal', 5.5); color(120, 53, 15);
          doc.text(T(it.name), c[0], c[1], { align: 'center', baseline: 'middle' });
        }
      });

      // Đường đo
      if (detail) {
        (room.measures || []).forEach((m, idx) => {
          const a = toP(m.p1), b = toP(m.p2);
          doc.setDrawColor(16, 185, 129); doc.setLineWidth(0.2);
          doc.line(a[0], a[1], b[0], b[1]);
          font('normal', 5.5); color(6, 95, 70);
          doc.text(`M${idx + 1}: ${Math.round(m.dist * 1000)}`, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 1);
        });
      }

      // Tên phòng + diện tích
      const c = toP(centroid(pts));
      const q = quantities(room);
      color(15, 23, 42);
      font('bold', detail ? 9 : 7.5);
      doc.text(T(room.name), c[0], c[1] - 1.5, { align: 'center' });
      font('normal', detail ? 7.5 : 6.5);
      doc.text(T(`${q.floorArea.toFixed(2)} m²  •  H ${q.height.toFixed(2)} m`), c[0], c[1] + 2.5, { align: 'center' });

      // Ghim ảnh
      if (photoLabels) {
        (room.photos || []).forEach((ph) => {
          if (!Number.isFinite(ph.x)) return;
          const p = toP(ph);
          doc.setFillColor(124, 58, 237); doc.circle(p[0], p[1], 2, 'F');
          font('bold', 5.5); color(255, 255, 255);
          doc.text(photoLabels.get(ph.id) || 'P', p[0], p[1] + 0.1, { align: 'center', baseline: 'middle' });
        });
      }
    });

    // Mũi tên hướng Bắc (nếu có) + thước tỷ lệ
    const sx = box.x, sy = box.y + box.h - 2;
    const segM = scale <= 50 ? 1 : scale <= 100 ? 2 : 5;
    doc.setDrawColor(15, 23, 42); doc.setLineWidth(0.3);
    for (let i = 0; i < 4; i++) {
      doc.setFillColor(i % 2 ? 255 : 15, i % 2 ? 255 : 23, i % 2 ? 255 : 42);
      doc.rect(sx + (i * segM * 1000) / scale / 2, sy - 1.5, (segM * 1000) / scale / 2, 1.5, 'FD');
    }
    font('normal', 6); color(15, 23, 42);
    doc.text(`0`, sx, sy - 2.5);
    doc.text(`${segM * 2} m`, sx + (segM * 2 * 1000) / scale, sy - 2.5, { align: 'center' });
    return { scale };
  }

  // ---------- Mặt đứng triển khai ----------
  function drawElevation(room, i, box, scale) {
    const E = edges(room.points);
    const e = E[i];
    const h = room.height;
    const k = 1000 / scale;
    const mirror = signedArea(room.points) < 0; // nhìn từ trong phòng
    const W = e.len * k, H = h * k;
    const x0 = box.x + (box.w - W) / 2, y0 = box.y + 8 + (box.h - 16 - H) / 2 + H; // y0 = cốt sàn
    const X = (s) => (mirror ? x0 + W - s * k : x0 + s * k);
    doc.setDrawColor(15, 23, 42); doc.setLineWidth(0.4);
    doc.setFillColor(241, 245, 249);
    doc.rect(x0, y0 - H, W, H, 'FD');
    doc.setLineWidth(0.6);
    doc.line(x0 - 3, y0, x0 + W + 3, y0);
    const ops = (room.openings || []).filter((o) => o.wall === i);
    ops.forEach((o) => {
      const xa = Math.min(X(o.offset), X(o.offset + o.width));
      const ow = o.width * k;
      const top = y0 - ((o.sill || 0) + o.height) * k;
      doc.setLineWidth(0.25);
      if (o.type === 'window') { doc.setFillColor(207, 250, 254); doc.setDrawColor(14, 116, 144); }
      else { doc.setFillColor(254, 243, 199); doc.setDrawColor(180, 83, 9); }
      doc.rect(xa, top, ow, o.height * k, 'FD');
      if (o.type === 'window') doc.line(xa + ow / 2, top, xa + ow / 2, top + o.height * k);
      font('normal', 5.5); color(15, 23, 42);
      doc.text(`${Math.round(o.width * 1000)}x${Math.round(o.height * 1000)}`, xa + ow / 2, top + (o.height * k) / 2, { align: 'center', baseline: 'middle' });
      if (o.type === 'window' && o.sill > 0) {
        dimLine([xa + ow, y0], [xa + ow, y0 - o.sill * k], 3, String(Math.round(o.sill * 1000)), 5);
      }
    });
    dimLine([x0, y0], [x0 + W, y0], 6, String(Math.round(e.len * 1000)));
    dimLine([x0, y0], [x0, y0 - H], -6, String(Math.round(h * 1000)));
    font('bold', 8); color(15, 23, 42);
    doc.text(T(`MẶT ĐỨNG T${i + 1}  (dài ${e.len.toFixed(2)} m)`), box.x + box.w / 2, box.y + 4, { align: 'center' });
  }

  // ---------- Trang 1: tổng mặt bằng ----------
  const rooms = project.rooms.filter((r) => r.points?.length >= 3);
  const photoLabels = new Map();
  let pn = 1;
  rooms.forEach((r) => (r.photos || []).forEach((ph) => photoLabels.set(ph.id, `P${pn++}`)));

  {
    const area0 = newSheet('Tổng mặt bằng hiện trạng', '');
    const tableH = 12 + rooms.length * 5 + 12;
    const planBox = { x: area0.x, y: area0.y + 8, w: area0.w, h: area0.h - 8 - Math.min(tableH, area0.h * 0.4) };
    font('bold', 13); color(15, 23, 42);
    doc.text(T('TỔNG MẶT BẰNG HIỆN TRẠNG'), area0.x, area0.y + 4);
    const { scale } = drawPlan(rooms, planBox, { detail: rooms.length === 1, photoLabels });
    sheets[sheets.length - 1].scaleText = `1:${scale}`;
    // Bảng thống kê
    let y = planBox.y + planBox.h + 6;
    const cols = [['Phòng', 0], ['DT sàn (m²)', 50], ['Chu vi (m)', 75], ['Cao (m)', 97], ['Thể tích (m³)', 115], ['Tường thực (m²)', 142], ['Cửa đi/sổ', 172]];
    font('bold', 7.5); color(15, 23, 42);
    cols.forEach(([h, dx]) => doc.text(T(h), area0.x + dx, y));
    doc.setDrawColor(148, 163, 184); doc.setLineWidth(0.2);
    doc.line(area0.x, y + 1.5, area0.x + 195, y + 1.5);
    y += 5;
    font('normal', 7.5);
    let tot = 0;
    rooms.forEach((r) => {
      if (y > PH - M - 6) return;
      const q = quantities(r);
      tot += q.floorArea;
      [r.name, q.floorArea.toFixed(2), q.perimeter.toFixed(2), q.height.toFixed(2), q.volume.toFixed(2), q.wallNet.toFixed(2), `${q.doors}/${q.windows}`]
        .forEach((v, c) => doc.text(T(String(v)), area0.x + cols[c][1], y));
      y += 5;
    });
    font('bold', 7.5);
    doc.text(T(`Tổng diện tích sàn: ${tot.toFixed(2)} m²`), area0.x, y + 1);
  }

  // ---------- Mỗi phòng: mặt bằng chi tiết + mặt đứng ----------
  rooms.forEach((room) => {
    const a = newSheet(`Mặt bằng ${room.name}`, '');
    const infoW = 62;
    font('bold', 12); color(15, 23, 42);
    doc.text(T(`MẶT BẰNG HIỆN TRẠNG — ${room.name.toUpperCase()}`), a.x, a.y + 4);
    const box = { x: a.x, y: a.y + 8, w: a.w - infoW - 4, h: a.h - 8 };
    const { scale } = drawPlan([{ ...room, ox: 0, oz: 0 }], box, { detail: true, photoLabels });
    sheets[sheets.length - 1].scaleText = `1:${scale}`;
    // Bảng khối lượng
    const q = quantities(room);
    let y = a.y + 12;
    const x = a.x + a.w - infoW;
    font('bold', 8.5); doc.text(T('KHỐI LƯỢNG HIỆN TRẠNG'), x, y); y += 6;
    font('normal', 7.5);
    [
      ['Diện tích sàn', `${q.floorArea.toFixed(2)} m²`],
      ['Diện tích trần', `${q.ceilingArea.toFixed(2)} m²`],
      ['Chu vi', `${q.perimeter.toFixed(2)} m`],
      ['Chiều cao thông thủy', `${q.height.toFixed(2)} m`],
      ['Thể tích', `${q.volume.toFixed(2)} m³`],
      ['Tường (gồm cửa)', `${q.wallGross.toFixed(2)} m²`],
      ['Diện tích cửa', `${q.openingArea.toFixed(2)} m²`],
      ['Tường thực (sơn bả)', `${q.wallNet.toFixed(2)} m²`],
      ['Len chân tường', `${q.skirting.toFixed(2)} m`],
      ['Dày tường', `${Math.round((room.wallThickness || 0.2) * 1000)} mm`]
    ].forEach(([k2, v]) => { doc.text(T(k2), x, y); doc.text(T(v), x + infoW - 2, y, { align: 'right' }); y += 4.6; });
    y += 3;
    const E = edges(room.points);
    font('bold', 8.5); doc.text(T('KÍCH THƯỚC TƯỜNG'), x, y); y += 5;
    font('normal', 7);
    E.forEach((e, i) => {
      if (y > PH - M - 75) return;
      const n = (room.openings || []).filter((o) => o.wall === i).length;
      doc.text(T(`T${i + 1}: ${Math.round(e.len * 1000)} mm${n ? ` • ${n} cửa` : ''}`), x, y); y += 4;
    });
    if ((room.openings || []).length && y < PH - M - 80) {
      y += 2; font('bold', 8.5); doc.text(T('THỐNG KÊ CỬA'), x, y); y += 5; font('normal', 6.8);
      room.openings.forEach((o, k) => {
        if (y > PH - M - 72) return;
        doc.text(T(`${o.type === 'door' ? 'D' : 'S'}${k + 1} T${o.wall + 1}: ${Math.round(o.width * 1000)}x${Math.round(o.height * 1000)}${o.type === 'window' ? ` bậu ${Math.round((o.sill || 0) * 1000)}` : ''}`), x, y);
        y += 3.8;
      });
    }
    if ((room.arTapes || []).length && y < PH - M - 75) {
      y += 2; font('bold', 8.5); doc.text(T('ĐO NHANH AR'), x, y); y += 5; font('normal', 6.8);
      room.arTapes.forEach((m, k) => { if (y < PH - M - 70) { doc.text(T(`A${k + 1}: ${Math.round(m.dist * 1000)} mm ${m.label || ''}`), x, y); y += 3.8; } });
    }
    if (room.notes && y < PH - M - 75) {
      y += 2; font('bold', 8.5); doc.text(T('GHI CHÚ'), x, y); y += 5; font('normal', 6.8);
      doc.splitTextToSize(T(room.notes), infoW).slice(0, 8).forEach((l) => { doc.text(l, x, y); y += 3.6; });
    }

    // Mặt đứng triển khai: lưới 2×2 mỗi trang
    const per = 4;
    const maxLen = Math.max(...E.map((e) => e.len));
    for (let start = 0; start < E.length; start += per) {
      const b = newSheet(`Mặt đứng ${room.name} (${start + 1}–${Math.min(E.length, start + per)})`, '');
      font('bold', 12); color(15, 23, 42);
      doc.text(T(`MẶT ĐỨNG TRIỂN KHAI — ${room.name.toUpperCase()} (nhìn từ trong phòng)`), b.x, b.y + 4);
      const cw = b.w / 2, ch = (b.h - 8) / 2;
      const sc = pickScale(maxLen + 1.2, room.height + 1.2, cw - 10, ch - 14);
      sheets[sheets.length - 1].scaleText = `1:${sc}`;
      for (let j = 0; j < per && start + j < E.length; j++) {
        const cx = b.x + (j % 2) * cw, cy = b.y + 8 + Math.floor(j / 2) * ch;
        drawElevation(room, start + j, { x: cx, y: cy, w: cw, h: ch }, sc);
      }
    }
  });

  // ---------- Ảnh hiện trạng ----------
  if (includePhotos) {
    const photos = [];
    rooms.forEach((r) => (r.photos || []).forEach((ph) => photos.push({ ph, room: r })));
    const perPage = 6;
    for (let s = 0; s < photos.length; s += perPage) {
      const a = newSheet(`Ảnh hiện trạng (${s + 1}–${Math.min(photos.length, s + perPage)})`, '—');
      font('bold', 12); color(15, 23, 42);
      doc.text(T('ẢNH HIỆN TRẠNG'), a.x, a.y + 4);
      const cw = a.w / 3, ch = (a.h - 8) / 2;
      photos.slice(s, s + perPage).forEach(({ ph, room }, j) => {
        const cx = a.x + (j % 3) * cw + 2, cy = a.y + 8 + Math.floor(j / 3) * ch + 2;
        const iw = cw - 4, ih = ch - 16;
        const ratio = (ph.w && ph.h) ? ph.w / ph.h : 4 / 3;
        let w = iw, hh = iw / ratio;
        if (hh > ih) { hh = ih; w = ih * ratio; }
        try { doc.addImage(ph.dataUrl, 'JPEG', cx + (iw - w) / 2, cy, w, hh); } catch { /* ảnh hỏng */ }
        doc.setDrawColor(148, 163, 184); doc.rect(cx + (iw - w) / 2, cy, w, hh);
        font('bold', 8); color(124, 58, 237);
        doc.text(`${photoLabels.get(ph.id) || ''}`, cx, cy + ih + 5);
        font('normal', 7.5); color(15, 23, 42);
        const cap = `${room.name}${ph.note ? ' — ' + ph.note : ''}${ph.takenAt ? ' • ' + new Date(ph.takenAt).toLocaleString('vi-VN') : ''}`;
        doc.text(doc.splitTextToSize(T(cap), iw - 10).slice(0, 2), cx + 9, cy + ih + 5);
      });
    }
  }

  sheets.forEach((sh, i) => titleBlock(sh, i, sheets.length));
  return doc;
}
