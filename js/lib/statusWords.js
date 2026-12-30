// 依登入狀態、有沒有案件，決定畫面要寫什麼。純函式，測試在 tests/statusWords.test.mjs。

// 儲存按鈕與下面的說明。按下去之前就要看得出來：會存到哪裡、誰會收到
// staysHere：登入了也只會存在手機（見 js/saveStatus.js）；hasRole：已經讀到這個帳號的權限
export function saveWords({ authKnown, signedIn, hasRole = true, staysHere = false, restricted, practice }) {
  const who = restricted && !practice ? '參與的人' : '全隊';
  if (signedIn && !hasRole) return { who, cloud: false, button: '儲存', note: '還沒確認這個帳號的權限，可能會先存在這支手機。' };
  if (signedIn && staysHere) return { who, cloud: false, button: '儲存到這支手機', note: '這個案件只會存在這支手機，其他人看不到。' };
  if (signedIn) return { who, cloud: true, button: '儲存並上傳', note: `儲存後會同時上傳到雲端，${who}會自動收到。離線時先存在手機，連線後會自動上傳。` };
  if (!authKnown) return { who, cloud: false, button: '儲存', note: '正在確認登入狀態…' };
  return { who, cloud: false, button: '儲存到這支手機', note: '你還沒登入，只會存在這支手機，其他人看不到。登入後再上傳。' };
}

// 摘要最上面的「尚未上傳」。不用提醒時回傳 null；action：login 去登入、upload 直接上傳
export function unsentNote(c, { authKnown, signedIn, canCreate }) {
  const cloud = c?._sync?.source === 'cloud';
  if (!c || !authKnown || (cloud && !c._localEdit)) return null;
  // 和雲端不同而另存的副本：直接上傳會多出一個重複的案件
  if (c._sync?.from === 'cloud') return { title: '這是手機上的版本', text: '只存在這支手機。請和雲端的案件比對，把還需要的內容補回去。', action: null };
  if (!cloud) {
    return { title: '尚未上傳', text: '這個案件只存在這支手機，其他人看不到。', action: !signedIn ? 'login' : canCreate ? 'upload' : null };
  }
  return signedIn
    ? { title: '有修改尚未上傳', text: '這些修改只在這支手機，其他人看不到。請確認內容，需要的話再改一次並儲存。', action: null }
    : { title: '有修改尚未上傳', text: '這些修改只在這支手機，其他人看不到。登入後，請確認修改有沒有上傳。', action: 'login' };
}

// 手機上還沒有案件時，每一頁要說明下一步
export function noCaseWords({ tab, signedIn, canCreate }) {
  const sync = { href: '#/cases', label: '同步與登入' };
  const add = { href: '#/edit', label: '新增案件' };
  const text = !signedIn
    ? '先登入取得案件，或自己新增一個案件。'
    : canCreate
      ? '到「同步與登入」取得案件，或自己新增一個案件。'
      : '目前沒有你參與的案件。請帶隊官或幹部把你加入，再到「同步與登入」同步。';
  return {
    title: '還沒有案件',
    text: text + (tab === 'map' ? '有了案件，就能在這一頁下載離線底圖。' : ''),
    links: canCreate ? [sync, add] : [sync],
  };
}

// 定位頁「到各標記的距離」還算不出來時要寫什麼；算得出來回傳 null
export function distanceWait({ hasPos, denied, error, hasCase }) {
  if (hasPos) return hasCase ? null : '先選擇案件，才會列出到各標記的距離。';
  if (denied) return '定位權限未開啟，無法計算距離。';
  if (error) return '還沒取得位置，無法計算距離。';
  return '等待定位…';
}
