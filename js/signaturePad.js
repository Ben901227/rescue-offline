// 手寫簽名板。筆跡用「佔寬度的比例」記錄，手機轉向或畫面大小改變時重畫，不會不見。
// 底色固定白、筆跡固定深色：深色模式下存出來的圖也看得清楚，畫面看到的就是存下來的樣子。

const RATIO = 0.5; // 高是寬的一半，轉向時不變
const INK = '#1c1917';
const PAPER = '#ffffff';
const MIN_LENGTH = 0.25; // 畫的總長度至少是寬度的四分之一，才算簽名
const MIN_STROKE = 0.02; // 比這短的是點一下或手抖，不算進長度
const IMAGE_MAX = 200 * 1024;
const SIZES = [800, 640, 480, 360, 240];

const strokeLength = (s) => s.slice(1).reduce((n, p, i) => n + Math.hypot(p[0] - s[i][0], p[1] - s[i][1]), 0);

function drawStroke(ctx, s, width) {
  ctx.beginPath();
  ctx.moveTo(s[0][0] * width, s[0][1] * width);
  for (const [x, y] of s.length > 1 ? s.slice(1) : s) ctx.lineTo(x * width, y * width);
  ctx.stroke();
}
function paint(ctx, strokes, width) {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, width, width * RATIO);
  Object.assign(ctx, { strokeStyle: INK, lineWidth: Math.max(1.5, width * 0.007), lineCap: 'round', lineJoin: 'round' });
  for (const s of strokes) drawStroke(ctx, s, width);
}

// 在 el 裡放一個簽名板。onChange：畫完一筆或清除（給按鈕判斷能不能按）
//   toImage()  簽名圖（data URL，不超過 200 KB）；還沒簽是 null
export function openSignaturePad(el, { onChange = () => {}, label = '簽名欄，請用手指簽名' } = {}) {
  const canvas = document.createElement('canvas');
  canvas.className = 'sign-pad';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label);
  el.append(canvas);
  let strokes = [];
  let now = null; // 正在畫的那一筆，與畫它的手指

  let ctx = null;
  let width = 0;

  const redraw = () => {
    width = canvas.getBoundingClientRect().width;
    if (!width) return; // 還沒顯示出來
    const dpr = globalThis.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(width * RATIO * dpr);
    ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    paint(ctx, strokes, width);
  };
  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.width];
  };
  const end = (e) => {
    if (now?.id !== e.pointerId) return;
    now = null;
    onChange();
  };
  canvas.addEventListener('pointerdown', (e) => {
    if (now || e.button) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId); // 手指滑出框外再回來，還是同一筆
    now = { id: e.pointerId, stroke: [at(e)] };
    strokes.push(now.stroke);
    if (ctx) drawStroke(ctx, now.stroke, width);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (now?.id !== e.pointerId) return;
    now.stroke.push(at(e));
    if (ctx) drawStroke(ctx, now.stroke.slice(-2), width);
  });
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  // 面板可以往下滑關閉（ui.js），簽名時不要觸發
  for (const k of ['touchstart', 'touchmove']) canvas.addEventListener(k, (e) => e.stopPropagation(), { passive: true });
  new ResizeObserver(redraw).observe(canvas);
  redraw();

  const isEmpty = () => strokes.map(strokeLength).filter((n) => n >= MIN_STROKE).reduce((a, b) => a + b, 0) < MIN_LENGTH;
  return {
    isEmpty,
    isBlank: () => !strokes.length, // 一筆都沒有；有筆跡但太短時 isEmpty 是 true、這個是 false
    clear() {
      strokes = [];
      now = null;
      redraw();
      onChange();
    },
    toImage() {
      if (isEmpty()) return null;
      const out = document.createElement('canvas');
      for (const size of SIZES) {
        out.width = size;
        out.height = size * RATIO;
        paint(out.getContext('2d'), strokes, size);
        const image = out.toDataURL('image/png');
        if (image.length <= IMAGE_MAX) return image;
      }
      return null;
    },
  };
}
