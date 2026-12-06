// Mặt bằng 2D vẽ bằng canvas: kiểu "bản vẽ xanh" (sáng) hoặc kiểu CAD (nền tối).
// Kéo để di chuyển, chụm 2 ngón / lăn chuột để phóng to, chạm phòng để chọn, chạm tường để sửa chiều dài.
import { edges, offsetPolygon, solidSpans, centroid, bbox, cornerAngles, pointSegment, pointInPolygon, area } from './geometry.js';
import { floorCanvas, floorInfo } from './materials.js';

const THEMES = {
  blue: {
    bg: '#f3f6fb', grid: 'rgba(37,99,235,0.07)', grid5: 'rgba(37,99,235,0.14)', floor: '#ffffff', floorActive: '#eaf2ff',
    wall: '#1d4ed8', wallLine: '#1e3a8a', door: '#ea580c', win: '#0891b2', dim: '#2563eb', text: '#0f172a', sub: '#475569',
    anglePill: '#2563eb', angleText: '#ffffff', item: '#f59e0b', photo: '#7c3aed'
  },
  cad: {
    bg: '#0a0f17', grid: 'rgba(148,163,184,0.05)', grid5: 'rgba(148,163,184,0.1)', floor: 'rgba(34,211,238,0.03)', floorActive: 'rgba(34,211,238,0.08)',
    wall: null, wallLine: '#22d3ee', door: '#a3e635', win: '#e879f9', dim: '#facc15', text: '#e2e8f0', sub: '#94a3b8',
    anglePill: '#a3e635', angleText: '#0a0f17', item: '#fb923c', photo: '#c084fc'
  }
};

export function createPlan2D(host, { getProject, onSelectRoom, onWallTap, onStatus }) {
  const canvas = document.createElement('canvas');
  canvas.id = 'plan2d';
  Object.assign(canvas.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', display: 'none', touchAction: 'none', zIndex: '5' });
  host.appendChild(canvas);
  const ctx = canvas.getContext('2d');
  const view = { s: 60, x: 0, y: 0 }; // px / m, dịch chuyển
  let theme = 'blue';
  let visible = false;
  let dpr = 1;

  const W = () => canvas.clientWidth, H = () => canvas.clientHeight;
  const toS = (x, z) => [x * view.s + view.x, z * view.s + view.y];
  const toW = (sx, sy) => ({ x: (sx - view.x) / view.s, z: (sy - view.y) / view.s });

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, W() * dpr); canvas.height = Math.max(1, H() * dpr);
  }

  function fit(onlyActive = false) {
    const p = getProject();
    const rs = onlyActive ? p.rooms.filter((r) => r.id === p.activeRoomId) : p.rooms;
    const pts = [];
    rs.forEach((r) => offsetPolygon(r.points, r.wallThickness || 0.2).forEach((q) => pts.push({ x: q.x + r.ox, z: q.z + r.oz })));
    if (!pts.length) return;
    const b = bbox(pts);
    const pad = 70;
    view.s = Math.max(8, Math.min((W() - 2 * pad) / Math.max(b.w, 0.5), (H() - 2 * pad - 50) / Math.max(b.d, 0.5)));
    view.x = W() / 2 - ((b.minX + b.maxX) / 2) * view.s;
    view.y = (H() + 50) / 2 - ((b.minZ + b.maxZ) / 2) * view.s;
  }

  function pill(text, x, y, bg, fg, font = '600 11px system-ui, sans-serif') {
    ctx.font = font;
    const w = ctx.measureText(text).width + 10;
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x - w / 2, y - 9, w, 18, 9) : ctx.rect(x - w / 2, y - 9, w, 18);
    ctx.fill();
    ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, x, y + 0.5);
  }

  function textAlong(text, x, y, ux, uy, color, font) {
    let ang = Math.atan2(uy, ux);
    if (ang > Math.PI / 2 || ang <= -Math.PI / 2) ang += Math.PI;
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
    ctx.font = font; ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(text, 0, 0); ctx.restore();
  }

  function dim(a, b, nx, ny, off, label, T, small = false) {
    const ax = a[0] + nx * off, ay = a[1] + ny * off, bx = b[0] + nx * off, by = b[1] + ny * off;
    const L = Math.hypot(bx - ax, by - ay);
    if (L < 14) return;
    ctx.strokeStyle = T.dim; ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(a[0] + nx * 4, a[1] + ny * 4); ctx.lineTo(ax + nx * 4, ay + ny * 4);
    ctx.moveTo(b[0] + nx * 4, b[1] + ny * 4); ctx.lineTo(bx + nx * 4, by + ny * 4);
    ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
    const ux = (bx - ax) / L, uy = (by - ay) / L, t = 4;
    [[ax, ay], [bx, by]].forEach(([px, py]) => { ctx.moveTo(px - (ux + nx) * t, py - (uy + ny) * t); ctx.lineTo(px + (ux + nx) * t, py + (uy + ny) * t); });
    ctx.stroke();
    const font = `${small ? 500 : 600} ${small ? 10 : 11.5}px system-ui, sans-serif`;
    ctx.font = font;
    if (ctx.measureText(label).width > L - 4 && small) return;
    textAlong(label, (ax + bx) / 2 + nx * 8, (ay + by) / 2 + ny * 8, ux, uy, T.dim, font);
  }

  function render() {
    if (!visible) return;
    const p = getProject();
    const T = THEMES[theme];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = T.bg; ctx.fillRect(0, 0, W(), H());
    // Lưới 0.1 m / 1 m
    const step = view.s >= 120 ? 0.1 : view.s >= 25 ? 0.5 : 1;
    const x0 = Math.floor(toW(0, 0).x / step) * step, x1 = toW(W(), 0).x;
    const z0 = Math.floor(toW(0, 0).z / step) * step, z1 = toW(0, H()).z;
    ctx.lineWidth = 1;
    for (let x = x0; x <= x1; x += step) { const sx = Math.round(toS(x, 0)[0]) + 0.5; ctx.strokeStyle = Math.abs(x - Math.round(x)) < 1e-6 ? T.grid5 : T.grid; ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, H()); ctx.stroke(); }
    for (let z = z0; z <= z1; z += step) { const sy = Math.round(toS(0, z)[1]) + 0.5; ctx.strokeStyle = Math.abs(z - Math.round(z)) < 1e-6 ? T.grid5 : T.grid; ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(W(), sy); ctx.stroke(); }

    p.rooms.forEach((r) => {
      const pts = r.points;
      if (!pts || pts.length < 3) return;
      const active = r.id === p.activeRoomId;
      const P = (q) => toS(q.x + r.ox, q.z + r.oz);
      const E = edges(pts);
      const t = r.wallThickness || 0.2;
      const outer = offsetPolygon(pts, t);
      // Sàn (vật liệu nếu có, ở kiểu xanh)
      ctx.beginPath(); pts.forEach((q, i) => { const s = P(q); i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]); }); ctx.closePath();
      const fc = theme === 'blue' ? floorCanvas(r.floorMat) : null;
      if (fc) {
        const pat = ctx.createPattern(fc, 'repeat');
        const k = (floorInfo(r.floorMat).size * view.s) / fc.width;
        pat.setTransform(new DOMMatrix([k, 0, 0, k, view.x + r.ox * view.s, view.y + r.oz * view.s]));
        ctx.fillStyle = pat; ctx.globalAlpha = active ? 0.85 : 0.6; ctx.fill(); ctx.globalAlpha = 1;
      } else { ctx.fillStyle = active ? T.floorActive : T.floor; ctx.fill(); }

      // Tường
      E.forEach((e, i) => {
        const at = (s, off = 0) => P({ x: e.a.x + e.ux * s + e.nx * off, z: e.a.z + e.uz * s + e.nz * off });
        const ops = (r.openings || []).filter((o) => o.wall === i);
        solidSpans(e.len, ops).forEach(([s0, s1]) => {
          const oA = s0 <= 1e-9 ? P(outer[i]) : at(s0, t);
          const oB = s1 >= e.len - 1e-9 ? P(outer[(i + 1) % pts.length]) : at(s1, t);
          const quad = [at(s0), at(s1), oB, oA];
          ctx.beginPath(); quad.forEach((q, k) => (k ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.closePath();
          if (T.wall) { ctx.fillStyle = active ? T.wall : '#64748b'; ctx.fill(); }
          ctx.strokeStyle = T.wallLine; ctx.lineWidth = theme === 'cad' ? 1.4 : 1; ctx.stroke();
        });
        ops.forEach((o) => {
          const s0 = Math.max(0, o.offset), s1 = Math.min(e.len, o.offset + o.width);
          ctx.lineWidth = 1.4;
          if (o.type === 'window') {
            ctx.strokeStyle = T.win;
            ctx.beginPath();
            [0, 0.5, 1].forEach((k) => { const a = at(s0, t * k), b = at(s1, t * k); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); });
            ctx.stroke();
          } else {
            ctx.strokeStyle = T.door;
            const hs = o.hinge === 'end' ? s1 : s0;
            const h = at(hs);
            const leaf = P({ x: e.a.x + e.ux * hs - e.nx * o.width, z: e.a.z + e.uz * hs - e.nz * o.width });
            const closed = at(o.hinge === 'end' ? s0 : s1);
            const a1 = Math.atan2(leaf[1] - h[1], leaf[0] - h[0]);
            const a2 = Math.atan2(closed[1] - h[1], closed[0] - h[0]);
            let da = a2 - a1; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
            ctx.beginPath(); ctx.moveTo(h[0], h[1]); ctx.lineTo(leaf[0], leaf[1]);
            ctx.arc(h[0], h[1], o.width * view.s, a1, a1 + da, da < 0); ctx.stroke();
          }
        });
        // Kích thước từng tường (mm) phía ngoài
        const a = P(e.a), b = P(e.b);
        const nx = e.nx, ny = e.nz; // trục màn hình trùng hướng x,z
        dim(a, b, nx, ny, t * view.s + 16, String(Math.round(e.len * 1000)), T);
        if (active && ops.length) {
          const cuts = [0];
          ops.slice().sort((m, n) => m.offset - n.offset).forEach((o) => cuts.push(Math.max(0, o.offset), Math.min(e.len, o.offset + o.width)));
          cuts.push(e.len);
          for (let c = 0; c < cuts.length - 1; c++) {
            if (cuts[c + 1] - cuts[c] < 0.005) continue;
            dim(at(cuts[c]), at(cuts[c + 1]), nx, ny, t * view.s + 36, String(Math.round((cuts[c + 1] - cuts[c]) * 1000)), T, true);
          }
        }
      });

      // Góc tại từng đỉnh
      if (active) {
        const angs = cornerAngles(pts);
        pts.forEach((q, i) => {
          const s = P(q);
          const prev = E[(i - 1 + pts.length) % pts.length], cur = E[i];
          // đặt nhãn phía trong phòng, theo phân giác
          let bx = -prev.nx - cur.nx, bz = -prev.nz - cur.nz;
          const bl = Math.hypot(bx, bz) || 1;
          bx /= bl; bz /= bl;
          if (angs[i] > 180) { bx = -bx; bz = -bz; }
          ctx.fillStyle = T.anglePill;
          ctx.beginPath(); ctx.arc(s[0], s[1], 3.5, 0, Math.PI * 2); ctx.fill();
          pill(`${angs[i].toFixed(1)}°`, s[0] + bx * 26, s[1] + bz * 26, T.anglePill, T.angleText);
        });
      }

      // Vật thể
      (r.items || []).forEach((it) => {
        const rr = ((it.rot || 0) * Math.PI) / 180, cs = Math.cos(rr), sn = Math.sin(rr);
        ctx.beginPath();
        [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz], k) => {
          const lx = (sx * it.w) / 2, lz = (sz * it.d) / 2;
          const s = P({ x: it.x + lx * cs - lz * sn, z: it.z + lx * sn + lz * cs });
          k ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]);
        });
        ctx.closePath(); ctx.strokeStyle = T.item; ctx.lineWidth = 1; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]);
      });

      // Ghim ảnh
      (r.photos || []).forEach((ph) => {
        if (!Number.isFinite(ph.x)) return;
        const s = P(ph);
        ctx.fillStyle = T.photo; ctx.beginPath(); ctx.arc(s[0], s[1], 5, 0, Math.PI * 2); ctx.fill();
      });

      // Tên phòng + diện tích
      const c = P(centroid(pts));
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = T.text; ctx.font = '700 13px system-ui, sans-serif';
      ctx.fillText(r.name, c[0], c[1] - 8);
      ctx.fillStyle = T.sub; ctx.font = '500 11.5px system-ui, sans-serif';
      ctx.fillText(`${area(pts).toFixed(2)} m² • H ${r.height.toFixed(2)} m`, c[0], c[1] + 9);
    });

    // Thước tỷ lệ
    const m = view.s >= 80 ? 1 : view.s >= 30 ? 2 : 5;
    const x = 16, y = H() - 18;
    ctx.fillStyle = T.text; ctx.fillRect(x, y, m * view.s, 3);
    ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(`${m} m`, x, y - 3);
  }

  // ----- Tương tác: kéo, chụm, chạm -----
  const ptrs = new Map();
  let start = null, pinch = null, moved = false;
  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    moved = false;
    if (ptrs.size === 1) start = { x: e.offsetX, y: e.offsetY, vx: view.x, vy: view.y };
    if (ptrs.size === 2) {
      const [a, b] = [...ptrs.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: view.s, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, vx: view.x, vy: view.y };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!ptrs.has(e.pointerId)) return;
    ptrs.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (ptrs.size === 2 && pinch) {
      const [a, b] = [...ptrs.values()];
      const k = Math.hypot(a.x - b.x, a.y - b.y) / pinch.d;
      const s = Math.max(5, Math.min(800, pinch.s * k));
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      view.x = cx - ((pinch.cx - pinch.vx) / pinch.s) * s;
      view.y = cy - ((pinch.cy - pinch.vy) / pinch.s) * s;
      view.s = s; moved = true; render();
    } else if (ptrs.size === 1 && start) {
      const dx = e.offsetX - start.x, dy = e.offsetY - start.y;
      if (Math.hypot(dx, dy) > 6) moved = true;
      if (moved) { view.x = start.vx + dx; view.y = start.vy + dy; render(); }
    }
  });
  const end = (e) => {
    const wasTap = ptrs.size === 1 && !moved && !pinch;
    ptrs.delete(e.pointerId);
    if (ptrs.size < 2) pinch = null;
    if (wasTap) tap(e.offsetX, e.offsetY);
    if (!ptrs.size) start = null;
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', (e) => { ptrs.delete(e.pointerId); pinch = null; start = null; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k = Math.exp(-e.deltaY * 0.0015);
    const s = Math.max(5, Math.min(800, view.s * k));
    view.x = e.offsetX - ((e.offsetX - view.x) / view.s) * s;
    view.y = e.offsetY - ((e.offsetY - view.y) / view.s) * s;
    view.s = s; render();
  }, { passive: false });
  canvas.addEventListener('dblclick', () => { fit(); render(); });

  function tap(sx, sy) {
    const p = getProject();
    const w = toW(sx, sy);
    // Ưu tiên tường của phòng đang chọn
    const r = p.rooms.find((x) => x.id === p.activeRoomId);
    if (r) {
      const local = { x: w.x - r.ox, z: w.z - r.oz };
      const E = edges(r.points);
      let best = -1, bd = 14 / view.s + (r.wallThickness || 0.2);
      E.forEach((e, i) => {
        const ps = pointSegment(local, e.a, e.b);
        // chỉ tính phía ngoài/tại tường
        if (ps.d < bd) { bd = ps.d; best = i; }
      });
      if (best >= 0 && !pointInPolygon(local, r.points) || (best >= 0 && bd < 8 / view.s)) { onWallTap(r.id, best); return; }
    }
    const hit = p.rooms.find((x) => pointInPolygon({ x: w.x - x.ox, z: w.z - x.oz }, x.points));
    if (hit && hit.id !== p.activeRoomId) onSelectRoom(hit.id);
    else if (!hit) onStatus?.('Chạm vào tường của phòng đang chọn để sửa chiều dài, chạm phòng khác để chọn.');
  }

  return {
    get visible() { return visible; },
    get theme() { return theme; },
    show() { visible = true; canvas.style.display = 'block'; resize(); fit(); render(); },
    hide() { visible = false; canvas.style.display = 'none'; },
    setTheme(t) { theme = t; render(); },
    resize() { if (visible) { resize(); render(); } },
    fit(onlyActive) { fit(onlyActive); render(); },
    render,
    canvas,
    /** Toạ độ màn hình giữa tường i của phòng đang chọn (dùng cho kiểm thử). */
    wallScreen(i) {
      const p = getProject();
      const r = p.rooms.find((x) => x.id === p.activeRoomId);
      const e = r && edges(r.points)[i];
      if (!e) return null;
      const t = (r.wallThickness || 0.2) / 2;
      const [x, y] = toS(r.ox + (e.a.x + e.b.x) / 2 + e.nx * t, r.oz + (e.a.z + e.b.z) / 2 + e.nz * t);
      return { x, y };
    }
  };
}
