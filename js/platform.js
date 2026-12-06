// Lớp nền tảng: cùng một mã chạy được trên web thường (GitHub Pages) và trong trang Claude (Artifact).
// Trong Claude: tải file qua capability `downloads`, hỏi AI qua `sample` (dùng tài khoản Claude của người xem,
// không cần API key), lưu dự án qua `db` (theo từng người dùng). Ngoài Claude: <a download>, API key, IndexedDB.

export const inClaude = typeof window !== 'undefined' && !!window.claude?.use;
const use = (name) => (inClaude ? window.claude.use(name).catch(() => null) : Promise.resolve(null));

// ---------- Tải file ----------
const DL_ALLOWED = /\.(png|jpe?g|webp|gif|txt|json|md|csv|html|svg|pdf|zip|xlsx|docx)$/i;

export async function saveFile(filename, data) {
  const dl = await use('downloads');
  if (dl) {
    let name = filename, body = data;
    if (!DL_ALLOWED.test(name)) {
      // DXF/GLB không nằm trong danh sách cho phép: gói vào .zip
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data instanceof Blob ? await data.arrayBuffer() : data);
      body = new Blob([makeZip([{ name: filename, data: bytes }])]);
      name = `${filename}.zip`;
    }
    try {
      await dl.save({ filename: name, data: body });
      return { ok: true, name };
    } catch (e) {
      if (e?.code === 'declined') return { ok: false, msg: 'Đã huỷ lưu file.' };
      return { ok: false, msg: `Không lưu được file (${e?.code || 'lỗi'}).` };
    }
  }
  const blob = data instanceof Blob ? data : new Blob([data]);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { ok: true, name: filename };
}

// ---------- ZIP (lưu không nén) ----------
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
export function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const crc = crc32(f.data);
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
    lh.setUint32(14, crc, true); lh.setUint32(18, f.data.length, true); lh.setUint32(22, f.data.length, true);
    lh.setUint16(26, name.length, true);
    parts.push(new Uint8Array(lh.buffer), name, f.data);
    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true);
    ch.setUint32(16, crc, true); ch.setUint32(20, f.data.length, true); ch.setUint32(24, f.data.length, true);
    ch.setUint16(28, name.length, true); ch.setUint32(42, offset, true);
    central.push(new Uint8Array(ch.buffer), name);
    offset += 30 + name.length + f.data.length;
  }
  const cSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let o = 0; for (const p of all) { out.set(p, o); o += p.length; }
  return out;
}

// ---------- Claude AI ----------
/** Có thể hỏi Claude mà không cần API key (trong trang Claude)? */
export async function claudeSampler() {
  const s = await use('sample');
  if (!s) return null;
  const lim = await s.limits().catch(() => null);
  return lim?.images ? s : null;
}

// ---------- Lưu dự án theo người dùng (trong Claude) ----------
let cloud = null;
export async function cloudStore() {
  if (cloud !== null) return cloud || null;
  const [db, user] = await Promise.all([use('db'), use('user')]);
  const id = user ? await user.id().catch(() => null) : null;
  if (!db || !id) { cloud = false; return null; }
  const col = db.collection(`data/users/${id}`);
  const strip = (p) => JSON.parse(JSON.stringify(p, (k, v) => (k === 'dataUrl' ? undefined : v)));
  cloud = {
    async list() {
      const snap = await col.get();
      return snap.docs.map((d) => d.data()?.project).filter(Boolean);
    },
    async put(project) {
      let body = strip(project);
      if (JSON.stringify(body).length > 240000) body = JSON.parse(JSON.stringify(body, (k, v) => (k === 'thumb' ? undefined : v)));
      await col.doc(project.id).set({ project: body, updatedAt: project.updatedAt || Date.now() });
    },
    async remove(id2) { await col.doc(id2).delete(); }
  };
  return cloud;
}

// ---------- Hộp thoại trong trang (prompt/confirm bị chặn trong khung Claude) ----------
function dialogEl() {
  let d = document.getElementById('ask-dialog');
  if (d) return d;
  d = document.createElement('dialog');
  d.id = 'ask-dialog';
  d.innerHTML = `<form method="dialog" style="display:flex;flex-direction:column;gap:10px;min-width:min(80vw,360px)">
    <div id="ask-title" style="font-weight:700"></div>
    <input id="ask-input" type="text" />
    <div class="grid-2" style="direction:rtl"><button value="ok" id="ask-ok">Đồng ý</button><button value="cancel" class="secondary" formnovalidate>Huỷ</button></div>
  </form>`;
  document.body.appendChild(d);
  return d;
}
export function ask(title, def = '') {
  const d = dialogEl();
  d.querySelector('#ask-title').textContent = title;
  const inp = d.querySelector('#ask-input');
  inp.style.display = '';
  inp.value = def;
  d.returnValue = '';
  d.showModal();
  setTimeout(() => { inp.focus(); inp.select(); }, 30);
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ok' ? inp.value : null), { once: true }));
}
export function confirmBox(title) {
  const d = dialogEl();
  d.querySelector('#ask-title').textContent = title;
  d.querySelector('#ask-input').style.display = 'none';
  d.returnValue = '';
  d.showModal();
  return new Promise((res) => d.addEventListener('close', () => res(d.returnValue === 'ok'), { once: true }));
}
