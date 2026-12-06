import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import {
  edges, offsetPolygon, centroid, bbox, quantities, orthogonalize, normalizePolygon, polygonFromWalls,
  setEdgeLength, rectPolygon, validateOpenings, area, cornerAngles, angleAt, pointInPolygon
} from './geometry.js';
import { db, uid, newRoom, newProject, migrateProject, settings } from './store.js';
import { MODELS, analyzeRoomImages, analyzeWithSampler, readMeasureShot } from './claude.js';
import { FLOORS, WALL_COLORS, floorCanvas, floorInfo } from './materials.js';
import { createPlan2D } from './plan2d.js';
import { inClaude, saveFile, ask, confirmBox, claudeSampler, cloudStore } from './platform.js';
import { buildDXF, dxfFileName } from './export-dxf.js';
import { buildPDF } from './export-pdf.js';

// ======================= TIỆN ÍCH =======================
const $ = (id) => document.getElementById(id);
const statusBar = $('status-bar');
const snapBadge = $('snap-badge');
const setStatus = (msg) => { statusBar.textContent = msg; };
const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (el, def) => { const v = parseFloat($(el).value); return Number.isFinite(v) ? v : def; };
const slug = (s) => String(s || 'du-an').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'du-an';

async function download(data, name, okMsg) {
  const r = await saveFile(name, data);
  setStatus(r.ok ? `${okMsg || 'Đã lưu file'}: ${r.name}` : r.msg);
}

// ======================= TRẠNG THÁI =======================
let project = null;
const photoBlobs = new Map(); // id -> { dataUrl, thumb } (để hoàn tác không cần chụp lại ảnh)
const history = [];
const state = {
  mode: 'view', // view | measure | draw | edit | pin | wallTap
  pendingStart: null,
  currentSnap: null,
  drawPts: [],
  dragIdx: -1,
  pinPhotoId: null,
  mesh: null
};
// Đi dạo 3D (góc nhìn người đứng trong phòng)
const walk = { on: false, yaw: 0, pitch: 0, keys: new Set(), pad: { f: 0, s: 0 }, saved: null, last: 0 };
let sampler = null; // Claude trong trang (không cần API key)
const room = () => project.rooms.find((r) => r.id === project.activeRoomId) || project.rooms[0];

const snapshotReplacer = (k, v) => (k === 'dataUrl' || k === 'thumb' ? undefined : v);
function pushHistory() {
  history.push(JSON.stringify(project, snapshotReplacer));
  if (history.length > 40) history.shift();
}
function undo() {
  const snap = history.pop();
  if (!snap) { setStatus('Không còn thao tác để hoàn tác.'); return; }
  project = JSON.parse(snap);
  project.rooms.forEach((r) => r.photos.forEach((ph) => Object.assign(ph, photoBlobs.get(ph.id) || {})));
  saveSoon(); renderAll();
  setStatus('Đã hoàn tác.');
}
/** Mọi thay đổi dữ liệu đi qua đây: lưu lịch sử → sửa → lưu DB → vẽ lại. */
function mutate(fn, msg, { rebuild = true } = {}) {
  pushHistory();
  fn();
  project.updatedAt = Date.now();
  saveSoon();
  if (rebuild) renderAll();
  if (msg) setStatus(msg);
}
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try { await db.put(project); settings.set('lastProject', project.id); }
    catch (e) { setStatus(`Không lưu được vào thiết bị: ${e.message}`); }
    saveCloudSoon();
  }, 500);
}
let cloudTimer = null;
function saveCloudSoon() {
  clearTimeout(cloudTimer);
  const p = project;
  cloudTimer = setTimeout(() => {
    cloudStore().then((c) => c?.put(p)).catch((e) => console.warn('cloud save', e));
  }, 1500);
}

// ======================= TABS / SHEET =======================
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.remove('active'));
    btn.classList.add('active');
    $(btn.dataset.tab).classList.add('active');
    $('sidebar').classList.remove('collapsed');
    onResize();
  });
});
$('btnToggleSheet').addEventListener('click', () => {
  const sb = $('sidebar');
  sb.classList.toggle('collapsed');
  $('btnToggleSheet').textContent = sb.classList.contains('collapsed') ? 'Mở rộng' : 'Thu gọn';
  setTimeout(onResize, 260);
});

// ======================= THREE.JS =======================
const container = $('viewer-wrap');
const scene = new THREE.Scene();
const BG = new THREE.Color(0x0b1120);
scene.background = BG;
const camera = new THREE.PerspectiveCamera(50, container.clientWidth / container.clientHeight, 0.02, 200);
camera.position.set(7, 6, 8);
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(container.clientWidth, container.clientHeight);
renderer.xr.enabled = true;
container.appendChild(renderer.domElement);
const labelRenderer = new CSS2DRenderer();
labelRenderer.setSize(container.clientWidth, container.clientHeight);
Object.assign(labelRenderer.domElement.style, { position: 'absolute', top: '0', pointerEvents: 'none' });
container.appendChild(labelRenderer.domElement);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.08;

// Mặt bằng 2D (chạm 1 lần để chuyển 2D ⇄ 3D)
const plan2d = createPlan2D(container, {
  getProject: () => project,
  onSelectRoom: (id) => { project.activeRoomId = id; saveSoon(); renderAll(); setStatus(`Đang chọn: ${room().name}`); },
  onWallTap: (roomId, i) => editWallLength(i),
  onStatus: setStatus
});
window.__planWallScreen = (i) => plan2d.wallScreen(i);
async function editWallLength(i) {
  const r = room();
  const e = edges(r.points)[i];
  if (!e) return;
  const v = await ask(`Chiều dài T${i + 1} (mm), đo bằng thước laser:`, String(Math.round(e.len * 1000)));
  if (v === null) return;
  let mm = parseFloat(String(v).replace(',', '.'));
  if (!(mm > 0)) { setStatus('Chiều dài không hợp lệ.'); return; }
  if (mm < 50) mm *= 1000; // nhập theo mét
  mutate(() => { r.points = setEdgeLength(r.points, i, mm / 1000); }, `Đã đặt T${i + 1} = ${Math.round(mm)} mm.`);
}

scene.add(new THREE.AmbientLight(0xffffff, 0.85));
const dirLight = new THREE.DirectionalLight(0xffffff, 0.9);
dirLight.position.set(6, 12, 8);
scene.add(dirLight);
const grid = new THREE.GridHelper(60, 60, 0x334155, 0x1e293b);
grid.position.y = -0.003;
scene.add(grid);

const roomsGroup = new THREE.Group();
const measuresGroup = new THREE.Group();
const draftGroup = new THREE.Group();
const meshGroup = new THREE.Group();
scene.add(roomsGroup, measuresGroup, draftGroup, meshGroup);

const snapMarker = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 16), new THREE.MeshBasicMaterial({ color: 0xef4444, depthTest: false }));
snapMarker.visible = false; snapMarker.renderOrder = 999;
scene.add(snapMarker);
const previewLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
  new THREE.LineDashedMaterial({ color: 0x10b981, dashSize: 0.1, gapSize: 0.06, depthTest: false }));
previewLine.visible = false; previewLine.renderOrder = 998;
scene.add(previewLine);
const previewDiv = document.createElement('div');
previewDiv.className = 'label-measure';
const previewLabel = new CSS2DObject(previewDiv);
previewLabel.visible = false;
scene.add(previewLabel);

function clearGroup(group) {
  while (group.children.length) {
    const obj = group.children[0];
    obj.traverse((c) => {
      if (c.element?.parentNode) c.element.parentNode.removeChild(c.element);
      if (c.geometry) c.geometry.dispose();
      if (c.material && !c.material.userData?.shared) (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => m.dispose());
    });
    group.remove(obj);
  }
}
function label(parent, pos, html, className) {
  const div = document.createElement('div');
  div.className = className;
  div.innerHTML = html;
  const obj = new CSS2DObject(div);
  obj.position.copy(pos);
  parent.add(obj);
  return obj;
}
function lineLoop(pts3, color, opts = {}) {
  const g = new THREE.BufferGeometry().setFromPoints(pts3);
  const l = new THREE.LineLoop(g, new THREE.LineBasicMaterial({ color, transparent: opts.opacity < 1, opacity: opts.opacity ?? 1 }));
  return l;
}
function lineSeg(a, b, color) {
  return new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineBasicMaterial({ color }));
}

/** Hình học tường có khoét cửa: trả về BufferGeometry trong toạ độ phòng. */
function wallGeometry(e, h, ops) {
  const L = e.len;
  const shape = new THREE.Shape();
  shape.moveTo(0, 0);
  const doors = ops.filter((o) => (o.sill || 0) < 0.01).map((o) => ({ s0: Math.max(0.001, o.offset), s1: Math.min(L - 0.001, o.offset + o.width), top: Math.min(h - 0.01, o.height) }))
    .filter((d) => d.s1 > d.s0).sort((a, b) => a.s0 - b.s0);
  let cur = 0;
  doors.forEach((d) => {
    if (d.s0 < cur) return;
    shape.lineTo(d.s0, 0); shape.lineTo(d.s0, d.top); shape.lineTo(d.s1, d.top); shape.lineTo(d.s1, 0);
    cur = d.s1;
  });
  shape.lineTo(L, 0); shape.lineTo(L, h); shape.lineTo(0, h); shape.lineTo(0, 0);
  ops.filter((o) => (o.sill || 0) >= 0.01).forEach((o) => {
    const s0 = Math.max(0.01, o.offset), s1 = Math.min(L - 0.01, o.offset + o.width);
    const v0 = Math.max(0.01, o.sill), v1 = Math.min(h - 0.01, o.sill + o.height);
    if (s1 <= s0 || v1 <= v0) return;
    const hole = new THREE.Path();
    hole.moveTo(s0, v0); hole.lineTo(s1, v0); hole.lineTo(s1, v1); hole.lineTo(s0, v1); hole.lineTo(s0, v0);
    shape.holes.push(hole);
  });
  const g = new THREE.ShapeGeometry(shape);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const u = pos.getX(i), v = pos.getY(i);
    pos.setXYZ(i, e.a.x + u * e.ux, v, e.a.z + u * e.uz);
  }
  g.computeVertexNormals();
  return g;
}

const texCache = new Map();
function floorTexture(key) {
  if (!key || key === 'none') return null;
  if (texCache.has(key)) return texCache.get(key);
  const c = floorCanvas(key);
  if (!c) return null;
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  const sz = floorInfo(key).size;
  t.repeat.set(1 / sz, 1 / sz);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  texCache.set(key, t);
  return t;
}

function buildRoomObject(r, active) {
  const g = new THREE.Group();
  g.position.set(r.ox, 0, r.oz);
  g.userData.roomId = r.id;
  const pts = r.points;
  if (!pts || pts.length < 3) return g;
  const h = r.height;
  const E = edges(pts);
  const t = r.wallThickness || 0.2;

  // Sàn
  const fs = new THREE.Shape(pts.map((p) => new THREE.Vector2(p.x, -p.z)));
  const tex = floorTexture(r.floorMat);
  const floor = new THREE.Mesh(new THREE.ShapeGeometry(fs), new THREE.MeshStandardMaterial({
    color: tex ? 0xffffff : (active ? 0x1e3a5f : 0x1e293b), map: tex, roughness: 0.85, side: THREE.DoubleSide
  }));
  floor.rotation.x = -Math.PI / 2;
  floor.userData = { kind: 'floor', roomId: r.id };
  g.add(floor);

  // Tường
  const solid = walk.on;
  const wallMat = solid
    ? new THREE.MeshStandardMaterial({ color: new THREE.Color(r.wallColor || '#f1f5f9'), emissive: new THREE.Color(r.wallColor || '#f1f5f9').multiplyScalar(0.35), roughness: 0.95, side: THREE.DoubleSide })
    : new THREE.MeshStandardMaterial({
      color: r.wallColor ? new THREE.Color(r.wallColor) : (active ? 0x94a3b8 : 0x64748b), transparent: true, opacity: active ? 0.32 : 0.16, side: THREE.DoubleSide, depthWrite: false
    });
  if (solid) {
    const ceil = new THREE.Mesh(new THREE.ShapeGeometry(fs), new THREE.MeshStandardMaterial({ color: 0xf8fafc, side: THREE.DoubleSide }));
    ceil.rotation.x = -Math.PI / 2; ceil.position.y = h;
    g.add(ceil);
  }
  E.forEach((e, i) => {
    const ops = (r.openings || []).filter((o) => o.wall === i);
    const wm = new THREE.Mesh(wallGeometry(e, h, ops), wallMat);
    wm.userData = { kind: 'wall', roomId: r.id, wall: i };
    g.add(wm);
    // Khung cửa
    ops.forEach((o) => {
      const s0 = o.offset, s1 = o.offset + o.width, v0 = o.sill || 0, v1 = v0 + o.height;
      const inset = -0.01;
      const P = (s, v) => new THREE.Vector3(e.a.x + e.ux * s + e.nx * inset, v, e.a.z + e.uz * s + e.nz * inset);
      g.add(lineLoop([P(s0, v0), P(s1, v0), P(s1, v1), P(s0, v1)], o.type === 'window' ? 0x22d3ee : 0xf59e0b));
      if (o.type === 'window') {
        const gl = new THREE.Mesh(new THREE.PlaneGeometry(o.width, o.height), new THREE.MeshBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false }));
        gl.position.copy(P((s0 + s1) / 2, (v0 + v1) / 2));
        gl.rotation.y = -Math.atan2(e.uz, e.ux);
        g.add(gl);
      }
    });
  });

  // Đường viền: chân tường, đỉnh tường, mép ngoài, cạnh đứng
  const loop = (y, arr = pts) => arr.map((p) => new THREE.Vector3(p.x, y, p.z));
  g.add(lineLoop(loop(0.002), active ? 0x38bdf8 : 0x64748b));
  g.add(lineLoop(loop(h), active ? 0x38bdf8 : 0x475569, { opacity: 0.8 }));
  g.add(lineLoop(loop(0.002, offsetPolygon(pts, t)), 0x475569, { opacity: 0.8 }));
  pts.forEach((p) => g.add(lineSeg(new THREE.Vector3(p.x, 0, p.z), new THREE.Vector3(p.x, h, p.z), active ? 0x38bdf8 : 0x475569)));

  // Nhãn
  const c = centroid(pts);
  const q = quantities(r);
  label(g, new THREE.Vector3(c.x, 0.05, c.z), `${esc(r.name)}<small>${fmt(q.floorArea)} m² • H ${fmt(h)}m</small>`, 'label-room');
  if (active) {
    E.forEach((e, i) => {
      const m = new THREE.Vector3((e.a.x + e.b.x) / 2 + e.nx * (t + 0.3), 0.05, (e.a.z + e.b.z) / 2 + e.nz * (t + 0.3));
      label(g, m, `T${i + 1}: ${Math.round(e.len * 1000)}mm`, 'label-3d');
    });
    // Góc tại từng đỉnh (như app khảo sát: 90.0°, 138.9°...)
    const angs = cornerAngles(pts);
    pts.forEach((p, i) => {
      const prev = E[(i - 1 + pts.length) % pts.length], cur = E[i];
      let bx = -prev.nx - cur.nx, bz = -prev.nz - cur.nz;
      const bl = Math.hypot(bx, bz) || 1;
      const k = angs[i] > 180 ? -0.35 : 0.35;
      label(g, new THREE.Vector3(p.x + (bx / bl) * k, 0.05, p.z + (bz / bl) * k), `${angs[i].toFixed(1)}°`, 'label-angle');
    });
    // Vertex handles khi chỉnh góc
    if (state.mode === 'edit') {
      pts.forEach((p, i) => {
        const s = new THREE.Mesh(new THREE.SphereGeometry(0.09, 16, 16), new THREE.MeshBasicMaterial({ color: i === state.dragIdx ? 0xfacc15 : 0xef4444, depthTest: false }));
        s.position.set(p.x, 0.02, p.z); s.renderOrder = 997;
        g.add(s);
      });
    }
  }

  // Vật thể
  (r.items || []).forEach((it) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(it.w, it.h, it.d),
      new THREE.MeshStandardMaterial({ color: 0xf59e0b, transparent: true, opacity: active ? 0.8 : 0.4, roughness: 0.5 }));
    mesh.position.set(it.x, it.h / 2, it.z);
    mesh.rotation.y = -((it.rot || 0) * Math.PI) / 180;
    const edgesL = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry), new THREE.LineBasicMaterial({ color: 0xfef08a }));
    mesh.add(edgesL);
    mesh.userData = { kind: 'item', roomId: r.id };
    g.add(mesh);
    if (active) label(g, new THREE.Vector3(it.x, it.h + 0.12, it.z), `${esc(it.name)} ${fmt(it.w)}×${fmt(it.d)}×${fmt(it.h)}`, 'label-3d');
  });

  // Ghim ảnh
  (r.photos || []).forEach((ph) => {
    if (!Number.isFinite(ph.x)) return;
    const pin = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.25, 12), new THREE.MeshBasicMaterial({ color: 0x7c3aed }));
    pin.rotation.x = Math.PI; pin.position.set(ph.x, 0.14, ph.z);
    g.add(pin);
    label(g, new THREE.Vector3(ph.x, 0.4, ph.z), photoLabel(ph.id), 'label-photo');
  });
  return g;
}

function photoLabel(id) {
  // Đánh số liên tục toàn dự án, khớp với PDF
  let n = 0;
  for (const r of project.rooms) for (const ph of r.photos) { n++; if (ph.id === id) return `P${n}`; }
  return 'P';
}

function renderScene() {
  clearGroup(roomsGroup);
  project.rooms.forEach((r) => roomsGroup.add(buildRoomObject(r, r.id === project.activeRoomId)));
  renderMeasures3D();
  renderDraft();
}

function renderMeasures3D() {
  clearGroup(measuresGroup);
  const r = room();
  measuresGroup.position.set(r.ox, 0, r.oz);
  r.measures.forEach((m, idx) => {
    const p1 = new THREE.Vector3(m.p1.x, m.p1.y, m.p1.z), p2 = new THREE.Vector3(m.p2.x, m.p2.y, m.p2.z);
    [p1, p2].forEach((p) => {
      const d = new THREE.Mesh(new THREE.SphereGeometry(0.04, 12, 12), new THREE.MeshBasicMaterial({ color: 0x10b981 }));
      d.position.copy(p); measuresGroup.add(d);
    });
    measuresGroup.add(lineSeg(p1, p2, 0x10b981));
    const dx = Math.abs(p2.x - p1.x), dy = Math.abs(p2.y - p1.y), dz = Math.abs(p2.z - p1.z);
    label(measuresGroup, p1.clone().lerp(p2, 0.5), `M${idx + 1}: ${Math.round(m.dist * 1000)}mm <span style="opacity:.75">(ΔX ${fmt(dx)} ΔY ${fmt(dy)} ΔZ ${fmt(dz)})</span>`, 'label-measure');
  });
}

function renderDraft() {
  clearGroup(draftGroup);
  if (state.mode !== 'draw' || !state.drawPts.length) return;
  const r = room();
  draftGroup.position.set(r.ox, 0, r.oz);
  const v = state.drawPts.map((p) => new THREE.Vector3(p.x, 0.01, p.z));
  draftGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(v), new THREE.LineBasicMaterial({ color: 0xfacc15 })));
  state.drawPts.forEach((p, i) => {
    const s = new THREE.Mesh(new THREE.SphereGeometry(i === 0 ? 0.09 : 0.06, 12, 12), new THREE.MeshBasicMaterial({ color: i === 0 ? 0x22c55e : 0xfacc15, depthTest: false }));
    s.position.set(p.x, 0.01, p.z); s.renderOrder = 996;
    draftGroup.add(s);
  });
}

// ======================= PANEL UI =======================
function renderRoomSelect() {
  const sel = $('roomSelect');
  sel.innerHTML = project.rooms.map((r) => `<option value="${r.id}" ${r.id === project.activeRoomId ? 'selected' : ''}>${esc(r.name)} — ${fmt(area(r.points))} m²</option>`).join('');
}

function renderProjectForm() {
  $('prjName').value = project.name || '';
  $('prjAddress').value = project.address || '';
  $('prjClient').value = project.client || '';
  $('prjSurveyor').value = project.surveyor || '';
  const r = room();
  $('roomName').value = r.name;
  $('roomOX').value = r.ox;
  $('roomOZ').value = r.oz;
  $('roomNotes').value = r.notes || '';
}

async function renderProjectList() {
  const list = await db.list().catch(() => []);
  if (!list.find((p) => p.id === project.id)) list.unshift({ id: project.id, name: project.name, rooms: project.rooms.length });
  $('projectSelect').innerHTML = list.map((p) => `<option value="${p.id}" ${p.id === project.id ? 'selected' : ''}>${esc(p.name)} (${p.rooms} phòng)</option>`).join('');
}

function renderPlanPanel() {
  const r = room();
  const q = quantities(r);
  $('roomKpi').innerHTML = `
    <span>DT sàn: <b>${fmt(q.floorArea)} m²</b></span><span>Chu vi: <b>${fmt(q.perimeter)} m</b></span>
    <span>Thể tích: <b>${fmt(q.volume)} m³</b></span><span>Tường thực: <b>${fmt(q.wallNet)} m²</b></span>
    <span>Cửa đi/sổ: <b>${q.doors}/${q.windows}</b></span><span>Len chân tường: <b>${fmt(q.skirting)} m</b></span>`;
  $('roomWarn').textContent = validateOpenings(r).join(' • ');
  $('roomH').value = r.height;
  $('roomT').value = Math.round((r.wallThickness || 0.2) * 1000);

  const E = edges(r.points);
  $('wallsBody').innerHTML = E.map((e, i) => `<tr>
      <td>T${i + 1}</td>
      <td><input type="number" step="0.005" value="${e.len.toFixed(3)}" data-wall-len="${i}" /></td>
      <td><button class="secondary" data-add-op="door" data-wall="${i}">+Cửa</button> <button class="secondary" data-add-op="window" data-wall="${i}">+Sổ</button></td>
    </tr>`).join('');

  $('openingsBody').innerHTML = r.openings.map((o, k) => `<tr data-op="${k}">
      <td><select data-f="type"><option value="door" ${o.type === 'door' ? 'selected' : ''}>Đi</option><option value="window" ${o.type === 'window' ? 'selected' : ''}>Sổ</option></select></td>
      <td><select data-f="wall">${E.map((_, i) => `<option value="${i}" ${o.wall === i ? 'selected' : ''}>${i + 1}</option>`).join('')}</select></td>
      <td><input type="number" step="0.01" data-f="offset" value="${o.offset.toFixed(2)}" /></td>
      <td><input type="number" step="0.01" data-f="width" value="${o.width.toFixed(2)}" /></td>
      <td><input type="number" step="0.01" data-f="height" value="${o.height.toFixed(2)}" /></td>
      <td><input type="number" step="0.01" data-f="sill" value="${(o.sill || 0).toFixed(2)}" /></td>
      <td><button class="danger" data-del-op="${k}">✕</button></td>
    </tr>`).join('') || '<tr><td colspan="7" class="hint">Chưa có cửa. Bấm +Cửa/+Sổ ở bảng tường hoặc chạm vào tường trên 3D.</td></tr>';

  $('itemsList').innerHTML = '';
  r.items.forEach((it, idx) => {
    const row = document.createElement('div');
    row.className = 'item-row';
    row.innerHTML = `<span><b>${esc(it.name)}</b> ${fmt(it.w)}×${fmt(it.d)}×${fmt(it.h)}m @(${fmt(it.x)}, ${fmt(it.z)})</span>`;
    const del = document.createElement('button');
    del.className = 'danger'; del.textContent = 'Xóa';
    del.onclick = () => mutate(() => r.items.splice(idx, 1), `Đã xóa "${it.name}".`);
    row.appendChild(del);
    $('itemsList').appendChild(row);
  });
}

function renderMeasureList() {
  const r = room();
  const el = $('measuresList');
  el.innerHTML = '';
  const rows = [
    ...r.measures.map((m, i) => ({ t: `<b>M${i + 1}:</b> ${Math.round(m.dist * 1000)} mm`, del: () => r.measures.splice(i, 1) })),
    ...r.arTapes.map((m, i) => ({ t: `<b>A${i + 1} (AR):</b> ${Math.round(m.dist * 1000)} mm ${esc(m.label || '')}`, del: () => r.arTapes.splice(i, 1) }))
  ];
  rows.forEach((row) => {
    const d = document.createElement('div');
    d.className = 'item-row';
    d.innerHTML = `<span>${row.t}</span>`;
    const b = document.createElement('button');
    b.className = 'danger'; b.textContent = 'Xóa';
    b.onclick = () => mutate(row.del, 'Đã xóa số đo.');
    d.appendChild(b);
    el.appendChild(d);
  });
}

function renderPhotos() {
  const r = room();
  $('photoGrid').innerHTML = r.photos.map((ph) => `<figure data-photo="${ph.id}">
      <img src="${ph.thumb || ph.dataUrl}" alt="" loading="lazy" />
      <span class="tag">${photoLabel(ph.id)}${Number.isFinite(ph.x) ? '' : ' ⚠'}</span>
      <figcaption>${esc(ph.note || new Date(ph.takenAt).toLocaleString('vi-VN'))}</figcaption>
    </figure>`).join('') || '<div class="hint" style="grid-column:1/-1">Chưa có ảnh nào trong phòng này.</div>';
}

function renderMaterials() {
  const r = room();
  $('floorSwatches').innerHTML = FLOORS.map((f) => {
    const c = floorCanvas(f.key);
    const bg = c ? `url(${swatchUrl(f.key, c)})` : f.color;
    return `<button class="swatch${(r.floorMat || 'none') === f.key ? ' on' : ''}" data-floor="${f.key}" title="${esc(f.name)}"><i style="background:${bg};background-size:cover"></i><span>${esc(f.name)}</span></button>`;
  }).join('');
  $('wallSwatches').innerHTML = ['', ...WALL_COLORS].map((c) => `<button class="swatch small${(r.wallColor || '') === c ? ' on' : ''}" data-wallc="${c}" title="${c || 'Mặc định'}"><i style="background:${c || 'linear-gradient(135deg,#64748b 50%,#94a3b8 50%)'}"></i></button>`).join('');
}
const swatchCache = new Map();
function swatchUrl(key, c) {
  if (!swatchCache.has(key)) { const t = document.createElement('canvas'); t.width = t.height = 96; t.getContext('2d').drawImage(c, 0, 0, 96, 96); swatchCache.set(key, t.toDataURL('image/jpeg', 0.8)); }
  return swatchCache.get(key);
}
$('floorSwatches').addEventListener('click', (e) => {
  const b = e.target.closest('[data-floor]'); if (!b) return;
  mutate(() => { room().floorMat = b.dataset.floor; }, `Sàn: ${floorInfo(b.dataset.floor).name}.`);
});
$('wallSwatches').addEventListener('click', (e) => {
  const b = e.target.closest('[data-wallc]'); if (!b) return;
  mutate(() => { room().wallColor = b.dataset.wallc || ''; }, 'Đã đổi màu tường.');
});
$('btnMatAll').addEventListener('click', () => {
  const src = room();
  mutate(() => project.rooms.forEach((r) => { r.floorMat = src.floorMat; r.wallColor = src.wallColor; }), 'Đã áp vật liệu cho tất cả các phòng.');
});

function renderAll() {
  renderRoomSelect();
  renderProjectForm();
  renderPlanPanel();
  renderMeasureList();
  renderPhotos();
  renderMaterials();
  renderScene();
  if (plan2d.visible) plan2d.render();
}

// ---------- Sự kiện panel ----------
$('roomSelect').addEventListener('change', (e) => {
  project.activeRoomId = e.target.value;
  saveSoon(); renderAll(); fitView();
});
$('btnAddRoom').addEventListener('click', async () => {
  const name = await ask('Tên phòng mới:', `Phòng ${project.rooms.length + 1}`);
  if (name === null) return;
  mutate(() => {
    const r = newRoom(name || `Phòng ${project.rooms.length + 1}`, { ox: nextFreeX(), oz: 0 });
    project.rooms.push(r);
    project.activeRoomId = r.id;
  }, `Đã thêm "${name}". Quét AR, nhập thước laser hoặc vẽ để tạo mặt bằng.`);
  fitView();
});
function nextFreeX() {
  let maxX = 0;
  project.rooms.forEach((r) => { const b = bbox(r.points); maxX = Math.max(maxX, r.ox + b.maxX + (r.wallThickness || 0.2)); });
  return Math.round((maxX + 0.5) * 100) / 100;
}

const bindProjectField = (id, key) => $(id).addEventListener('change', (e) => mutate(() => { project[key] = e.target.value; }, null, { rebuild: false }));
bindProjectField('prjName', 'name');
bindProjectField('prjAddress', 'address');
bindProjectField('prjClient', 'client');
bindProjectField('prjSurveyor', 'surveyor');
$('prjName').addEventListener('change', () => renderProjectList());
$('roomName').addEventListener('change', (e) => mutate(() => { room().name = e.target.value || 'Phòng'; }));
$('roomNotes').addEventListener('change', (e) => mutate(() => { room().notes = e.target.value; }, null, { rebuild: false }));
['roomOX', 'roomOZ'].forEach((id) => $(id).addEventListener('change', () => mutate(() => {
  room().ox = num('roomOX', 0); room().oz = num('roomOZ', 0);
})));
$('btnDupRoom').addEventListener('click', () => mutate(() => {
  const src = room();
  const copy = JSON.parse(JSON.stringify(src, snapshotReplacer));
  copy.id = uid('room'); copy.name = `${src.name} (bản sao)`; copy.photos = []; copy.ox = nextFreeX();
  copy.openings.forEach((o) => { o.id = uid('op'); });
  project.rooms.push(copy); project.activeRoomId = copy.id;
}, 'Đã nhân bản phòng (không kèm ảnh).'));
$('btnDelRoom').addEventListener('click', async () => {
  if (project.rooms.length <= 1) { setStatus('Dự án cần ít nhất 1 phòng.'); return; }
  if (!(await confirmBox(`Xóa phòng "${room().name}"? (Có thể hoàn tác)`))) return;
  mutate(() => {
    project.rooms = project.rooms.filter((r) => r.id !== project.activeRoomId);
    project.activeRoomId = project.rooms[0].id;
  }, 'Đã xóa phòng.');
});
$('btnAutoArrange').addEventListener('click', () => mutate(() => {
  let x = 0;
  project.rooms.forEach((r) => {
    const b = bbox(offsetPolygon(r.points, r.wallThickness || 0.2));
    r.ox = Math.round((x - b.minX) * 100) / 100; r.oz = 0;
    x += b.w + 0.8;
  });
}, 'Đã xếp các phòng thành hàng (kéo số X/Z để ghép đúng vị trí thực).'));

$('roomH').addEventListener('change', () => mutate(() => { room().height = Math.max(1, num('roomH', 2.8)); }));
$('roomT').addEventListener('change', () => mutate(() => { room().wallThickness = Math.max(0.05, num('roomT', 200) / 1000); }));
$('btnRect').addEventListener('click', async () => {
  const v = await ask('Kích thước phòng chữ nhật Dài × Rộng (m), VD: 5.2 x 3.8', '5 x 4');
  if (!v) return;
  const [w, d] = v.split(/[x×*,; ]+/).map(parseFloat);
  if (!(w > 0 && d > 0)) { setStatus('Kích thước không hợp lệ.'); return; }
  mutate(() => { room().points = rectPolygon(w, d); room().openings = []; }, `Đã tạo phòng ${w} × ${d} m.`);
  fitView();
});
$('btnOrtho').addEventListener('click', () => {
  const r = room();
  const res = orthogonalize(r.points, 10);
  mutate(() => { r.points = res.points.map((p) => ({ x: +p.x.toFixed(4), z: +p.z.toFixed(4) })); },
    `Đã nắn ${res.snapped} cạnh về vuông góc, sai số khép ${Math.round(res.closure * 1000)} mm đã được bình sai.`);
});

$('wallsBody').addEventListener('change', (e) => {
  const i = e.target.dataset.wallLen;
  if (i === undefined) return;
  const v = parseFloat(e.target.value);
  if (!(v > 0.05)) return;
  mutate(() => { room().points = setEdgeLength(room().points, +i, v); }, `Đã đặt T${+i + 1} = ${Math.round(v * 1000)} mm (các tường phía sau được dời theo).`);
});
$('wallsBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-add-op]');
  if (!b) return;
  const wall = +b.dataset.wall;
  const e0 = edges(room().points)[wall];
  addOpening(b.dataset.addOp, wall, e0.len / 2);
});
function addOpening(type, wall, center) {
  const r = room();
  const e = edges(r.points)[wall];
  const w = type === 'door' ? Math.min(0.9, e.len - 0.1) : Math.min(1.2, e.len - 0.1);
  const o = type === 'door'
    ? { id: uid('op'), type, wall, width: w, height: Math.min(2.1, r.height - 0.05), sill: 0 }
    : { id: uid('op'), type, wall, width: w, height: Math.min(1.4, r.height - 1), sill: 0.9 };
  o.offset = Math.max(0, Math.min(e.len - w, center - w / 2));
  mutate(() => r.openings.push(o), `Đã thêm ${type === 'door' ? 'cửa đi' : 'cửa sổ'} trên T${wall + 1}. Sửa kích thước ở bảng "Cửa đi / cửa sổ".`);
}
$('openingsBody').addEventListener('change', (e) => {
  const tr = e.target.closest('[data-op]');
  const f = e.target.dataset.f;
  if (!tr || !f) return;
  const o = room().openings[+tr.dataset.op];
  mutate(() => {
    if (f === 'type') { o.type = e.target.value; if (o.type === 'door') o.sill = 0; }
    else if (f === 'wall') o.wall = +e.target.value;
    else o[f] = Math.max(0, parseFloat(e.target.value) || 0);
  });
});
$('openingsBody').addEventListener('click', (e) => {
  const b = e.target.closest('[data-del-op]');
  if (b) mutate(() => room().openings.splice(+b.dataset.delOp, 1), 'Đã xóa cửa.');
});

$('btnAddItem').addEventListener('click', () => {
  const it = {
    id: uid('it'),
    name: $('itemName').value.trim() || 'Vật thể',
    w: num('itemW', 1), d: num('itemD', 0.6), h: num('itemH', 1),
    x: num('itemX', 1), z: num('itemZ', 0.5), rot: num('itemR', 0)
  };
  mutate(() => room().items.push(it), `Đã thêm "${it.name}".`);
});

// ======================= GÓC NHÌN =======================
function worldBBox(onlyActive = false) {
  const rs = onlyActive ? [room()] : project.rooms;
  const pts = [];
  rs.forEach((r) => r.points.forEach((p) => pts.push({ x: p.x + r.ox, z: p.z + r.oz })));
  const b = bbox(pts.length ? pts : [{ x: 0, z: 0 }, { x: 5, z: 4 }]);
  return { ...b, h: Math.max(...rs.map((r) => r.height)) };
}
function topView(onlyActive = true) {
  const b = worldBBox(onlyActive);
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const span = Math.max(b.w, b.d * camera.aspect) + 2.5;
  camera.position.set(cx, span / (2 * Math.tan((camera.fov * Math.PI) / 360)) * 1.05 + b.h, cz + 0.001);
  controls.target.set(cx, 0, cz);
  controls.update();
}
function isoView(onlyActive = true) {
  const b = worldBBox(onlyActive);
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const s = Math.max(b.w, b.d, 3);
  camera.position.set(cx + s * 0.9, b.h + s * 0.9, cz + s * 1.1);
  controls.target.set(cx, b.h * 0.3, cz);
  controls.update();
}
function fitView() {
  if (plan2d.visible) { plan2d.fit(); return; } if (state.mode === 'draw' || state.mode === 'edit' || state.mode === 'pin') topView(); else isoView(); }
function set2D(on) {
  if (on) {
    if (walk.on) exitWalk();
    if (state.mode !== 'view') setMode('view');
    plan2d.show();
    labelRenderer.domElement.style.display = 'none';
    snapBadge.textContent = 'MẶT BẰNG 2D: chạm tường để nhập chiều dài, chạm phòng để chọn';
  } else {
    plan2d.hide();
    if (!walk.on) labelRenderer.domElement.style.display = '';
    snapBadge.textContent = MODE_TEXT[state.mode];
  }
  $('pill2D3D').innerHTML = on ? '🧊 3D' : '📐 2D';
  $('pill2D3D').classList.toggle('active', on);
  $('pillCad').style.display = on ? '' : 'none';
  settings.set('view2d', on ? '1' : '');
}
$('pill2D3D').addEventListener('click', () => { set2D(!plan2d.visible); if (!plan2d.visible) isoView(false); });
$('pillCad').addEventListener('click', () => {
  const t = plan2d.theme === 'cad' ? 'blue' : 'cad';
  plan2d.setTheme(t);
  settings.set('plan_theme', t);
  $('pillCad').classList.toggle('active', t === 'cad');
});
$('pillWalk').addEventListener('click', () => (walk.on ? exitWalk() : enterWalk()));

// ======================= ĐI DẠO 3D =======================
function enterWalk() {
  const r = room();
  if (!r.points || r.points.length < 3) return;
  if (plan2d.visible) set2D(false);
  if (state.mode !== 'view') setMode('view');
  walk.saved = { pos: camera.position.clone(), target: controls.target.clone(), fov: camera.fov };
  const c = centroid(r.points);
  const E = edges(r.points);
  // Đứng giữa phòng, nhìn về tường dài nhất
  const longest = E.reduce((a, b) => (b.len > a.len ? b : a), E[0]);
  const mx = (longest.a.x + longest.b.x) / 2, mz = (longest.a.z + longest.b.z) / 2;
  walk.yaw = Math.atan2(-(mx - c.x), -(mz - c.z));
  walk.pitch = 0;
  walk.on = true;
  camera.position.set(r.ox + c.x, Math.min(1.6, r.height - 0.2), r.oz + c.z);
  camera.fov = 70; camera.updateProjectionMatrix();
  camera.rotation.order = 'YXZ';
  controls.enabled = false;
  grid.visible = false;
  scene.background = new THREE.Color(0xcfe3f5);
  labelRenderer.domElement.style.display = 'none';
  document.body.classList.add('walking');
  $('pillWalk').classList.add('active');
  snapBadge.textContent = 'ĐI DẠO: kéo để nhìn, giữ nút mũi tên (hoặc W A S D) để đi';
  renderScene();
}
function exitWalk() {
  walk.on = false;
  walk.keys.clear(); walk.pad.f = walk.pad.s = 0;
  if (walk.saved) { camera.position.copy(walk.saved.pos); controls.target.copy(walk.saved.target); camera.fov = walk.saved.fov; camera.updateProjectionMatrix(); }
  camera.rotation.order = 'XYZ';
  camera.up.set(0, 1, 0);
  controls.enabled = true;
  controls.update();
  grid.visible = true;
  scene.background = BG;
  labelRenderer.domElement.style.display = '';
  document.body.classList.remove('walking');
  $('pillWalk').classList.remove('active');
  snapBadge.textContent = MODE_TEXT[state.mode];
  renderScene();
}
function insideAnyRoom(x, z, margin = 0.25) {
  return project.rooms.some((r) => {
    const p = { x: x - r.ox, z: z - r.oz };
    if (!pointInPolygon(p, r.points)) return false;
    return edges(r.points).every((e) => {
      const t = Math.max(0, Math.min(e.len, (p.x - e.a.x) * e.ux + (p.z - e.a.z) * e.uz));
      const d = Math.hypot(p.x - (e.a.x + e.ux * t), p.z - (e.a.z + e.uz * t));
      if (d >= margin) return true;
      // cho đi qua cửa đi
      return (r.openings || []).some((o) => o.type === 'door' && o.wall === e.i && t > o.offset + 0.1 && t < o.offset + o.width - 0.1);
    });
  }) || doorPassage(x, z);
}
function doorPassage(x, z) {
  // Điểm nằm trong ô cửa đi (xuyên qua bề dày tường) → cho phép
  return project.rooms.some((r) => {
    const p = { x: x - r.ox, z: z - r.oz };
    const E = edges(r.points);
    return (r.openings || []).some((o) => {
      if (o.type !== 'door') return false;
      const e = E[o.wall]; if (!e) return false;
      const s = (p.x - e.a.x) * e.ux + (p.z - e.a.z) * e.uz;
      const n = (p.x - e.a.x) * e.nx + (p.z - e.a.z) * e.nz;
      return s > o.offset + 0.1 && s < o.offset + o.width - 0.1 && n > -0.4 && n < (r.wallThickness || 0.2) + 0.4;
    });
  });
}
function walkStep(dt) {
  const k = walk.keys;
  const f = walk.pad.f + (k.has('w') || k.has('arrowup') ? 1 : 0) - (k.has('s') || k.has('arrowdown') ? 1 : 0);
  const sd = walk.pad.s + (k.has('d') ? 1 : 0) - (k.has('a') ? 1 : 0);
  const turn = (k.has('arrowleft') ? 1 : 0) - (k.has('arrowright') ? 1 : 0);
  walk.yaw += turn * dt * 1.6;
  if (f || sd) {
    const sp = 1.3 * dt;
    const fx = -Math.sin(walk.yaw), fz = -Math.cos(walk.yaw);
    const dx = (fx * f - fz * sd) * sp, dz = (fz * f + fx * sd) * sp;
    const P = camera.position;
    if (insideAnyRoom(P.x + dx, P.z + dz)) { P.x += dx; P.z += dz; }
    else if (insideAnyRoom(P.x + dx, P.z)) P.x += dx;
    else if (insideAnyRoom(P.x, P.z + dz)) P.z += dz;
  }
  camera.rotation.set(walk.pitch, walk.yaw, 0);
}
{
  let look = null;
  const el = renderer.domElement;
  el.addEventListener('pointerdown', (e) => { if (!walk.on) return; look = { x: e.clientX, y: e.clientY, yaw: walk.yaw, pitch: walk.pitch, id: e.pointerId }; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointermove', (e) => {
    if (!walk.on || !look || e.pointerId !== look.id) return;
    walk.yaw = look.yaw + (e.clientX - look.x) * 0.005;
    walk.pitch = Math.max(-1.2, Math.min(1.2, look.pitch + (e.clientY - look.y) * 0.005));
  });
  const endLook = () => { look = null; };
  el.addEventListener('pointerup', endLook);
  el.addEventListener('pointercancel', endLook);
  window.addEventListener('keyup', (e) => walk.keys.delete(e.key.toLowerCase()));
  window.addEventListener('blur', () => walk.keys.clear());
  document.querySelectorAll('[data-walk]').forEach((b) => {
    const [axis, val] = b.dataset.walk.split(':');
    const on = (e) => { e.preventDefault(); walk.pad[axis] = +val; b.setPointerCapture?.(e.pointerId); };
    const off = () => { walk.pad[axis] = 0; };
    b.addEventListener('pointerdown', on);
    b.addEventListener('pointerup', off);
    b.addEventListener('pointercancel', off);
    b.addEventListener('lostpointercapture', off);
  });
  $('btnWalkExit').addEventListener('click', exitWalk);
}
$('pillUndo').addEventListener('click', undo);
window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
  if (e.key === 'Escape') { if (walk.on) exitWalk(); else setMode('view'); }
  if (walk.on && !/input|textarea|select/i.test(document.activeElement?.tagName || '')) {
    const k = e.key.toLowerCase();
    if (['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) { walk.keys.add(k); e.preventDefault(); }
  }
});

// ======================= CHẾ ĐỘ TƯƠNG TÁC =======================
const MODE_TEXT = {
  view: 'Chế độ: Xem 3D tự do',
  measure: 'ĐO: chạm điểm 1',
  draw: 'VẼ PHÒNG: chạm các góc, chạm lại góc xanh để khép',
  edit: 'KÉO GÓC: giữ & kéo chấm đỏ',
  pin: 'GHIM ẢNH: chạm vị trí đứng chụp',
  wallTap: 'ĐẶT CỬA: chạm vào tường'
};
const toggleMode = (m) => setMode(state.mode === m ? 'view' : m);
function setMode(m) {
  if (m !== 'view') {
    if (plan2d.visible) set2D(false);
    if (walk.on) exitWalk();
  }
  state.mode = m;
  state.pendingStart = null;
  state.drawPts = [];
  state.dragIdx = -1;
  previewLine.visible = false; previewLabel.visible = false; snapMarker.visible = false;
  controls.enabled = true;
  $('btnToggleMeasure').classList.toggle('active-tool', m === 'measure');
  $('pillMeasure').classList.toggle('active', m === 'measure');
  $('btnDraw').classList.toggle('active-tool', m === 'draw');
  $('btnEditPts').classList.toggle('active-tool', m === 'edit');
  $('wallTap').checked = m === 'wallTap';
  snapBadge.textContent = MODE_TEXT[m];
  if (m === 'draw' || m === 'edit' || m === 'pin') topView();
  renderScene();
}
$('btnToggleMeasure').addEventListener('click', () => toggleMode('measure'));
$('pillMeasure').addEventListener('click', () => toggleMode('measure'));
$('btnDraw').addEventListener('click', () => { toggleMode('draw'); setStatus('Chạm lần lượt các góc tường trên lưới (bắt 1cm, tự bắt thẳng trục). Chạm lại điểm xanh đầu tiên để khép phòng.'); });
$('btnEditPts').addEventListener('click', () => { toggleMode('edit'); setStatus('Giữ và kéo các chấm đỏ để chỉnh góc tường. Chạm giữa cạnh (chấm vàng khi ngắm) để thêm góc mới.'); });
$('wallTap').addEventListener('change', (e) => setMode(e.target.checked ? 'wallTap' : 'view'));
$('btnClearMeasures').addEventListener('click', () => mutate(() => { room().measures = []; }, 'Đã xóa các đường đo.'));

// ---------- Bắt điểm ----------
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

function toLocal(v) { const r = room(); return new THREE.Vector3(v.x - r.ox, v.y, v.z - r.oz); }
function toWorld(v) { const r = room(); return new THREE.Vector3(v.x + r.ox, v.y, v.z + r.oz); }
function screenOf(local) {
  const v = toWorld(local).project(camera);
  const rect = renderer.domElement.getBoundingClientRect();
  return { x: ((v.x + 1) / 2) * rect.width, y: ((-v.y + 1) / 2) * rect.height, ok: v.z < 1 };
}
function setRay(clientX, clientY) {
  const rect = renderer.domElement.getBoundingClientRect();
  ndc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  return { px: clientX - rect.left, py: clientY - rect.top };
}
function floorHitLocal() {
  const hit = new THREE.Vector3();
  if (!raycaster.ray.intersectPlane(floorPlane, hit)) return null;
  return toLocal(hit);
}

function snapCandidates() {
  const r = room();
  const c = [];
  const add = (x, y, z, type) => c.push({ point: new THREE.Vector3(x, y, z), type });
  const E = edges(r.points);
  E.forEach((e) => {
    [0, r.height].forEach((y) => { add(e.a.x, y, e.a.z, 'vertex'); add((e.a.x + e.b.x) / 2, y, (e.a.z + e.b.z) / 2, 'midpoint'); });
    add(e.a.x, r.height / 2, e.a.z, 'midpoint');
  });
  r.openings.forEach((o) => {
    const e = E[o.wall]; if (!e) return;
    [o.offset, o.offset + o.width].forEach((s) => [o.sill || 0, (o.sill || 0) + o.height].forEach((v) => add(e.a.x + e.ux * s, v, e.a.z + e.uz * s, 'vertex')));
  });
  r.items.forEach((it) => {
    const rr = ((it.rot || 0) * Math.PI) / 180, cs = Math.cos(rr), sn = Math.sin(rr);
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz]) => {
      const lx = (sx * it.w) / 2, lz = (sz * it.d) / 2;
      [0, it.h].forEach((y) => add(it.x + lx * cs - lz * sn, y, it.z + lx * sn + lz * cs, 'vertex'));
    });
  });
  return c;
}

const SNAP_COLORS = { vertex: 0xef4444, midpoint: 0xfacc15, surface: 0xa855f7, grid: 0x38bdf8, axis: 0x22c55e };
const SNAP_NAMES = { vertex: 'GÓC', midpoint: 'TRUNG ĐIỂM', surface: 'BỀ MẶT QUÉT', grid: 'LƯỚI 1cm', axis: 'THẲNG TRỤC' };

function computeSnap(clientX, clientY, isTouch, { floorOnly = false } = {}) {
  const { px, py } = setRay(clientX, clientY);
  const th = isTouch ? 30 : 18;
  let best = null, bestScore = Infinity;
  if (!floorOnly) {
    for (const c of snapCandidates()) {
      const s = screenOf(c.point);
      if (!s.ok) continue;
      const d = Math.hypot(s.x - px, s.y - py);
      if (d <= th) { const sc = d + (c.type === 'midpoint' ? 4 : 0); if (sc < bestScore) { bestScore = sc; best = c; } }
    }
  } else {
    // Khi vẽ: bắt vào góc sàn hiện có / điểm đầu
    const pts = [...state.drawPts.map((p) => ({ point: new THREE.Vector3(p.x, 0, p.z), type: 'vertex' }))];
    for (const c of pts) {
      const s = screenOf(c.point);
      const d = Math.hypot(s.x - px, s.y - py);
      if (d <= th && d < bestScore) { bestScore = d; best = c; }
    }
  }
  if (!best && state.mesh) {
    const hits = raycaster.intersectObject(meshGroup, true);
    if (hits.length) {
      const p = toLocal(hits[0].point);
      if (floorOnly) p.y = 0;
      best = { point: p, type: 'surface' };
    }
  }
  if (!best) {
    const p = floorHitLocal();
    if (p) {
      p.x = Math.round(p.x * 100) / 100; p.z = Math.round(p.z * 100) / 100; p.y = 0;
      best = { point: p, type: 'grid' };
      // Bắt thẳng trục so với điểm trước khi vẽ
      const last = state.mode === 'draw' ? state.drawPts[state.drawPts.length - 1] : (state.pendingStart && state.pendingStart.y === 0 ? state.pendingStart : null);
      if (last) {
        const dx = p.x - last.x, dz = p.z - last.z;
        const ang = Math.abs(Math.atan2(dz, dx) * 180 / Math.PI) % 90;
        if (ang < 4 || ang > 86) {
          if (Math.abs(dx) > Math.abs(dz)) p.z = last.z; else p.x = last.x;
          best.type = 'axis';
        }
      }
    }
  }
  return best;
}

function showSnap(best) {
  state.currentSnap = best;
  if (!best) { snapMarker.visible = false; return; }
  snapMarker.visible = true;
  snapMarker.position.copy(toWorld(best.point));
  snapMarker.material.color.setHex(SNAP_COLORS[best.type] || 0x38bdf8);
  const p = best.point;
  const from = state.mode === 'measure' ? state.pendingStart : (state.mode === 'draw' ? state.drawPts[state.drawPts.length - 1] : null);
  snapBadge.textContent = `${SNAP_NAMES[best.type]} (${fmt(p.x)}, ${fmt(p.y)}, ${fmt(p.z)})`;
  if (from) {
    const a = from instanceof THREE.Vector3 ? from : new THREE.Vector3(from.x, 0, from.z);
    previewLine.visible = true;
    previewLine.geometry.setFromPoints([toWorld(a), toWorld(p)]);
    previewLine.computeLineDistances();
    const d = a.distanceTo(p);
    previewLabel.visible = true;
    previewDiv.textContent = `${Math.round(d * 1000)} mm`;
    previewLabel.position.copy(toWorld(a.clone().lerp(p, 0.5)));
  }
}

// ---------- Con trỏ ----------
let down = null;
renderer.domElement.addEventListener('pointerdown', (e) => {
  if (walk.on) return;
  down = { x: e.clientX, y: e.clientY };
  if (state.mode === 'edit') {
    const { px, py } = setRay(e.clientX, e.clientY);
    const pts = room().points;
    let bi = -1, bd = e.pointerType === 'touch' ? 34 : 20;
    pts.forEach((p, i) => { const s = screenOf(new THREE.Vector3(p.x, 0, p.z)); const d = Math.hypot(s.x - px, s.y - py); if (d < bd) { bd = d; bi = i; } });
    if (bi >= 0) {
      pushHistory();
      state.dragIdx = bi;
      controls.enabled = false;
      renderer.domElement.setPointerCapture(e.pointerId);
    }
  } else if ((state.mode === 'measure' || state.mode === 'draw') && e.pointerType === 'touch') {
    showSnap(computeSnap(e.clientX, e.clientY, true, { floorOnly: state.mode === 'draw' }));
  }
});
let dragRaf = 0;
renderer.domElement.addEventListener('pointermove', (e) => {
  if (walk.on) return;
  if (state.mode === 'edit' && state.dragIdx >= 0) {
    setRay(e.clientX, e.clientY);
    const p = floorHitLocal();
    if (!p) return;
    const pts = room().points;
    const n = pts.length;
    let x = Math.round(p.x * 100) / 100, z = Math.round(p.z * 100) / 100;
    // Bắt thẳng trục với 2 đỉnh kề
    [pts[(state.dragIdx + n - 1) % n], pts[(state.dragIdx + 1) % n]].forEach((q) => {
      if (Math.abs(x - q.x) < 0.06) x = q.x;
      if (Math.abs(z - q.z) < 0.06) z = q.z;
    });
    pts[state.dragIdx] = { x, z };
    snapBadge.textContent = `Góc ${state.dragIdx + 1}: (${fmt(x)}, ${fmt(z)})`;
    if (!dragRaf) dragRaf = requestAnimationFrame(() => { dragRaf = 0; renderScene(); });
    return;
  }
  if (state.mode === 'measure' || state.mode === 'draw') showSnap(computeSnap(e.clientX, e.clientY, e.pointerType === 'touch', { floorOnly: state.mode === 'draw' }));
  else if (state.mode === 'pin') { setRay(e.clientX, e.clientY); const p = floorHitLocal(); if (p) showSnap({ point: p, type: 'grid' }); }
});
renderer.domElement.addEventListener('pointerup', (e) => {
  if (walk.on) return;
  if (state.mode === 'edit' && state.dragIdx >= 0) {
    state.dragIdx = -1;
    controls.enabled = true;
    project.updatedAt = Date.now();
    saveSoon(); renderAll();
    setStatus('Đã cập nhật góc tường.');
    return;
  }
  if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8) return;
  const touch = e.pointerType === 'touch';
  if (state.mode === 'measure') onMeasureTap(computeSnap(e.clientX, e.clientY, touch));
  else if (state.mode === 'draw') onDrawTap(computeSnap(e.clientX, e.clientY, touch, { floorOnly: true }), e);
  else if (state.mode === 'pin') onPinTap(e);
  else if (state.mode === 'wallTap') onWallTap(e);
  else if (state.mode === 'edit') onEditTap(e);
  else onSelectRoomTap(e);
});

function onMeasureTap(snap) {
  if (!snap) return;
  showSnap(snap);
  const pt = snap.point.clone();
  if (!state.pendingStart) {
    state.pendingStart = pt;
    snapBadge.textContent = 'ĐO: chạm điểm 2';
    return;
  }
  const dist = state.pendingStart.distanceTo(pt);
  if (dist > 0.001) {
    const m = { p1: { x: state.pendingStart.x, y: state.pendingStart.y, z: state.pendingStart.z }, p2: { x: pt.x, y: pt.y, z: pt.z }, dist };
    mutate(() => room().measures.push(m), `Đã đo: ${Math.round(dist * 1000)} mm.`);
  }
  state.pendingStart = null;
  previewLine.visible = false; previewLabel.visible = false;
  snapBadge.textContent = MODE_TEXT.measure;
}

function onDrawTap(snap) {
  if (!snap) return;
  const p = { x: +snap.point.x.toFixed(3), z: +snap.point.z.toFixed(3) };
  const pts = state.drawPts;
  if (pts.length >= 3) {
    const s0 = screenOf(new THREE.Vector3(pts[0].x, 0, pts[0].z));
    const s1 = screenOf(new THREE.Vector3(p.x, 0, p.z));
    if (Math.hypot(s0.x - s1.x, s0.y - s1.y) < 26) {
      const poly = pts.slice();
      mutate(() => { room().points = poly; room().openings = []; }, `Đã khép phòng ${poly.length} góc, diện tích ${fmt(area(poly))} m².`);
      setMode('view');
      isoView();
      return;
    }
  }
  pts.push(p);
  renderDraft();
  setStatus(`Đã chấm ${pts.length} góc${pts.length >= 3 ? ' — chạm điểm xanh để khép' : ''}.`);
}

function onPinTap(e) {
  setRay(e.clientX, e.clientY);
  const p = floorHitLocal();
  if (!p) return;
  const id = state.pinPhotoId;
  mutate(() => {
    const ph = room().photos.find((x) => x.id === id);
    if (ph) { ph.x = +p.x.toFixed(3); ph.z = +p.z.toFixed(3); }
  }, 'Đã ghim vị trí ảnh.');
  state.pinPhotoId = null;
  setMode('view');
}

function onWallTap(e) {
  setRay(e.clientX, e.clientY);
  const walls = [];
  roomsGroup.traverse((o) => { if (o.userData?.kind === 'wall' && o.userData.roomId === project.activeRoomId) walls.push(o); });
  const hit = raycaster.intersectObjects(walls, false)[0];
  if (!hit) { setStatus('Chưa trúng tường nào của phòng đang chọn.'); return; }
  const i = hit.object.userData.wall;
  const e0 = edges(room().points)[i];
  const lp = toLocal(hit.point);
  const s = (lp.x - e0.a.x) * e0.ux + (lp.z - e0.a.z) * e0.uz;
  addOpening($('wallTapType').value, i, s);
}

function onEditTap(e) {
  // Chạm gần giữa cạnh → chèn đỉnh mới
  const { px, py } = setRay(e.clientX, e.clientY);
  const r = room();
  const E = edges(r.points);
  let best = -1, bd = 26;
  E.forEach((ed, i) => { const s = screenOf(new THREE.Vector3((ed.a.x + ed.b.x) / 2, 0, (ed.a.z + ed.b.z) / 2)); const d = Math.hypot(s.x - px, s.y - py); if (d < bd) { bd = d; best = i; } });
  if (best < 0) return;
  const ed = E[best];
  mutate(() => {
    r.points.splice(best + 1, 0, { x: (ed.a.x + ed.b.x) / 2, z: (ed.a.z + ed.b.z) / 2 });
    r.openings.forEach((o) => { if (o.wall > best) o.wall++; else if (o.wall === best && o.offset > ed.len / 2) { o.wall++; o.offset -= ed.len / 2; } });
  }, `Đã chèn góc mới giữa T${best + 1}.`);
}

function onSelectRoomTap(e) {
  setRay(e.clientX, e.clientY);
  const floors = [];
  roomsGroup.traverse((o) => { if (o.userData?.kind === 'floor') floors.push(o); });
  const hit = raycaster.intersectObjects(floors, false)[0];
  if (hit && hit.object.userData.roomId !== project.activeRoomId) {
    project.activeRoomId = hit.object.userData.roomId;
    saveSoon(); renderAll();
    setStatus(`Đang chọn: ${room().name}`);
  }
}

// ======================= NHẬP THƯỚC LASER =======================
$('btnLaserBuild').addEventListener('click', () => {
  const lines = $('laserInput').value.split(/\n/).map((l) => l.trim()).filter(Boolean);
  const walls = lines.map((l) => {
    const [len, turn] = l.replace(',', '.').split(/[\s;]+/).map(parseFloat);
    return { length: len, turn: Number.isFinite(turn) ? turn : 90 };
  }).filter((w) => w.length > 0);
  if (walls.length < 2) { setStatus('Cần ít nhất 2 tường (mỗi dòng một số đo).'); return; }
  const res = polygonFromWalls(walls);
  const pts = normalizePolygon(res.points, { alignFirstEdge: false });
  const h = num('laserH', 2.8);
  mutate(() => { room().points = pts; room().height = h; room().openings = []; },
    res.autoClosed
      ? `Đã dựng ${pts.length} tường, tường cuối tự khép dài ${Math.round(res.closingLength * 1000)} mm.`
      : `Đã dựng ${pts.length} tường, sai số khép ${Math.round(res.closure * 1000)} mm đã bình sai.`);
  isoView();
});

// ======================= CAMERA =======================
const cameraModal = $('camera-modal');
const cameraVideo = $('camera-video');
let mediaStream = null;
let facingMode = 'environment';
let camPurpose = 'ai'; // 'ai' | 'photo'
const aiQueue = [];

async function openCamera(purpose) {
  camPurpose = purpose;
  aiQueue.length = 0;
  $('camQueue').textContent = '0';
  // Trong Claude / trình duyệt không cho phát camera trực tiếp: mở camera hệ thống qua ô chọn file
  if (inClaude || !navigator.mediaDevices?.getUserMedia) { $('camCapture').click(); return; }
  try {
    if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facingMode }, width: { ideal: 1920 }, height: { ideal: 1440 } }, audio: false });
    cameraVideo.srcObject = mediaStream;
    cameraModal.classList.add('open');
    $('btnCaptureAnalyze').style.display = purpose === 'photo' ? 'none' : '';
  } catch (err) {
    setStatus(`Không mở được camera trực tiếp (${err.message}). Bấm lại để chụp bằng camera của máy.`);
    inCaptureFallback = true;
  }
}
let inCaptureFallback = false;
for (const id of ['btnOpenCamera', 'pillCam', 'btnPhotoCam']) {
  // Lần bấm sau khi camera trực tiếp lỗi: mở camera hệ thống (phải nằm trong cú chạm)
  $(id).addEventListener('click', (e) => { if (inCaptureFallback) { e.stopImmediatePropagation(); camPurpose = id === 'btnPhotoCam' ? 'photo' : 'ai'; $('camCapture').click(); } }, true);
}
$('camCapture').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  const img = await loadImageFile(files[0]);
  const ph = await makePhoto(img, img.naturalWidth, img.naturalHeight);
  if (camPurpose === 'photo') { addPhotoAndPin(ph); return; }
  mutate(() => room().photos.push(ph), null, { rebuild: false });
  renderPhotos();
  aiQueue.push(toAIImage(frameCanvas(img, img.naturalWidth, img.naturalHeight, 1568)));
  $('capCount').textContent = String(aiQueue.length);
  $('cap-dialog').showModal();
});
$('capMore').addEventListener('click', () => { $('cap-dialog').close(); $('camCapture').click(); });
$('capAI').addEventListener('click', async () => { $('cap-dialog').close(); await runAI(aiQueue.splice(0)); });
$('capDone').addEventListener('click', () => { $('cap-dialog').close(); aiQueue.length = 0; setStatus('Đã lưu ảnh vào phòng.'); });
function closeCamera() {
  if (mediaStream) { mediaStream.getTracks().forEach((t) => t.stop()); mediaStream = null; }
  cameraModal.classList.remove('open');
}
$('btnOpenCamera').addEventListener('click', () => openCamera('ai'));
$('pillCam').addEventListener('click', () => openCamera('ai'));
$('btnPhotoCam').addEventListener('click', () => openCamera('photo'));
$('btnCloseCamera').addEventListener('click', async () => {
  closeCamera();
  if (camPurpose === 'ai' && aiQueue.length) await runAI(aiQueue.splice(0));
});
$('btnSwitchCam').addEventListener('click', () => { facingMode = facingMode === 'environment' ? 'user' : 'environment'; openCamera(camPurpose); });

function frameCanvas(src, w, h, max) {
  const k = Math.min(1, max / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.round(w * k); c.height = Math.round(h * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return c;
}
async function makePhoto(src, w, h, note = '') {
  const full = frameCanvas(src, w, h, 1600);
  const thumb = frameCanvas(full, full.width, full.height, 360);
  const ph = { id: uid('ph'), dataUrl: full.toDataURL('image/jpeg', 0.82), thumb: thumb.toDataURL('image/jpeg', 0.7), note, takenAt: Date.now(), w: full.width, h: full.height };
  photoBlobs.set(ph.id, { dataUrl: ph.dataUrl, thumb: ph.thumb });
  return ph;
}
function addPhotoAndPin(ph) {
  mutate(() => room().photos.push(ph), null);
  state.pinPhotoId = ph.id;
  setMode('pin');
  setStatus(`Đã lưu ${photoLabel(ph.id)}. Chạm lên mặt bằng để ghim vị trí chụp (Esc để bỏ qua).`);
}

$('btnCapturePhoto').addEventListener('click', async () => {
  if (!cameraVideo.videoWidth) return;
  const ph = await makePhoto(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight);
  if (camPurpose === 'ai') {
    aiQueue.push(toAIImage(frameCanvas(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight, 1568)));
    $('camQueue').textContent = String(aiQueue.length);
    mutate(() => room().photos.push(ph), `Đã lưu ảnh ${aiQueue.length}. Chụp thêm góc khác hoặc bấm "AI dựng".`, { rebuild: false });
    renderPhotos();
  } else {
    closeCamera();
    addPhotoAndPin(ph);
  }
});
$('btnCaptureAnalyze').addEventListener('click', async () => {
  if (cameraVideo.videoWidth) aiQueue.push(toAIImage(frameCanvas(cameraVideo, cameraVideo.videoWidth, cameraVideo.videoHeight, 1568)));
  closeCamera();
  await runAI(aiQueue.splice(0));
});
function toAIImage(canvas) {
  return { base64: canvas.toDataURL('image/jpeg', 0.85).split(',')[1], mediaType: 'image/jpeg' };
}
function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { resolve(img); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    img.onerror = reject;
    img.src = url;
  });
}

$('btnPhotoPick').addEventListener('click', () => $('photoInput').click());
$('photoInput').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  const phs = [];
  for (const f of files) { const img = await loadImageFile(f); phs.push(await makePhoto(img, img.naturalWidth, img.naturalHeight, f.name.replace(/\.[^.]+$/, ''))); }
  if (phs.length === 1) { addPhotoAndPin(phs[0]); return; }
  mutate(() => room().photos.push(...phs), `Đã thêm ${phs.length} ảnh. Bấm vào từng ảnh để ghim vị trí.`);
});

// Hộp thoại ảnh
const dlg = $('photo-dialog');
let dlgPhoto = null;
$('photoGrid').addEventListener('click', (e) => {
  const fig = e.target.closest('[data-photo]');
  if (!fig) return;
  dlgPhoto = room().photos.find((p) => p.id === fig.dataset.photo);
  if (!dlgPhoto) return;
  $('photoDlgImg').src = dlgPhoto.dataUrl;
  $('photoDlgNote').value = dlgPhoto.note || '';
  dlg.showModal();
});
$('photoDlgClose').addEventListener('click', () => {
  const note = $('photoDlgNote').value;
  if (dlgPhoto && note !== (dlgPhoto.note || '')) { const p = dlgPhoto; mutate(() => { p.note = note; }); }
  dlg.close();
});
$('photoDlgDel').addEventListener('click', () => {
  const p = dlgPhoto;
  dlg.close();
  mutate(() => { room().photos = room().photos.filter((x) => x.id !== p.id); }, 'Đã xóa ảnh.');
});
$('photoDlgPin').addEventListener('click', () => {
  dlg.close();
  state.pinPhotoId = dlgPhoto.id;
  setMode('pin');
  setStatus('Chạm lên mặt bằng để ghim vị trí chụp.');
});

// ======================= CLAUDE AI =======================
const apiKeyInput = $('apiKey');
apiKeyInput.value = settings.get('api_key', localStorage.getItem('claude_scanner_api_key') || '');
apiKeyInput.addEventListener('change', () => settings.set('api_key', apiKeyInput.value.trim()));
$('aiModel').innerHTML = MODELS.map((m) => `<option value="${m.id}">${m.label}</option>`).join('');
$('aiModel').value = settings.get('model', MODELS[0].id);
$('aiModel').addEventListener('change', (e) => settings.set('model', e.target.value));

$('btnAnalyzeUpload').addEventListener('click', async () => {
  const files = [...$('imgInput').files].slice(0, 6);
  if (!files.length) { setStatus('Chọn 1–6 ảnh hoặc bấm "Mở camera".'); return; }
  const images = [];
  const phs = [];
  for (const f of files) {
    const img = await loadImageFile(f);
    images.push(toAIImage(frameCanvas(img, img.naturalWidth, img.naturalHeight, 1568)));
    phs.push(await makePhoto(img, img.naturalWidth, img.naturalHeight, f.name.replace(/\.[^.]+$/, '')));
  }
  mutate(() => room().photos.push(...phs), null, { rebuild: false });
  await runAI(images);
});

function b64ToBlob({ base64, mediaType }) {
  const bin = atob(base64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type: mediaType });
}
async function runAI(images) {
  if (!images.length) return;
  const r = room();
  let known = '';
  if ($('aiUseKnown').checked) {
    const E = edges(r.points);
    known = `chiều cao trần ${r.height} m; ${E.length} tường theo thứ tự: ${E.map((e, i) => `T${i + 1}=${e.len.toFixed(2)}m`).join(', ')}`;
  }
  setStatus(`Claude đang phân tích ${images.length} ảnh và dựng mặt bằng… (10–60 giây)`);
  try {
    const note = $('extraNote').value.trim();
    const res = sampler
      ? await analyzeWithSampler(sampler, { blobs: images.map(b64ToBlob), note, known })
      : await analyzeRoomImages({ apiKey: apiKeyInput.value.trim(), model: $('aiModel').value, images, note, known });
    const pts = normalizePolygon(res.room.corners, { alignFirstEdge: false });
    mutate(() => {
      r.points = pts;
      r.height = res.room.height;
      r.openings = res.openings.map((o) => ({ id: uid('op'), ...o }));
      r.items = res.items.map((it) => ({ id: uid('it'), ...it }));
      if (/^Phòng \d+$/.test(r.name) && res.room.name) r.name = res.room.name;
    }, `AI xong (tin cậy: ${res.confidence}). ${res.notes || ''} Kiểm tra lại bằng thước laser, sửa trực tiếp ở tab Mặt bằng.`);
    isoView();
  } catch (err) {
    setStatus(`Lỗi AI: ${err.message}`);
  }
}

// ======================= NHẬP TỪ APP ĐO (MEASURE) =======================
const KIND_VN = { wall: 'Tường', height: 'Cao trần', door: 'Cửa đi', window: 'Cửa sổ', other: 'Khác' };
let measureRows = []; // { photoId, thumb, mm, kind, label, target }
$('btnMeasureShots').addEventListener('click', () => $('measureShotInput').click());
$('measureShotInput').addEventListener('change', async (e) => {
  const files = [...e.target.files].slice(0, 12);
  e.target.value = '';
  if (!files.length) return;
  if (!sampler && !apiKeyInput.value.trim()) { setStatus('Cần Claude để đọc số đo: mở app trong Claude, hoặc nhập API key ở mục 3.'); return; }
  const r = room();
  const nWalls = r.points.length;
  const used = new Set(measureRows.map((m) => m.target));
  let nextWall = 0;
  const pickWall = () => { while (nextWall < nWalls && used.has(`w${nextWall}`)) nextWall++; return nextWall < nWalls ? `w${nextWall++}` : 'keep'; };
  let done = 0, found = 0;
  for (const f of files) {
    setStatus(`Claude đang đọc số đo ảnh ${done + 1}/${files.length}…`);
    try {
      const img = await loadImageFile(f);
      const ph = await makePhoto(img, img.naturalWidth, img.naturalHeight, 'App Đo');
      const im = toAIImage(frameCanvas(img, img.naturalWidth, img.naturalHeight, 1568));
      const ms = await readMeasureShot({ sample: sampler, apiKey: apiKeyInput.value.trim(), model: $('aiModel').value, image: im, blob: b64ToBlob(im) });
      ph.note = ms.length ? `App Đo: ${ms.map((m) => `${m.label || KIND_VN[m.kind]} ${m.mm} mm`).join('; ')}` : 'App Đo (không đọc được số)';
      mutate(() => room().photos.push(ph), null, { rebuild: false });
      ms.forEach((m) => {
        const target = m.kind === 'wall' ? pickWall() : m.kind === 'height' && !used.has('h') ? 'h' : 'keep';
        used.add(target);
        measureRows.push({ photoId: ph.id, thumb: ph.thumb, ...m, target });
      });
      found += ms.length;
    } catch (err) {
      setStatus(`Ảnh ${f.name}: ${err.message}`);
    }
    done++;
  }
  renderPhotos();
  renderMeasureImport();
  $('measureImport').scrollIntoView({ behavior: 'smooth', block: 'center' });
  setStatus(found ? `Đọc được ${found} số đo từ ${done} ảnh. Kiểm tra cột "Gán cho" rồi bấm Áp dụng.` : 'Không đọc được số đo nào. Hãy chụp sao cho nhãn số đo nằm rõ trong khung.');
});
function renderMeasureImport() {
  const el = $('measureImport');
  if (!measureRows.length) { el.innerHTML = ''; return; }
  const r = room();
  const opts = (sel) => [['keep', 'Chỉ lưu số đo'], ['h', 'Cao trần'], ...edges(r.points).map((e, i) => [`w${i}`, `T${i + 1} (hiện ${Math.round(e.len * 1000)})`]), ['del', 'Bỏ']]
    .map(([v, t]) => `<option value="${v}"${v === sel ? ' selected' : ''}>${t}</option>`).join('');
  el.innerHTML = `<table class="walls mi"><thead><tr><th></th><th>Số đo (mm)</th><th>Gán cho</th></tr></thead><tbody>${measureRows.map((m, i) => `<tr data-mi="${i}">
      <td><img src="${m.thumb}" alt="" /></td>
      <td><input type="number" data-f="mm" value="${m.mm}" step="1" /><small>${esc(m.label || KIND_VN[m.kind])}</small></td>
      <td><select data-f="target">${opts(m.target)}</select></td></tr>`).join('')}</tbody></table>
    <div class="grid-2"><button id="btnMeasureApply" class="success">✅ Áp dụng vào phòng</button><button id="btnMeasureClear" class="secondary">Xoá danh sách</button></div>`;
}
$('measureImport').addEventListener('change', (e) => {
  const tr = e.target.closest('[data-mi]'); if (!tr) return;
  const m = measureRows[+tr.dataset.mi];
  if (e.target.dataset.f === 'mm') m.mm = Math.max(1, Math.round(+e.target.value || 0));
  else m.target = e.target.value;
});
$('measureImport').addEventListener('click', (e) => {
  if (e.target.id === 'btnMeasureClear') { measureRows = []; renderMeasureImport(); return; }
  if (e.target.id !== 'btnMeasureApply') return;
  const rows = measureRows.filter((m) => m.target !== 'del');
  const r = room();
  const walls = rows.filter((m) => m.target.startsWith('w') && +m.target.slice(1) < r.points.length).length;
  mutate(() => {
    rows.filter((m) => m.target.startsWith('w')).sort((a, b) => +a.target.slice(1) - +b.target.slice(1)).forEach((m) => {
      const i = +m.target.slice(1);
      if (i < r.points.length) r.points = setEdgeLength(r.points, i, m.mm / 1000);
    });
    const h = rows.find((m) => m.target === 'h');
    if (h) r.height = +(h.mm / 1000).toFixed(3);
    rows.forEach((m) => r.arTapes.push({ dist: m.mm / 1000, label: `${m.label || KIND_VN[m.kind]} (app Đo, ${photoLabel(m.photoId)})` }));
  }, `Đã áp dụng: ${walls} tường${rows.some((m) => m.target === 'h') ? ', cao trần' : ''}; ${rows.length} số đo lưu vào phòng.`);
  measureRows = [];
  renderMeasureImport();
});

// ======================= WEBXR AR =======================
const ar = {
  session: null, hitSource: null, reticle: null, mode: 'corner',
  corners: [], tapes: [], tapeA: null, heightBase: null, heightLive: null, height: null,
  group: new THREE.Group(), live: null
};
const arOverlay = $('ar-overlay');

async function checkARSupport() {
  const ok = navigator.xr && (await navigator.xr.isSessionSupported('immersive-ar').catch(() => false));
  if (!ok) {
    $('btnStartAR').disabled = true;
    $('btnStartAR').textContent = '🥽 Thiết bị này chưa hỗ trợ WebXR AR';
    $('arSupportHint').innerHTML += '<br><span class="warn">iPhone/iPad Safari chưa có WebXR: dùng mục 2 (thước laser), 3 (ảnh + AI) hoặc 4 (mô hình LiDAR).</span>';
  }
}

$('btnStartAR').addEventListener('click', async () => {
  try {
    ar.session = await navigator.xr.requestSession('immersive-ar', { requiredFeatures: ['hit-test'], optionalFeatures: ['dom-overlay', 'local-floor'], domOverlay: { root: arOverlay } });
    renderer.xr.setReferenceSpaceType('local');
    await renderer.xr.setSession(ar.session);
    const viewer = await ar.session.requestReferenceSpace('viewer');
    ar.hitSource = await ar.session.requestHitTestSource({ space: viewer });
    ar.reticle = new THREE.Mesh(new THREE.RingGeometry(0.06, 0.09, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x10b981 }));
    ar.reticle.matrixAutoUpdate = false; ar.reticle.visible = false;
    scene.add(ar.reticle, ar.group);
    ar.live = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xfacc15 }));
    ar.group.add(ar.live);
    Object.assign(ar, { corners: [], tapes: [], tapeA: null, heightBase: null, height: null, heightLive: null });
    roomsGroup.visible = measuresGroup.visible = meshGroup.visible = grid.visible = false;
    labelRenderer.domElement.style.display = 'none';
    scene.background = null;
    arOverlay.classList.add('active');
    setARMode('corner');
    ar.session.addEventListener('end', cleanupAR);
  } catch (err) {
    setStatus(`Không khởi động được AR: ${err.message}`);
  }
});

function cleanupAR() {
  arOverlay.classList.remove('active');
  arLabelPool.forEach((d) => d.remove()); arLabelPool.length = 0;
  if (ar.reticle) scene.remove(ar.reticle);
  clearGroup(ar.group); scene.remove(ar.group);
  ar.hitSource = null; ar.session = null; ar.reticle = null;
  roomsGroup.visible = measuresGroup.visible = meshGroup.visible = grid.visible = true;
  labelRenderer.domElement.style.display = '';
  scene.background = BG;
  onResize();
}

document.querySelectorAll('[data-armode]').forEach((b) => b.addEventListener('click', () => setARMode(b.dataset.armode)));
function setARMode(m) {
  ar.mode = m;
  document.querySelectorAll('[data-armode]').forEach((b) => b.classList.toggle('active', b.dataset.armode === m));
  $('ar-help').textContent = {
    corner: 'Đặt vòng xanh vào chân góc tường, bấm Chấm. Đi vòng hết phòng, chấm lại góc đầu để khép.',
    height: 'Chấm chân tường, rồi ngắm tâm màn hình lên mép trần và bấm Chấm để chốt chiều cao.',
    tape: 'Chấm điểm đầu và điểm cuối để đo nhanh khoảng cách.'
  }[m];
  ar.tapeA = null;
  if (m === 'height') { ar.heightBase = null; ar.heightLive = null; }
  updateARInfo();
}
function updateARInfo() {
  const parts = [`Góc: ${ar.corners.length}`];
  if (ar.height) parts.push(`Cao: ${fmt(ar.height)} m`);
  if (ar.tapes.length) parts.push(`Thước: ${ar.tapes.length}`);
  $('ar-points-info').textContent = parts.join(' • ');
}
function arMarker(p, color = 0x38bdf8) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.2, 10), new THREE.MeshBasicMaterial({ color }));
  m.position.set(p.x, p.y + 0.1, p.z);
  ar.group.add(m);
}
function arPolyline(points, color) {
  const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color }));
  ar.group.add(l);
  return l;
}

$('btnARAddPoint').addEventListener('click', () => {
  if (ar.mode === 'height' && ar.heightBase && ar.heightLive) {
    ar.height = ar.heightLive;
    arPolyline([ar.heightBase, ar.heightBase.clone().add(new THREE.Vector3(0, ar.height, 0))], 0xf472b6);
    ar.heightBase = null;
    updateARInfo();
    $('ar-live').textContent = `Cao trần: ${Math.round(ar.height * 1000)} mm ✓`;
    return;
  }
  if (!ar.reticle?.visible) return;
  const p = new THREE.Vector3().setFromMatrixPosition(ar.reticle.matrix);
  if (ar.mode === 'corner') {
    if (ar.corners.length >= 3 && p.distanceTo(ar.corners[0]) < 0.15) { finishAR(); return; }
    ar.corners.push(p);
    arMarker(p);
    if (ar.corners.length >= 2) arPolyline(ar.corners.slice(-2), 0x38bdf8);
  } else if (ar.mode === 'height') {
    ar.heightBase = p;
    arMarker(p, 0xf472b6);
  } else if (ar.mode === 'tape') {
    if (!ar.tapeA) { ar.tapeA = p; arMarker(p, 0x10b981); }
    else {
      const d = ar.tapeA.distanceTo(p);
      ar.tapes.push({ dist: d, label: '' });
      arMarker(p, 0x10b981);
      arPolyline([ar.tapeA, p], 0x10b981);
      $('ar-live').textContent = `Đo được: ${Math.round(d * 1000)} mm ✓`;
      ar.tapeA = null;
    }
  }
  updateARInfo();
});
$('btnARUndo').addEventListener('click', () => {
  if (ar.mode === 'corner' && ar.corners.length) {
    ar.corners.pop();
    // Dựng lại hình hiển thị
    clearGroup(ar.group);
    ar.live = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0xfacc15 }));
    ar.group.add(ar.live);
    ar.corners.forEach((c, i) => { arMarker(c); if (i) arPolyline([ar.corners[i - 1], c], 0x38bdf8); });
  } else if (ar.mode === 'tape' && ar.tapes.length) ar.tapes.pop();
  updateARInfo();
});
$('btnExitAR').addEventListener('click', () => ar.session?.end());
$('btnARFinish').addEventListener('click', finishAR);

function finishAR() {
  const corners = ar.corners.map((p) => ({ x: p.x, z: p.z }));
  const tapes = ar.tapes.slice();
  const height = ar.height;
  if (corners.length >= 3) {
    let pts = normalizePolygon(corners, { alignFirstEdge: true });
    let msg = '';
    if ($('arOrtho').checked) {
      const o = orthogonalize(pts, 8);
      pts = normalizePolygon(o.points, { alignFirstEdge: false });
      msg = ` Đã nắn ${o.snapped} cạnh vuông góc (sai số khép ${Math.round(o.closure * 1000)} mm).`;
    }
    mutate(() => {
      let r = room();
      if ($('arTarget').value === 'new' && !(project.rooms.length === 1 && isDefaultRoom(r))) {
        r = newRoom(`Phòng ${project.rooms.length + 1}`, { ox: nextFreeX(), oz: 0 });
        project.rooms.push(r);
        project.activeRoomId = r.id;
      }
      r.points = pts;
      r.openings = [];
      if (height) r.height = +height.toFixed(3);
      r.arTapes.push(...tapes);
    }, `Đã dựng mặt bằng AR ${pts.length} góc, ${fmt(area(pts))} m²${height ? `, cao ${fmt(height)} m` : ''}.${msg} Thêm cửa ở tab Mặt bằng.`);
  } else if (tapes.length || height) {
    mutate(() => { const r = room(); r.arTapes.push(...tapes); if (height) r.height = +height.toFixed(3); }, 'Đã lưu số đo AR vào phòng đang chọn.');
  }
  ar.session?.end();
}
function isDefaultRoom(r) {
  return r.openings.length === 0 && r.items.length === 0 && r.photos.length === 0 && r.points.length === 4 &&
    Math.abs(area(r.points) - 20) < 1e-6;
}

// Nhãn mm / góc ° nổi trên hình camera + mặt bằng nhỏ hiện dần khi đi vòng phòng
const arLabelPool = [];
const _pv = new THREE.Vector3();
function arLabelsUpdate(reticlePos) {
  const host = $('ar-labels');
  const cam = renderer.xr.getCamera();
  const W = host.clientWidth, H = host.clientHeight;
  const pts = ar.mode === 'corner' && reticlePos ? [...ar.corners, reticlePos] : ar.corners.slice();
  const items = [];
  for (let i = 1; i < pts.length; i++) {
    _pv.copy(pts[i - 1]).lerp(pts[i], 0.5);
    items.push({ p: _pv.clone(), t: `${Math.round(pts[i - 1].distanceTo(pts[i]) * 1000)}`, c: 'len' });
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    items.push({ p: b.clone(), t: `${angleAt({ x: a.x, z: a.z }, { x: b.x, z: b.z }, { x: c.x, z: c.z }).toFixed(1)}°`, c: 'ang' });
  }
  while (arLabelPool.length < items.length) { const d = document.createElement('div'); host.appendChild(d); arLabelPool.push(d); }
  arLabelPool.forEach((d, i) => {
    const it = items[i];
    if (!it) { d.style.display = 'none'; return; }
    const v = it.p.project(cam);
    if (v.z > 1 || Math.abs(v.x) > 1.2 || Math.abs(v.y) > 1.2) { d.style.display = 'none'; return; }
    d.className = `ar-lbl ${it.c}`;
    d.textContent = it.t;
    d.style.display = '';
    d.style.transform = `translate(${((v.x + 1) / 2) * W}px, ${((1 - v.y) / 2) * H}px) translate(-50%, -50%)`;
  });
  drawARMinimap(pts, reticlePos);
}
function drawARMinimap(pts, reticlePos) {
  const c = $('ar-minimap');
  const ctx = c.getContext('2d');
  const S = c.width;
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = 'rgba(10,15,23,0.75)';
  ctx.fillRect(0, 0, S, S);
  if (!pts.length) return;
  const xs = pts.map((p) => p.x), zs = pts.map((p) => p.z);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs);
  const k = (S - 24) / Math.max(maxX - minX, maxZ - minZ, 1);
  const ox = (S - (maxX - minX) * k) / 2 - minX * k, oz = (S - (maxZ - minZ) * k) / 2 - minZ * k;
  const P = (p) => [p.x * k + ox, p.z * k + oz];
  if (ar.corners.length >= 3) {
    ctx.beginPath(); ar.corners.forEach((p, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ...P(p))); ctx.closePath();
    ctx.fillStyle = 'rgba(34,211,238,0.12)'; ctx.fill();
  }
  ctx.lineWidth = 2.5; ctx.strokeStyle = '#22d3ee';
  ctx.beginPath(); ar.corners.forEach((p, i) => (i ? ctx.lineTo : ctx.moveTo).call(ctx, ...P(p))); ctx.stroke();
  if (reticlePos && ar.mode === 'corner' && ar.corners.length) {
    ctx.setLineDash([4, 3]); ctx.strokeStyle = '#facc15';
    ctx.beginPath(); ctx.moveTo(...P(ar.corners[ar.corners.length - 1])); ctx.lineTo(...P(reticlePos)); ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.fillStyle = '#a3e635';
  ar.corners.forEach((p) => { const [x, y] = P(p); ctx.beginPath(); ctx.arc(x, y, 3, 0, 7); ctx.fill(); });
}

const _q = new THREE.Quaternion(), _o = new THREE.Vector3(), _d = new THREE.Vector3();
function arFrame(frame) {
  const ref = renderer.xr.getReferenceSpace();
  const hits = frame.getHitTestResults(ar.hitSource);
  let reticlePos = null;
  if (hits.length) {
    const pose = hits[0].getPose(ref);
    ar.reticle.visible = true;
    ar.reticle.matrix.fromArray(pose.transform.matrix);
    reticlePos = new THREE.Vector3().setFromMatrixPosition(ar.reticle.matrix);
  } else ar.reticle.visible = false;
  try { arLabelsUpdate(reticlePos); } catch { /* bỏ qua khung lỗi */ }

  const live = $('ar-live');
  if (ar.mode === 'corner') {
    if (reticlePos && ar.corners.length) {
      const last = ar.corners[ar.corners.length - 1];
      ar.live.geometry.setFromPoints([last, reticlePos]);
      const closing = ar.corners.length >= 3 && reticlePos.distanceTo(ar.corners[0]) < 0.15;
      live.textContent = closing ? 'Chấm để KHÉP KÍN phòng' : `${Math.round(last.distanceTo(reticlePos) * 1000)} mm`;
      ar.reticle.material.color.setHex(closing ? 0xfacc15 : 0x10b981);
    } else if (!reticlePos) live.textContent = 'Đang tìm mặt sàn…';
    else live.textContent = 'Chấm góc đầu tiên';
  } else if (ar.mode === 'tape') {
    if (ar.tapeA && reticlePos) { ar.live.geometry.setFromPoints([ar.tapeA, reticlePos]); live.textContent = `${Math.round(ar.tapeA.distanceTo(reticlePos) * 1000)} mm`; }
  } else if (ar.mode === 'height' && ar.heightBase) {
    const vp = frame.getViewerPose(ref);
    if (vp) {
      const t = vp.transform;
      _o.set(t.position.x, t.position.y, t.position.z);
      _q.set(t.orientation.x, t.orientation.y, t.orientation.z, t.orientation.w);
      _d.set(0, 0, -1).applyQuaternion(_q);
      const n = new THREE.Vector3(_o.x - ar.heightBase.x, 0, _o.z - ar.heightBase.z);
      if (n.lengthSq() > 1e-4) {
        n.normalize();
        const den = _d.dot(n);
        if (Math.abs(den) > 1e-3) {
          const tt = ar.heightBase.clone().sub(_o).dot(n) / den;
          if (tt > 0) {
            const P = _o.clone().addScaledVector(_d, tt);
            ar.heightLive = Math.max(0, P.y - ar.heightBase.y);
            ar.live.geometry.setFromPoints([ar.heightBase, new THREE.Vector3(ar.heightBase.x, ar.heightBase.y + ar.heightLive, ar.heightBase.z)]);
            live.textContent = `Cao: ${Math.round(ar.heightLive * 1000)} mm`;
          }
        }
      }
    }
  }
}

// ======================= MÔ HÌNH QUÉT LIDAR =======================
$('meshInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  setStatus(`Đang mở ${file.name}…`);
  try {
    const buf = await file.arrayBuffer();
    let obj;
    if (/\.obj$/i.test(file.name)) {
      const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
      obj = new OBJLoader().parse(new TextDecoder().decode(buf));
    } else {
      const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
      obj = (await new GLTFLoader().parseAsync(buf, '')).scene;
    }
    clearGroup(meshGroup);
    // Đặt sàn mô hình về cao độ 0 và góc min về gốc phòng đang chọn
    const box = new THREE.Box3().setFromObject(obj);
    const r = room();
    obj.position.sub(new THREE.Vector3(box.min.x - r.ox, box.min.y, box.min.z - r.oz));
    obj.traverse((c) => { if (c.isMesh) (Array.isArray(c.material) ? c.material : [c.material]).forEach((m) => { m.side = THREE.DoubleSide; }); });
    meshGroup.add(obj);
    state.mesh = obj;
    const size = box.getSize(new THREE.Vector3());
    setStatus(`Đã mở mô hình ${fmt(size.x)} × ${fmt(size.z)} × cao ${fmt(size.y)} m. Bật Đo để bắt điểm lên bề mặt, hoặc "Lấy mặt bằng từ mô hình".`);
    isoView();
  } catch (err) {
    setStatus(`Không mở được mô hình: ${err.message}`);
  }
});
$('btnMeshClear').addEventListener('click', () => { clearGroup(meshGroup); state.mesh = null; setStatus('Đã bỏ mô hình tham chiếu.'); });
$('btnMeshTrace').addEventListener('click', () => {
  if (!state.mesh) { setStatus('Chưa mở mô hình .glb/.obj.'); return; }
  const box = new THREE.Box3().setFromObject(state.mesh);
  const h = +(box.max.y - box.min.y).toFixed(2);
  if (h > 1.8 && h < 6) mutate(() => { room().height = h; }, null);
  setMode('draw');
  setStatus(`Chạm các góc tường lên mô hình (nhìn từ trên). Chiều cao trần lấy theo mô hình: ${fmt(h)} m.`);
});

// ======================= XUẤT FILE =======================
$('btnExportDXF').addEventListener('click', () => {
  const dxf = buildDXF(project, { unit: $('dxfUnit').value });
  download(dxf, dxfFileName(project), 'Đã xuất bản vẽ CAD');
});
$('btnExportPDF').addEventListener('click', async () => {
  if (!window.jspdf) { setStatus('Thư viện PDF chưa tải xong, kiểm tra mạng và thử lại.'); return; }
  setStatus('Đang dựng hồ sơ PDF…');
  try {
    const doc = await buildPDF(project, { paper: $('pdfPaper').value, includePhotos: $('pdfPhotos').checked });
    await download(doc.output('blob'), `${slug(project.name)}-ho-so-hien-trang.pdf`, `Đã xuất PDF ${doc.getNumberOfPages()} trang`);
  } catch (err) {
    setStatus(`Lỗi xuất PDF: ${err.message}`);
  }
});
$('btnExportCSV').addEventListener('click', () => {
  const head = ['Phòng', 'DT sàn (m2)', 'DT trần (m2)', 'Chu vi (m)', 'Cao (m)', 'Thể tích (m3)', 'Tường gồm cửa (m2)', 'DT cửa (m2)', 'Tường thực (m2)', 'Len chân tường (m)', 'Cửa đi', 'Cửa sổ'];
  const rows = project.rooms.map((r) => {
    const q = quantities(r);
    return [r.name, q.floorArea, q.ceilingArea, q.perimeter, q.height, q.volume, q.wallGross, q.openingArea, q.wallNet, q.skirting, q.doors, q.windows]
      .map((v) => (typeof v === 'number' ? v.toFixed(2) : `"${String(v).replace(/"/g, '""')}"`));
  });
  const csv = '﻿' + [head.join(','), ...rows.map((r) => r.join(','))].join('\r\n');
  download(csv, `${slug(project.name)}-khoi-luong.csv`, 'Đã xuất bảng khối lượng');
});
$('btnExportGLB').addEventListener('click', async () => {
  const { GLTFExporter } = await import('three/addons/exporters/GLTFExporter.js');
  const exp = new THREE.Group();
  roomsGroup.children.forEach((g) => {
    const c = new THREE.Group();
    c.position.copy(g.position);
    c.name = project.rooms.find((r) => r.id === g.userData.roomId)?.name || 'Phong';
    g.children.forEach((o) => { if (o.isMesh) c.add(o.clone()); });
    exp.add(c);
  });
  new GLTFExporter().parse(exp, (res) => {
    download(res, `${slug(project.name)}-3d.glb`, 'Đã xuất mô hình 3D');
  }, (err) => setStatus(`Lỗi xuất GLB: ${err.message}`), { binary: true });
});

// ======================= DỰ ÁN: MỞ / LƯU / NHẬP =======================
async function loadProject(p) {
  project = migrateProject(p);
  history.length = 0;
  project.rooms.forEach((r) => r.photos.forEach((ph) => photoBlobs.set(ph.id, { dataUrl: ph.dataUrl, thumb: ph.thumb })));
  settings.set('lastProject', project.id);
  setMode('view');
  renderAll();
  await renderProjectList();
  isoView(false);
  if (plan2d.visible) plan2d.fit();
}
$('projectSelect').addEventListener('change', async (e) => {
  const p = await db.get(e.target.value);
  if (p) { await db.put(project); await loadProject(p); setStatus(`Đã mở "${project.name}".`); }
});
$('btnNewProject').addEventListener('click', async () => {
  const name = await ask('Tên công trình:', 'Dự án khảo sát mới');
  if (name === null) return;
  await db.put(project);
  const p = newProject(name || 'Dự án khảo sát mới');
  await db.put(p);
  await loadProject(p);
  setStatus('Đã tạo dự án mới.');
});
$('btnDelProject').addEventListener('click', async () => {
  if (!(await confirmBox(`Xóa vĩnh viễn dự án "${project.name}"? Hãy sao lưu .json trước.`))) return;
  cloudStore().then((c) => c?.remove(project.id)).catch(() => {});
  await db.remove(project.id);
  const list = await db.list();
  const next = list[0] ? await db.get(list[0].id) : newProject();
  await loadProject(next);
  setStatus('Đã xóa dự án.');
});
$('btnExportJSON').addEventListener('click', () => {
  download(JSON.stringify({ app: 'camera-hien-trang', version: 2, project }), `${slug(project.name)}.cht.json`, 'Đã sao lưu dự án (kèm ảnh)');
});
$('btnImportJSON').addEventListener('click', () => $('jsonInput').click());
$('jsonInput').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    const p = migrateProject(data.project || data);
    if (await db.get(p.id)) p.id = uid('prj'); // tránh ghi đè dự án đang có
    await db.put(project);
    await db.put(p);
    await loadProject(p);
    setStatus(`Đã mở "${p.name}" từ file.`);
  } catch (err) {
    setStatus(`File không hợp lệ: ${err.message}`);
  }
});

// ======================= PWA =======================
let installEvt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('install-btn').style.display = 'inline-flex'; });
$('install-btn').addEventListener('click', async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('install-btn').style.display = 'none'; });
if (!inClaude && 'serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
const updateOnline = () => { $('offline-badge').textContent = navigator.onLine ? '' : '• Ngoại tuyến'; };
window.addEventListener('online', updateOnline);
window.addEventListener('offline', updateOnline);
updateOnline();
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});

// ======================= VÒNG LẶP & KHỞI ĐỘNG =======================
function onResize() {
  if (!container.clientWidth || !container.clientHeight) return;
  camera.aspect = container.clientWidth / container.clientHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(container.clientWidth, container.clientHeight);
  labelRenderer.setSize(container.clientWidth, container.clientHeight);
  plan2d.resize();
}
window.addEventListener('resize', onResize);

renderer.setAnimationLoop((ts, frame) => {
  const dt = Math.min(0.1, (ts - (walk.last || ts)) / 1000); walk.last = ts;
  if (frame && ar.hitSource) arFrame(frame);
  else if (walk.on) walkStep(dt);
  else controls.update();
  if (plan2d.visible && !walk.on) return; // 2D đang che 3D: khỏi vẽ 3D cho đỡ tốn pin
  renderer.render(scene, camera);
  if (!renderer.xr.isPresenting) labelRenderer.render(scene, camera);
});

async function mergeCloud() {
  // Lấy bản mới nhất giữa máy này và bản lưu theo tài khoản Claude
  const c = await cloudStore().catch(() => null);
  if (!c) return false;
  const remote = await c.list().catch(() => []);
  for (const rp of remote) {
    const local = await db.get(rp.id).catch(() => null);
    if (local && (local.updatedAt || 0) >= (rp.updatedAt || 0)) continue;
    if (local) {
      // giữ ảnh gốc của máy này
      const big = new Map();
      local.rooms?.forEach((r) => r.photos?.forEach((ph) => big.set(ph.id, ph)));
      rp.rooms?.forEach((r) => r.photos?.forEach((ph) => { const b = big.get(ph.id); if (b) { ph.dataUrl = b.dataUrl; ph.thumb = ph.thumb || b.thumb; } }));
    }
    rp.rooms?.forEach((r) => r.photos?.forEach((ph) => { if (!ph.dataUrl && ph.thumb) ph.dataUrl = ph.thumb; }));
    await db.put(migrateProject(rp)).catch(() => {});
  }
  return true;
}

(async function init() {
  if (inClaude) document.body.classList.add('in-claude');
  const hasCloud = await mergeCloud().catch(() => false);
  let p = null;
  try {
    const last = settings.get('lastProject');
    if (last) p = await db.get(last);
    if (!p) { const list = await db.list(); if (list[0]) p = await db.get(list[0].id); }
  } catch { /* IndexedDB bị chặn */ }
  if (!p) p = newProject('Dự án khảo sát mới');
  await loadProject(p);
  checkARSupport();
  plan2d.setTheme(settings.get('plan_theme', 'blue'));
  $('pillCad').classList.toggle('active', plan2d.theme === 'cad');
  set2D(settings.get('view2d', '') === '1');
  sampler = await claudeSampler().catch(() => null);
  if (sampler) {
    document.body.classList.add('has-sampler');
    $('aiHint').textContent = 'AI chạy bằng tài khoản Claude của bạn, không cần API key.';
  }
  setStatus(hasCloud
    ? 'Sẵn sàng. Dự án tự lưu theo tài khoản Claude (mở lại trên máy khác vẫn còn, ảnh gốc lưu trên máy này).'
    : 'Sẵn sàng. Dữ liệu tự lưu trên thiết bị. Bắt đầu ở tab "Quét" hoặc "Mặt bằng".');
})();
