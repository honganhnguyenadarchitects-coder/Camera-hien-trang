# Camera Hiện Trạng

Web app khảo sát hiện trạng kiến trúc chạy trên iPad / điện thoại / máy tính: quét phòng, dựng mặt bằng đa giác + 3D, đặt cửa, chụp ảnh gắn vị trí, rồi xuất hồ sơ **PDF (mặt bằng, mặt đứng, ảnh, khung tên)** và **AutoCAD DXF**. Không cần cài đặt, dữ liệu lưu ngay trên thiết bị và dùng được khi mất mạng.

## Tính năng chính

| Nhóm | Tính năng |
|---|---|
| **Thu thập số liệu** | Quét AR (WebXR): chấm góc tường → mặt bằng đa giác thật (chữ L, vát góc…), **đo chiều cao trần trong AR**, thước đo nhanh 2 điểm |
| | **Nhập theo thước laser**: mỗi dòng 1 tường (`dài [góc rẽ]`), tự khép kín và **bình sai sai số khép** (Bowditch) |
| | **Ảnh + Claude AI** (Opus 5.5 / Sonnet 5.5): 1–6 ảnh một phòng → góc tường, chiều cao, cửa đi, cửa sổ, nội thất; có thể dùng số đo thật làm chuẩn |
| | **Mở mô hình LiDAR** `.glb/.obj` (3D Scanner App, Scaniverse, Polycam…) làm nền để đo bắt điểm lên bề mặt quét và vẽ lại mặt bằng |
| **Biên tập** | Vẽ phòng trên lưới 1 cm (tự bắt thẳng trục), kéo góc, chèn góc, **vuông góc hoá ±8°**, sửa chiều dài từng tường (phòng vuông vẫn giữ vuông) |
| | Cửa đi / cửa sổ trên từng tường (vị trí, rộng, cao, bậu) — chạm thẳng lên tường 3D để đặt |
| | Nhiều phòng trong một dự án, đặt vị trí trên tổng mặt bằng; hoàn tác (Ctrl/Cmd+Z) |
| | Đo bắt điểm 3D: góc, trung điểm, bề mặt mô hình quét, lưới 1 cm |
| | Ảnh hiện trạng gắn vị trí đứng chụp (P1, P2… khớp với bản vẽ), ghi chú từng ảnh và từng phòng |
| **Xuất hồ sơ** | **PDF A3/A4 vector, tiếng Việt có dấu**, tỷ lệ chuẩn (1:50, 1:75, 1:100…): tổng mặt bằng + bảng thống kê, mặt bằng chi tiết từng phòng (tường 2 nét tô đặc, ký hiệu cửa, chuỗi kích thước mm), **mặt đứng triển khai từng tường**, trang ảnh, khung tên |
| | **DXF R12** (AutoCAD/ZWCAD/BricsCAD/GstarCAD): layer `A-WALL`, `A-DOOR`, `A-GLAZ`, `A-FURN`, `A-DIMS`, `A-ANNO-TEXT`, `A-AREA`, `A-PHOTO`, đơn vị mm hoặc m, giữ tiếng Việt |
| | **Bảng khối lượng CSV** (diện tích sàn/trần, tường thực trừ cửa, len chân tường, thể tích) và **mô hình 3D `.glb`** |
| **Dữ liệu** | Tự lưu vào IndexedDB, nhiều dự án; sao lưu/mở lại file `.cht.json` (kèm ảnh) |
| | PWA: "Thêm vào màn hình chính" / "Cài app", chạy offline sau lần mở đầu |

## Dùng ngay

1. Bật **GitHub Pages** cho repo (Settings → Pages → Deploy from branch → `main` / root). Camera, AR và chế độ offline cần HTTPS.
2. Mở link Pages trên iPad/điện thoại → Chia sẻ → **Thêm vào Màn hình chính**.
3. Tab **Quét**: chọn cách lấy số liệu phù hợp thiết bị:
   - Android (Chrome, có ARCore): **Quét AR**.
   - iPhone/iPad: Safari chưa hỗ trợ WebXR, nên dùng **thước laser**, **ảnh + AI**, hoặc quét LiDAR bằng app khác rồi mở file `.glb`.
4. Tab **Mặt bằng**: kiểm tra, sửa chiều dài tường, thêm cửa, chỉnh cao trần/dày tường.
5. Tab **Đo & Ảnh**: chụp ảnh hiện trạng, chạm để ghim vị trí.
6. Tab **Xuất**: PDF / DXF / CSV / GLB.

### Cú pháp nhập thước laser

Đi dọc tường **ngược chiều kim đồng hồ** (nhìn từ trên), mỗi dòng một tường:

```
6.00          ← mặc định rẽ trái 90°
4.00
3.00
2.00 -90      ← góc lồi vào trong phòng: rẽ phải
3.00
2.00          ← có thể bỏ dòng cuối, app tự khép kín
```

### Claude API

Nhập API key ở tab Quét (chỉ lưu trên thiết bị, gửi thẳng tới `api.anthropic.com`). Mặc định dùng `claude-opus-5-5`; có thể chọn `claude-sonnet-5-5` để nhanh và rẻ hơn. Kết quả AI là ước lượng, nên kiểm tra lại bằng thước.

## Phát triển

Không cần build. Chạy máy chủ tĩnh bất kỳ:

```bash
npm start          # http://localhost:8080
npm test           # kiểm thử hình học + DXF (Node 20+)
```

Cấu trúc:

```
index.html            giao diện
css/app.css
js/app.js             cảnh 3D, tương tác, AR, camera, panel
js/geometry.js        hình học mặt bằng (thuần JS, có test)
js/store.js           IndexedDB + mô hình dữ liệu dự án
js/claude.js          gọi Claude Vision (structured outputs)
js/export-dxf.js      xuất DXF R12
js/export-pdf.js      xuất PDF (jsPDF + font Roboto nhúng)
sw.js, manifest.webmanifest, icons/   PWA
fonts/                Roboto (Apache 2.0), đã lọc bảng chữ Latin + tiếng Việt
```

Thư viện: [three.js](https://threejs.org/) 0.169.0, [jsPDF](https://github.com/parallax/jsPDF) 2.5.1 (qua CDN, được cache offline).

## v2.1 – Chạy trong Claude + tính năng như app khảo sát
- Góc ° tại từng góc tường, chiều dài mm từng tường (3D, 2D và AR).
- Nút **2D ⇄ 3D** chạm một lần; mặt bằng 2D kiểu bản vẽ xanh hoặc **CAD nền tối**; chạm tường trên 2D để nhập chiều dài.
- Chọn **vật liệu sàn** (gỗ, gạch 600/800, marble, xi măng) và màu tường.
- **Đi dạo 3D** trong phòng (kéo để nhìn, nút mũi tên/WASD để đi, đi qua cửa đi).
- AR Android: nhãn mm/góc nổi trên hình camera + mặt bằng nhỏ hiện dần.
- Chạy như trang Artifact trong Claude: camera iPad qua ô chụp ảnh của hệ thống, AI dùng tài khoản Claude (không cần API key), dự án lưu theo tài khoản, DXF/GLB tải về dạng .zip.
