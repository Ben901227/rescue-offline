// 上傳者顯示名字：照片上存了名字（byName）就用名字，沒有就顯示 email @ 前面那段。

const MAX = 30;

// 以畫面上看到的一個字為單位切到 30 字（不會切壞 emoji）
export function cutName(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  const chars = typeof Intl.Segmenter === 'function' ? Array.from(new Intl.Segmenter().segment(s), (x) => x.segment) : Array.from(s);
  return chars.slice(0, MAX).join('');
}

export const shortEmail = (mail) => (typeof mail === 'string' ? mail.split('@')[0] : '');

// 一筆有 by（email）、byName（名字）的資料，畫面上要顯示的上傳者
export function personLabel(p) {
  return cutName(p?.byName) || shortEmail(p?.by);
}

// 自己的名字：管理員在名單上填的名字優先，其次是 Google 帳號名字
export function pickName(member, googleName) {
  return cutName(member?.name) || cutName(member?.googleName) || cutName(googleName);
}
