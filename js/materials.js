// Vật liệu sàn vẽ bằng canvas (không cần tải ảnh): dùng cho 3D (texture) và 2D (pattern).
// size = kích thước thật (m) mà một ô ảnh 512px thể hiện.

const rand = (seed) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };

function planks(ctx, S, base, light, dark, plankW, plankL, seed) {
  const r = rand(seed);
  ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
  const rows = Math.round(S / plankW);
  for (let row = 0; row < rows; row++) {
    const y = row * plankW;
    let x = -r() * plankL;
    while (x < S) {
      const len = plankL * (0.7 + r() * 0.6);
      const tone = r();
      ctx.fillStyle = tone > 0.66 ? light : tone > 0.33 ? base : dark;
      ctx.fillRect(x, y, len, plankW);
      // vân gỗ
      ctx.strokeStyle = 'rgba(0,0,0,0.08)';
      ctx.lineWidth = 1;
      for (let k = 0; k < 5; k++) {
        const yy = y + 3 + r() * (plankW - 6);
        ctx.beginPath(); ctx.moveTo(x, yy);
        ctx.bezierCurveTo(x + len * 0.3, yy + (r() - 0.5) * 6, x + len * 0.6, yy + (r() - 0.5) * 6, x + len, yy);
        ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(0,0,0,0.35)';
      ctx.strokeRect(x + 0.5, y + 0.5, len - 1, plankW - 1);
      x += len;
    }
  }
}

function tiles(ctx, S, n, base, grout, vein, seed) {
  const r = rand(seed);
  const t = S / n;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const v = Math.floor(r() * 14) - 7;
      ctx.fillStyle = shade(base, v);
      ctx.fillRect(i * t, j * t, t, t);
      if (vein) {
        ctx.strokeStyle = vein; ctx.lineWidth = 1.2;
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          let x = i * t + r() * t, y = j * t;
          ctx.moveTo(x, y);
          for (let s = 0; s < 6; s++) { x += (r() - 0.5) * t * 0.4; y += t / 6; ctx.lineTo(x, y); }
          ctx.stroke();
        }
      }
    }
  }
  ctx.strokeStyle = grout; ctx.lineWidth = 3;
  for (let i = 0; i <= n; i++) {
    ctx.beginPath(); ctx.moveTo(i * t, 0); ctx.lineTo(i * t, S); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(0, i * t); ctx.lineTo(S, i * t); ctx.stroke();
  }
}

function shade(hex, d) {
  const n = parseInt(hex.slice(1), 16);
  const c = (v) => Math.max(0, Math.min(255, v + d));
  return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
}

function concrete(ctx, S, seed) {
  const r = rand(seed);
  ctx.fillStyle = '#9ca3af'; ctx.fillRect(0, 0, S, S);
  for (let k = 0; k < 2600; k++) {
    ctx.fillStyle = `rgba(${r() > 0.5 ? '255,255,255' : '0,0,0'},${0.05 + r() * 0.08})`;
    const s = 1 + r() * 3;
    ctx.fillRect(r() * S, r() * S, s, s);
  }
}

export const FLOORS = [
  { key: 'none', name: 'Trơn', size: 1, color: '#1e3a5f' },
  { key: 'go-soi', name: 'Gỗ sồi', size: 2.4, draw: (c, S) => planks(c, S, '#c8a173', '#d9b88c', '#b58c5d', S / 16, S / 2, 7) },
  { key: 'go-oc-cho', name: 'Gỗ óc chó', size: 2.4, draw: (c, S) => planks(c, S, '#6b4429', '#7d5434', '#563420', S / 16, S / 2, 11) },
  { key: 'gach-600', name: 'Gạch 600', size: 2.4, draw: (c, S) => tiles(c, S, 4, '#e7e2d8', '#bdb6a8', null, 3) },
  { key: 'gach-800', name: 'Gạch 800', size: 3.2, draw: (c, S) => tiles(c, S, 4, '#d6d3d1', '#a8a29e', null, 5) },
  { key: 'da-marble', name: 'Đá marble', size: 3.2, draw: (c, S) => tiles(c, S, 4, '#f1f1ee', '#d6d3d1', 'rgba(120,113,108,0.35)', 9) },
  { key: 'xi-mang', name: 'Xi măng', size: 2, draw: (c, S) => concrete(c, S, 13) }
];

export const WALL_COLORS = ['#f8fafc', '#f5f0e6', '#e7e5e4', '#dbeafe', '#dcfce7', '#fde68a', '#94a3b8'];

const cache = new Map();
/** Canvas 512px của vật liệu (null cho 'none'). */
export function floorCanvas(key) {
  const f = FLOORS.find((x) => x.key === key);
  if (!f || !f.draw) return null;
  if (cache.has(key)) return cache.get(key);
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  f.draw(c.getContext('2d'), S);
  cache.set(key, c);
  return c;
}
export function floorInfo(key) {
  return FLOORS.find((x) => x.key === key) || FLOORS[0];
}
