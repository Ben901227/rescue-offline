// 握手範圍圖磚的背景執行緒：主畫面拖曳、縮放時不會被計算卡住。
//   { type: 'masks', masks }：換一組遮罩
//   { type: 'tile', id, x, y, z, size }：算一張圖磚，回傳 { id, data }（沒有東西時 data 是 null）
import { renderTile } from './lib/handshakeTile.js';

let masks = [];

onmessage = ({ data: msg }) => {
  if (msg.type === 'masks') {
    masks = msg.masks;
    return;
  }
  const data = renderTile(masks, msg);
  postMessage({ id: msg.id, data }, data ? [data.buffer] : []);
};
