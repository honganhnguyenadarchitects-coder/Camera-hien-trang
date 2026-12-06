// Gọi Claude Vision trực tiếp từ trình duyệt (API key người dùng tự nhập, lưu trên thiết bị).
// Dùng structured outputs (output_config.format) để luôn nhận JSON đúng cấu trúc.

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (chính xác nhất)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (nhanh, rẻ hơn)' }
];

const num = { type: 'number' };
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['room', 'openings', 'items', 'confidence', 'notes'],
  properties: {
    room: {
      type: 'object',
      additionalProperties: false,
      required: ['name', 'height', 'corners'],
      properties: {
        name: { type: 'string' },
        height: num,
        corners: {
          type: 'array',
          description: 'Các góc tường mặt bằng theo thứ tự vòng quanh phòng, mét, góc đầu tiên tại (0,0)',
          items: { type: 'object', additionalProperties: false, required: ['x', 'z'], properties: { x: num, z: num } }
        }
      }
    },
    openings: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['type', 'wall', 'offset', 'width', 'height', 'sill'],
        properties: {
          type: { type: 'string', enum: ['door', 'window'] },
          wall: { type: 'integer', description: 'Chỉ số tường: tường i nối góc i tới góc i+1' },
          offset: num, width: num, height: num, sill: num
        }
      }
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'width', 'depth', 'height', 'x', 'z'],
        properties: { name: { type: 'string' }, width: num, depth: num, height: num, x: num, z: num }
      }
    },
    confidence: { type: 'string', enum: ['thấp', 'trung bình', 'cao'] },
    notes: { type: 'string' }
  }
};

function buildPrompt(note, known) {
  return `Bạn là kỹ sư khảo sát hiện trạng kiến trúc. Từ (các) ảnh chụp cùng một phòng, hãy dựng lại mặt bằng hiện trạng.

Quy ước toạ độ: mét, mặt bằng nhìn từ trên xuống, trục x sang phải, trục z hướng xuống (về phía người xem), góc đầu tiên tại (0,0).
- room.corners: các góc tường theo thứ tự vòng quanh chu vi (phòng chữ nhật = 4 góc; phòng chữ L = 6 góc...).
- openings: cửa đi (door) và cửa sổ (window). wall = chỉ số tường (tường i nối góc i và góc i+1), offset = khoảng cách từ góc i tới mép cửa gần nhất, sill = cao độ bậu (cửa đi = 0).
- items: đồ nội thất/vật thể chính, x,z là toạ độ tâm.
- Ước lượng tỉ lệ dựa trên vật chuẩn: cửa đi thường cao 2.0–2.2m, ổ điện cao 0.3–0.4m, công tắc 1.2–1.4m, gạch lát nền phổ biến 600×600 hoặc 800×800, bậc cầu thang cao ~0.15–0.18m.
- confidence: mức tin cậy chung; notes: ghi ngắn những gì không nhìn thấy/chưa chắc chắn.

Vật chuẩn người dùng cung cấp: ${note || 'Không có'}.
${known ? `Số đo thực tế đã có (ưu tiên tuyệt đối, chỉ ước lượng phần còn thiếu): ${known}` : ''}`;
}

/**
 * images: [{ base64, mediaType }]
 * Trả về { room:{name,height,corners}, openings, items, confidence, notes }
 */
export async function analyzeRoomImages({ apiKey, model, images, note, known }) {
  return sanitize(await callJSON({ apiKey, model, images, prompt: buildPrompt(note, known), schema: SCHEMA }));
}

async function callJSON({ apiKey, model, images, prompt, schema, effort = 'high' }) {
  if (!apiKey) throw new Error('Chưa nhập Claude API Key.');
  const content = [
    ...images.map((im) => ({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.base64 } })),
    { type: 'text', text: prompt }
  ];
  const body = {
    model: model || MODELS[0].id,
    max_tokens: 16000,
    output_config: { effort, format: { type: 'json_schema', schema } },
    fallbacks: 'default',
    messages: [{ role: 'user', content }]
  };
  const headers = {
    'x-api-key': apiKey,
    'anthropic-version': '2026-10-21',
    'anthropic-beta': 'server-side-fallback-2026-07-01',
    'content-type': 'application/json',
    'anthropic-dangerous-direct-browser-access': 'true'
  };

  let res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers, body: JSON.stringify(body) });
  let data = await res.json().catch(() => ({}));
  // Nếu tài khoản/khu vực chưa hỗ trợ fallback, gửi lại không kèm tham số này.
  if (!res.ok && /fallback/i.test(data?.error?.message || '')) {
    delete body.fallbacks;
    delete headers['anthropic-beta'];
    res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers, body: JSON.stringify(body) });
    data = await res.json().catch(() => ({}));
  }
  if (!res.ok) throw new Error(data?.error?.message || `Lỗi Claude API (${res.status})`);
  if (data.stop_reason === 'refusal') throw new Error('Claude từ chối xử lý ảnh này. Hãy thử ảnh khác.');
  if (data.stop_reason === 'max_tokens') throw new Error('Phản hồi bị cắt ngắn, hãy thử lại với ít ảnh hơn.');

  const textBlock = (data.content || []).find((b) => b.type === 'text');
  if (!textBlock) throw new Error('Claude không trả về dữ liệu.');
  return JSON.parse(textBlock.text);
}

// ---------- Đọc ảnh chụp màn hình từ app Đo (Measure) của Apple ----------
const MEASURE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['measurements'],
  properties: {
    measurements: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['value_mm', 'kind', 'label'],
        properties: {
          value_mm: { type: 'number', description: 'Giá trị đã đổi ra milimét' },
          kind: { type: 'string', enum: ['wall', 'height', 'door', 'window', 'other'] },
          label: { type: 'string', description: 'Mô tả ngắn: đo cái gì, ở đâu' }
        }
      }
    }
  }
};
const MEASURE_PROMPT = `Ảnh là ảnh chụp màn hình từ app Đo (Measure) của iPhone/iPad hoặc ảnh có ghi số đo (thước laser, ghi tay).
Hãy đọc TẤT CẢ các số đo hiển thị trên ảnh (nhãn trắng trên đường đo vàng/trắng, hoặc số trên màn hình máy đo).
- Đổi về milimét: "3,25 m" = 3250; "325 cm" = 3250; "10 ft 8 in" = 3251. Dấu phẩy là dấu thập phân.
- kind: wall = chiều dài/rộng tường hay sàn (đường đo nằm ngang dọc tường); height = chiều cao trần/tường (đường đo thẳng đứng từ sàn lên trần); door = kích thước cửa đi; window = cửa sổ; other = vật khác.
- label: mô tả ngắn bằng tiếng Việt, VD "Tường dài phía cửa sổ", "Cao trần", "Rộng cửa đi".
Không bịa số không có trên ảnh. Nếu không thấy số đo nào, trả về mảng rỗng.`;

export async function readMeasureShot({ sample, apiKey, model, image, blob }) {
  let data;
  if (sample) {
    try {
      data = await sample.json(`${MEASURE_PROMPT}\n\nChỉ trả về MỘT đối tượng JSON theo JSON Schema:\n${JSON.stringify(MEASURE_SCHEMA)}`, { images: [blob], modelTier: 'complex', cache: false });
    } catch (e) { throw new Error(e?.message || 'Lỗi gọi Claude.'); }
  } else {
    data = await callJSON({ apiKey, model, images: [image], prompt: MEASURE_PROMPT, schema: MEASURE_SCHEMA, effort: 'medium' });
  }
  const kinds = ['wall', 'height', 'door', 'window', 'other'];
  return (data?.measurements || [])
    .map((m) => ({ mm: Math.round(+m.value_mm), kind: kinds.includes(m.kind) ? m.kind : 'other', label: String(m.label || '').slice(0, 80) }))
    .filter((m) => m.mm > 0 && m.mm < 100000);
}

/** Trong trang Claude: hỏi qua capability `sample` (tài khoản Claude của người xem, không cần key). */
export async function analyzeWithSampler(sample, { blobs, note, known }) {
  const prompt = `${buildPrompt(note, known)}

Chỉ trả về MỘT đối tượng JSON đúng theo JSON Schema sau, không kèm chữ nào khác:
${JSON.stringify(SCHEMA)}`;
  try {
    const data = await sample.json(prompt, { images: blobs, modelTier: 'complex', cache: false });
    return sanitize(data || {});
  } catch (e) {
    const msg = {
      not_granted: 'Bạn chưa cho phép trang dùng Claude.',
      rate_limited: 'Đang gửi quá nhiều yêu cầu hoặc đã hết hạn mức, thử lại sau.',
      image_rejected: 'Ảnh không hợp lệ hoặc quá lớn.',
      invalid_json: 'AI trả lời sai định dạng, bấm phân tích lại.',
      refused: 'Claude từ chối xử lý ảnh này.'
    }[e?.code];
    throw new Error(msg || e?.message || 'Lỗi gọi Claude.');
  }
}

function sanitize(p) {
  const pos = (v, d) => (Number.isFinite(+v) && +v > 0 ? +v : d);
  let corners = (p.room?.corners || []).map((c) => ({ x: +c.x || 0, z: +c.z || 0 }));
  if (corners.length < 3) corners = [{ x: 0, z: 0 }, { x: 5, z: 0 }, { x: 5, z: 4 }, { x: 0, z: 4 }];
  return {
    room: { name: p.room?.name || 'Phòng AI', height: pos(p.room?.height, 2.8), corners },
    openings: (p.openings || []).filter((o) => o.wall >= 0 && o.wall < corners.length).map((o) => ({
      type: o.type === 'window' ? 'window' : 'door',
      wall: o.wall | 0,
      offset: Math.max(0, +o.offset || 0),
      width: pos(o.width, 0.9),
      height: pos(o.height, o.type === 'window' ? 1.4 : 2.1),
      sill: Math.max(0, +o.sill || 0)
    })),
    items: (p.items || []).map((it, i) => ({
      name: it.name || `Vật thể ${i + 1}`,
      w: pos(it.width, 0.8), d: pos(it.depth, 0.5), h: pos(it.height, 0.8),
      x: +it.x || 0.5, z: +it.z || 0.5, rot: 0
    })),
    confidence: p.confidence || '',
    notes: p.notes || ''
  };
}
