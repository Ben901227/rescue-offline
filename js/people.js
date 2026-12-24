// 人員、活動、積分的雲端讀寫。規則見 firestore.rules。

// 全部人員，依期別、姓名排序：[{ id, name, cohort, note, points, periodPoints, updatedAt }]，id 就是 personId
export async function listPeople() {
  return [];
}
