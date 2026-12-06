// Chạy: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  area, perimeter, edges, offsetPolygon, orthogonalize, polygonFromWalls, setEdgeLength,
  normalizePolygon, solidSpans, quantities, rectPolygon, validateOpenings
} from '../js/geometry.js';
import { buildDXF, dxfText } from '../js/export-dxf.js';

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} ≈ ${b}`);

test('diện tích và chu vi phòng chữ nhật', () => {
  const r = rectPolygon(5, 4);
  close(area(r), 20);
  close(perimeter(r), 18);
});

test('pháp tuyến tường hướng ra ngoài với cả 2 chiều vòng', () => {
  for (const pts of [rectPolygon(5, 4), rectPolygon(5, 4).reverse()]) {
    edges(pts).forEach((e) => {
      const mx = (e.a.x + e.b.x) / 2 + e.nx * 0.1, mz = (e.a.z + e.b.z) / 2 + e.nz * 0.1;
      assert.ok(mx < 0 || mx > 5 || mz < 0 || mz > 4, 'điểm lệch theo pháp tuyến phải nằm ngoài phòng');
    });
  }
});

test('offset mép ngoài tường 200mm', () => {
  const o = offsetPolygon(rectPolygon(5, 4), 0.2);
  close(area(o), 5.4 * 4.4);
});

test('vuông góc hoá + bình sai khép kín', () => {
  const noisy = [{ x: 0, z: 0 }, { x: 4.98, z: 0.12 }, { x: 5.1, z: 4.0 }, { x: -0.05, z: 3.95 }];
  const r = orthogonalize(noisy, 8);
  assert.equal(r.points.length, 4);
  const E = edges(r.points);
  for (let i = 0; i < 4; i++) {
    const a = E[i], b = E[(i + 1) % 4];
    close(a.ux * b.ux + a.uz * b.uz, 0, 0.02); // gần vuông góc sau bình sai
  }
});

test('nhập thước laser: phòng chữ L đủ 6 tường khép kín', () => {
  const res = polygonFromWalls([
    { length: 6, turn: 90 }, { length: 4, turn: 90 }, { length: 3, turn: 90 },
    { length: 2, turn: -90 }, { length: 3, turn: 90 }, { length: 2, turn: 90 }
  ]);
  assert.equal(res.autoClosed, false);
  close(res.closure, 0, 1e-9);
  close(area(res.points), 6 * 4 - 3 * 2);
});

test('nhập thước laser: thiếu tường cuối thì tự khép', () => {
  const res = polygonFromWalls([{ length: 5 }, { length: 4 }, { length: 5 }]);
  assert.equal(res.autoClosed, true);
  close(res.closingLength, 4, 1e-9);
  close(area(res.points), 20, 1e-9);
});

test('sửa chiều dài tường dời các đỉnh phía sau', () => {
  const pts = setEdgeLength(rectPolygon(5, 4), 0, 6);
  close(edges(pts)[0].len, 6);
  close(edges(pts)[2].len, 6);
  close(area(pts), 24);
});

test('chuẩn hoá đưa toạ độ về dương, cạnh đầu theo trục X', () => {
  const pts = normalizePolygon([{ x: 10, z: 10 }, { x: 10, z: 15 }, { x: 6, z: 15 }, { x: 6, z: 10 }]);
  close(pts[1].z - pts[0].z, 0, 1e-6);
  pts.forEach((p) => assert.ok(p.x >= -1e-9 && p.z >= -1e-9));
  close(area(pts), 20, 1e-6);
});

test('khoảng tường đặc quanh cửa', () => {
  assert.deepEqual(solidSpans(5, [{ offset: 1, width: 0.9 }, { offset: 3, width: 1.2 }]), [[0, 1], [1.9, 3], [4.2, 5]]);
});

test('khối lượng: tường thực trừ cửa, len trừ cửa đi', () => {
  const room = { points: rectPolygon(5, 4), height: 3, openings: [
    { type: 'door', wall: 0, offset: 1, width: 1, height: 2, sill: 0 },
    { type: 'window', wall: 1, offset: 1, width: 1.5, height: 1, sill: 1 }
  ] };
  const q = quantities(room);
  close(q.wallGross, 54); close(q.openingArea, 3.5); close(q.wallNet, 50.5); close(q.skirting, 17); close(q.volume, 60);
  assert.equal(validateOpenings(room).length, 0);
});

test('DXF: cấu trúc hợp lệ, có layer và tiếng Việt mã hoá', () => {
  assert.equal(dxfText('Phòng ngủ'), 'Ph\\U+00F2ng ng\\U+1EE7');
  const project = { name: 'Nhà A', rooms: [{
    name: 'Phòng khách', height: 2.8, wallThickness: 0.2, ox: 0, oz: 0, points: rectPolygon(5, 4),
    openings: [{ type: 'door', wall: 0, offset: 1, width: 0.9, height: 2.1, sill: 0 }, { type: 'window', wall: 1, offset: 1, width: 1.2, height: 1.4, sill: 0.9 }],
    items: [{ name: 'Tủ', w: 1, d: 0.5, h: 2, x: 2, z: 2 }], measures: [], photos: [{ id: 'p', x: 1, z: 1 }]
  }] };
  const dxf = buildDXF(project, { unit: 'mm' });
  const lines = dxf.split('\r\n');
  assert.equal(lines.length % 2, 0, 'cặp mã nhóm/giá trị');
  assert.equal(lines.at(-1), 'EOF');
  for (const l of ['A-WALL', 'A-DOOR', 'A-GLAZ', 'A-DIMS', 'A-FURN', 'A-PHOTO']) assert.ok(dxf.includes(`\r\n${l}\r\n`), l);
  assert.ok(dxf.includes('\r\nARC\r\n'));
  assert.ok(dxf.includes('\r\n5000\r\n'), 'kích thước 5000mm');
  // Mọi mã nhóm phải là số nguyên
  for (let i = 0; i < lines.length; i += 2) assert.match(lines[i].trim(), /^-?\d+$/, `dòng ${i}`);
});

test('sửa tường phòng chữ L vẫn giữ vuông góc', () => {
  const L = polygonFromWalls([
    { length: 6 }, { length: 4 }, { length: 3 }, { length: 2, turn: -90 }, { length: 3 }, { length: 2 }
  ]).points;
  for (let i = 0; i < 6; i++) {
    const pts = setEdgeLength(L, i, edges(L)[i].len + 0.5);
    close(edges(pts)[i].len, edges(L)[i].len + 0.5, 1e-9);
    const E = edges(pts);
    for (let j = 0; j < 6; j++) { const a = E[j], b = E[(j + 1) % 6]; close(Math.abs(a.ux * b.ux + a.uz * b.uz), 0, 1e-9); }
  }
});

test('góc trong tại các góc tường (vuông, lồi, xiên)', async () => {
  const { cornerAngles, angleAt } = await import('../js/geometry.js');
  for (const pts of [rectPolygon(5, 4), rectPolygon(5, 4).reverse()]) cornerAngles(pts).forEach((a) => close(a, 90, 1e-9));
  const L = polygonFromWalls([{ length: 6 }, { length: 4 }, { length: 3 }, { length: 2, turn: -90 }, { length: 3 }, { length: 2 }]).points;
  const angs = cornerAngles(L).map((a) => Math.round(a));
  assert.equal(angs.filter((a) => a === 270).length, 1);
  assert.equal(angs.filter((a) => a === 90).length, 5);
  close(angs.reduce((s, a) => s + a, 0), (6 - 2) * 180);
  close(angleAt({ x: 1, z: 0 }, { x: 0, z: 0 }, { x: 1, z: 1 }), 45, 1e-9);
});
