// 家屬表單：把 Google 表單的新回覆放進案件的待審區（cases/{id}/intake），和 gas/後端.js 合成同一份。
// 只讀表單、只新增待審資料，不改案件；要不要採用由帶隊官或幹部在 App 決定。
// 代號不對、已停用、案件已結案就不收，只留在表單裡。記錄不能出現姓名、內容、代號，也不能照抄 Google 的回應。
//
// 指令碼屬性：
//   FORM_ID        表單編號（編輯畫面網址 /forms/d/ 後面那一段）。沒填就整段略過
//   FORM_LINK      預先填寫的連結，代號那一題填 CASECODE。後端會放到 settings/familyForm 給 App 用
//   FORM           讀到哪裡（程式自己寫；刪掉就全部重讀一次，不會重複寫入）

const FORM_OVERLAP_MS = 5 * 60 * 1000; // 較早送出的回覆可能較晚才讀得到，每次往回多看 5 分鐘

// 自己接住錯誤：表單有問題時只算這一項失敗，其他工作和執行時間都不受影響
function importFamily_(run, stopAt) {
  try {
    const props = PropertiesService.getScriptProperties();
    const id = (props.getProperty('FORM_ID') || '').trim();
    const saved = JSON.parse(props.getProperty('FORM') || '{}');
    if ((!id && !saved.id) || Date.now() > stopAt) return;
    if (!id) {
      // 設定拿掉了：App 不能再產生沒有人讀的連結
      must_([{ delete: name_('settings/familyForm') }]);
      props.setProperty('FORM', '{}');
      return;
    }
    if (!/^[\w-]+$/.test(id)) throw new Error('FORM_ID 不正確，請只填表單編號');
    const state = saved.id === id ? saved : { id, link: null, since: '1970-01-01T00:00:00.000Z', todo: [] };
    const save = () => props.setProperty('FORM', JSON.stringify(state));
    try {
      readForm_(run, stopAt, state, save);
    } finally {
      publishForm_(run, (props.getProperty('FORM_LINK') || '').trim(), state, save);
    }
  } catch (e) {
    run.failed++;
    console.error(`家屬表單沒有處理完：${e.message}`);
  }
}

// App 用這個連結加上案件代號。連結沒變就不寫；填錯就收掉，App 不能再用舊的。link 是 null 代表剛換表單
function publishForm_(run, link, state, save) {
  if (link && !isFamilyTemplate(link)) {
    run.failed++;
    console.error('FORM_LINK 不正確：請用表單的「預先填寫」連結，只填代號那一題，內容是 CASECODE');
    link = '';
  }
  if (state.link === link) return;
  must_([link
    ? { update: { name: name_('settings/familyForm'), fields: encodeFields({ link }) } }
    : { delete: name_('settings/familyForm') }]);
  state.link = link;
  save();
}

function readForm_(run, stopAt, state, save) {
  const began = Date.now();
  const fresh = [];
  let page = '';
  do {
    if (Date.now() > stopAt) return; // 還沒讀完，進度不動，下次重讀
    const got = formGet_(`${state.id}/responses?filter=${encodeURIComponent(`timestamp >= ${state.since}`)}${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
    fresh.push(...(got.responses || []));
    page = got.nextPageToken || '';
  } while (page);

  const todo = [];
  const work = [
    ...fresh.map((r) => [r.responseId, () => r]),
    // 上次沒做完的。已經從表單刪掉的就不用再試
    ...state.todo.filter((rid) => !fresh.some((r) => r.responseId === rid)).map((rid) => [rid, () => formGet_(`${state.id}/responses/${encodeURIComponent(rid)}`, true)]),
  ].filter(([rid]) => /^[\w-]{1,300}$/.test(rid));
  const titles = work.length ? formTitles_(formGet_(state.id)) : null;
  let taken = 0;
  let unknown = 0;
  work.forEach(([rid, read]) => {
    if (Date.now() > stopAt) return void todo.push(rid);
    try {
      const response = read();
      const result = response ? takeFamily_(rid, response, titles) : '';
      if (result === 'taken') taken++;
      if (result === 'unknown') unknown++;
    } catch (e) {
      todo.push(rid);
      run.failed++;
      console.error(`有一份家屬表單沒有收進來：${e.message}`);
    }
  });
  const since = new Date(Math.max(began - FORM_OVERLAP_MS, Date.parse(state.since))).toISOString();
  // 屬性一格上限 9 KB：沒做完的太多就不往前推，下次從原本的時間重讀
  if (JSON.stringify(todo).length < 7000) Object.assign(state, { since, todo });
  save();
  if (taken) run.family = taken;
  if (taken || unknown) console.log(`家屬表單：收進 ${taken} 份，${unknown} 份對不到可用的案件代號`);
}

// 收一份回覆。taken 收進來了、unknown 代號不能用、空字串是以前收過
function takeFamily_(rid, response, titles) {
  if (!titles.code) throw new Error(`表單沒有「${FAMILY_CODE_TITLE}」這一題`);
  const given = response.answers || {};
  // 題目刪掉重建會換編號：對不到的答案也留著，放進「其他」
  const gone = Object.keys(given).filter((qid) => !titles.list.some(([q]) => q === qid)).map((qid) => [qid, '已刪除的題目']);
  const { code, answers } = familyAnswers([...titles.list, ...gone].filter(([qid]) => given[qid]).map(([qid, title]) => [title, ((given[qid].textAnswers || {}).answers || []).map((a) => a.value)]));
  if (!isFamilyCode(code)) return 'unknown';
  const [found] = get_([`familyLinks/${code}`]);
  const caseId = found && found.data.caseId;
  if (!found || found.data.active !== true || !okId_(caseId)) return 'unknown';
  const paths = [`familyLinks/${code}`, `cases/${caseId}`, `cases/${caseId}/intake/${rid}`];
  let result = '';
  atomic_(paths, ([link, theCase, old]) => {
    result = '';
    if (old) return [];
    result = 'unknown';
    // 剛好被停用、案件剛結案或刪除。還沒切換權限前的結案只記在狀態
    if (!link || link.data.active !== true || !theCase || theCase.data.closedAtMs || (theCase.data.meta || {}).status === '結案') return [];
    result = 'taken';
    return [update_(newDoc_(paths[2]), { status: 'pending', answers, submittedAt: new Date(response.createTime || response.lastSubmittedTime) }, { stamps: ['at'] })];
  }, ['active', 'closedAtMs', 'meta.status', 'status']);
  return result;
}

// 題目編號與文字。code：有沒有代號那一題
function formTitles_(form) {
  const list = (form.items || []).filter((i) => i.questionItem && i.questionItem.question).map((i) => [i.questionItem.question.questionId, i.title || '']);
  return { list, code: list.some(([, t]) => familyTitle(t) === familyTitle(FAMILY_CODE_TITLE)) };
}

// 讀表單。gone：不存在時回傳 null
function formGet_(path, gone = false) {
  const { project } = base_();
  const res = UrlFetchApp.fetch(`https://forms.googleapis.com/v1/forms/${path}`, {
    method: 'get',
    muteHttpExceptions: true,
    headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}`, 'x-goog-user-project': project },
  });
  const code = res.getResponseCode();
  if (gone && code === 404) return null;
  let data = null;
  try {
    data = JSON.parse(res.getContentText());
  } catch (e) {
    // 解析失敗的訊息會帶出內容，不能照抄
  }
  if (code !== 200 || !data) throw new Error(`Google 表單回應 ${code}`);
  return data;
}

// setup 用：告訴部署的人表單設定對不對。有問題只提醒，不擋其他工作
function checkForm_() {
  const props = PropertiesService.getScriptProperties();
  const id = (props.getProperty('FORM_ID') || '').trim();
  if (!id) return console.log('沒有設定家屬表單（FORM_ID），略過');
  try {
    const { list } = formTitles_(formGet_(encodeURIComponent(id)));
    const have = list.map(([, t]) => familyTitle(t));
    const missing = [FAMILY_CODE_TITLE, ...FAMILY_FIELDS.map((f) => f.title)].filter((t) => !have.includes(familyTitle(t)));
    if (missing.length) console.error(`家屬表單少了這些題目，或文字不一樣：${missing.join('、')}`);
    if (!isFamilyTemplate((props.getProperty('FORM_LINK') || '').trim())) console.error('FORM_LINK 不正確：請用表單的「預先填寫」連結，只填代號那一題，內容是 CASECODE');
    if (!missing.length) console.log('讀得到家屬表單，題目都對得上');
  } catch (e) {
    console.error(`讀不到家屬表單：${e.message}。請確認 FORM_ID、Google Forms API 已啟用，並重新授權`);
  }
}
