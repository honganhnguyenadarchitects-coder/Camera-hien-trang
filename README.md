# Camera hiện trạng

Ứng dụng web một trang (một file `index.html`) dùng camera iPad / điện thoại để quét hiện trạng phòng, dựng không gian 3D và xuất mặt bằng.

## Tính năng

- **Quét bằng camera:** chụp góc phòng (có lưới căn) rồi gửi Claude Vision AI ước lượng kích thước phòng và đồ nội thất.
- **Quét AR thực tế (WebXR):** chấm trực tiếp các góc tường qua camera để dựng phòng.
- **Chỉnh phòng & vật thể:** nhập tay kích thước phòng, thêm/xóa đồ nội thất hiện trạng.
- **Đo bắt điểm 3D:** bắt dính góc đỉnh, trung điểm cạnh, lưới sàn 0.1 m; hiển thị khoảng cách và ΔX, ΔY, ΔZ.
- **Xuất hồ sơ:** file AutoCAD `.DXF` (layer WALLS, FURNITURE, DIMENSIONS, TEXT) và PDF mặt bằng A4.

## Cách dùng

1. Mở `index.html` qua **HTTPS** (ví dụ bật GitHub Pages cho repo này) để trình duyệt cho phép dùng camera.
2. Nhập Claude API Key ở tab "Quét Cam/AR" (key chỉ lưu trên thiết bị của bạn, trong localStorage).
3. Chụp ảnh hoặc chọn ảnh có sẵn, bấm "Phân tích ảnh & Dựng 3D".
4. Chỉnh lại kích thước, đo bắt điểm, rồi xuất DXF / PDF.

## Thư viện dùng

- [three.js](https://threejs.org/) 0.169.0 (qua unpkg)
- [jsPDF](https://github.com/parallax/jsPDF) 2.5.1 (qua cdnjs)
