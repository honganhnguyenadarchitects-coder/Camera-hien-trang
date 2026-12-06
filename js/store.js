// Lưu dự án vào IndexedDB (chạy offline, không giới hạn 5MB như localStorage) + mô hình dữ liệu.
import { rectPolygon } from './geometry.js';

const DB_NAME = 'camera-hien-trang';
const STORE = 'projects';
let dbPromise = null;

function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    setTimeout(() => reject(new Error('IndexedDB timeout')), 4000);
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(mode, fn) {
  return openDB().then((db) => new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    const res = fn(store);
    t.oncomplete = () => resolve(res && 'result' in res ? res.result : undefined);
    t.onerror = () => reject(t.error);
  }));
}

// Khi IndexedDB bị chặn (VD trong khung nhúng), dùng bộ nhớ tạm để app vẫn chạy.
const mem = new Map();
let memOnly = false;
async function safe(fn, memFn) {
  if (!memOnly) {
    try { return await fn(); } catch { memOnly = true; }
  }
  return memFn();
}
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));

export const db = {
  get memoryOnly() { return memOnly; },
  async list() {
    const all = await safe(() => tx('readonly', (s) => s.getAll()), () => [...mem.values()].map(clone));
    return (all || [])
      .map((p) => ({ id: p.id, name: p.name, updatedAt: p.updatedAt, rooms: p.rooms?.length || 0 }))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  },
  get: (id) => safe(() => tx('readonly', (s) => s.get(id)), () => clone(mem.get(id))),
  put: (project) => safe(() => tx('readwrite', (s) => s.put(project)), () => { mem.set(project.id, clone(project)); }),
  remove: (id) => safe(() => tx('readwrite', (s) => s.delete(id)), () => { mem.delete(id); })
};

export function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function newRoom(name = 'Phòng 1', opts = {}) {
  return {
    id: uid('room'),
    name,
    height: opts.height ?? 2.8,
    wallThickness: opts.wallThickness ?? 0.2,
    points: opts.points ?? rectPolygon(opts.w ?? 5, opts.d ?? 4),
    openings: [],
    items: [],
    measures: [],
    arTapes: [],
    photos: [],
    notes: '',
    ox: opts.ox ?? 0,
    oz: opts.oz ?? 0
  };
}

export function newProject(name = 'Dự án khảo sát mới') {
  const room = newRoom('Phòng 1');
  return {
    id: uid('prj'),
    schema: 2,
    name,
    address: '',
    surveyor: '',
    client: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    rooms: [room],
    activeRoomId: room.id
  };
}

/** Nhận dữ liệu cũ/không đầy đủ (file JSON, bản cũ) và bổ sung trường còn thiếu. */
export function migrateProject(p) {
  const base = newProject(p?.name || 'Dự án nhập');
  const out = { ...base, ...p };
  out.rooms = (Array.isArray(p?.rooms) && p.rooms.length ? p.rooms : base.rooms).map((r, i) => {
    const def = newRoom(r?.name || `Phòng ${i + 1}`);
    const room = { ...def, ...r };
    if (!Array.isArray(room.points) || room.points.length < 3) {
      room.points = rectPolygon(r?.w || 5, r?.d || 4);
    }
    room.points = room.points.map((pt) => ({ x: Number(pt.x) || 0, z: Number(pt.z) || 0 }));
    for (const k of ['openings', 'items', 'measures', 'arTapes', 'photos']) if (!Array.isArray(room[k])) room[k] = [];
    room.items = room.items.map((it) => ({ id: it.id || uid('it'), ...it }));
    room.openings = room.openings.map((o) => ({ id: o.id || uid('op'), sill: 0, ...o }));
    room.photos = room.photos.map((ph) => ({ id: ph.id || uid('ph'), ...ph }));
    return room;
  });
  if (!out.rooms.find((r) => r.id === out.activeRoomId)) out.activeRoomId = out.rooms[0].id;
  out.schema = 2;
  return out;
}

export const settings = {
  get(key, def = '') {
    try { return localStorage.getItem(`cht_${key}`) ?? def; } catch { return def; }
  },
  set(key, val) {
    try { localStorage.setItem(`cht_${key}`, val); } catch { /* chế độ riêng tư */ }
  }
};
