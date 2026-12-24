// Gmail 綁定的比對。純函式，App（管理員核准）和後端（自動綁定）共用同一份，測試在 tests/bindMatch.test.mjs。

export const MAX_ATTEMPTS = 5; // 錯幾次就轉給管理員

// 姓名：全形轉半形，去掉空白、看不見的字元和括號備註，例如「王小明（三期幹部）」→「王小明」
export function normName(s) {
  let t = String(s ?? '').normalize('NFKC').replace(/[\s\p{Cf}]/gu, '');
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(/\([^()]*\)|\[[^[\]]*\]|【[^【】]*】/g, '');
  }
  return t;
}

// 手機：只留數字，+886912345678、912345678 都變成 0912345678。不是手機號碼時原樣留下數字，由呼叫的人檢查
export function normPhone(s) {
  const d = String(s ?? '').normalize('NFKC').replace(/\D/g, '');
  const m = /^(?:(?:00)?886)?0?(9\d{8})$/.exec(d);
  return m ? `0${m[1]}` : d;
}

const isMobile = (s) => /^09\d{8}$/.test(s);
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const lower = (s) => String(s ?? '').trim().toLowerCase();

// 一筆申請和名冊上一個人比對。
//   all：四項全對　found：姓名相同，或另外三項都相同，也就是「找得到這個人、只是填錯」　complete：名冊資料齊全，可以自動比對
function check(input, c) {
  const name = normName(input.name);
  const phone = normPhone(input.phone);
  const theirs = normPhone(c.phone);
  const sameName = !!name && normName(c.name) === name;
  const sameRest = Number.isInteger(input.cohort) && c.cohort === input.cohort
    && isMobile(phone) && theirs === phone
    && isDay(input.birthday) && c.birthday === input.birthday;
  return { all: sameName && sameRest, found: sameName || sameRest, complete: Number.isInteger(c.cohort) && isMobile(theirs) && isDay(c.birthday) };
}
// 這筆申請是不是衝著這個人來的（後端用來累計這個人被填錯幾次）
export const looksLike = (input, c) => check(input, c).found;

// 決定一筆申請的結果。
//   input：申請的 { name, cohort, phone, birthday }；attempts：這個帳號之前已經錯幾次
//   account：申請的帳號 { email, role, personId }，不在名單內時 role 是 null；personId 是這個帳號已經綁定的人
//   restricted：案件是否已改成只有參與的人看得到（settings/access.cases == 'restricted'）
//   candidates：名冊上姓名或手機可能相符的人 [{ personId, name, cohort, phone, birthday, email, fails, hold }]
//     email：已綁的 Gmail；fails：這個人被填錯幾次，不分帳號，防止換帳號一直猜；hold：移出名單時做的記號
// 回傳 { status: 'linked', personId } | { status: 'mismatch', attempts, reason } | { status: 'manual', reason, attempts? }
// 只要和填的內容有關，沒綁定成功一律是 mismatch 並計次，第 5 次才 manual：從結果看不出姓名在不在名冊、哪一項錯、是否已經有人綁定。
// reason 只給管理員看，不能寫進申請人讀得到的地方。
export function decideBind({ input, attempts = 0, account, restricted, candidates }) {
  const manual = (reason) => ({ status: 'manual', reason });
  if (account.role === 'trainee') return manual('trainee');
  // 切換前就加進名單的人會看到全部案件，所以名單外的帳號先不開通
  if (!account.role && !restricted) return manual('notOpen');
  if (attempts >= MAX_ATTEMPTS) return manual('attempts');

  const no = (reason) => ({ status: attempts + 1 >= MAX_ATTEMPTS ? 'manual' : 'mismatch', reason, attempts: attempts + 1 });
  const checked = candidates.map((c) => ({ c, ...check(input, c) }));
  const found = checked.filter((x) => x.found);
  if (found.some((x) => x.c.fails >= MAX_ATTEMPTS)) return no('guessed');

  const hits = checked.filter((x) => x.all);
  if (hits.length > 1) return no('many');
  if (hits.length === 1) {
    const p = hits[0].c;
    if (p.email && lower(p.email) !== lower(account.email)) return no('taken');
    if (account.personId && account.personId !== p.personId) return no('accountLinked');
    // 名冊上就是這個 Gmail，卻不在名單內：是被管理員移出的，不能自己申請回來
    if (p.email && !account.role) return no('removed');
    // 從沒綁定過就被移出名單的人：換別的 Gmail 也一樣，要由管理員核准
    if (p.hold) return no('removed');
    return { status: 'linked', personId: p.personId };
  }
  if (!found.length) return no('notFound');
  return no(found.some((x) => !x.complete) ? 'incomplete' : 'wrong');
}
