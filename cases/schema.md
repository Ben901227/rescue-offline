# 案件 JSON 欄位說明

對應「東搜搜救紀錄 v1.1」範本。複製 `template.json` 填寫後，在 App「案件」頁匯入。
空白欄位不會顯示。**案件檔含個資，只在搜救人員間傳遞，不要放到公開網站。**

| 欄位 | 說明 |
| --- | --- |
| `id` | 案件代號，唯一，例如 `shifanshan-2026-10`（必填） |
| `meta.name` | 案件短名，顯示在頂部（必填） |
| `meta.title` / `team` / `reportDate`(YYYY-MM-DD) / `location` / `commandPost` / `dailyMeeting` / `updated` | 案件基本資料 |
| `meta.missingDate`(YYYY-MM-DD) | 失蹤日期，選填。已尋獲且 `found.time` 有年月日時，用來顯示「失蹤後第 N 天尋獲」（當天算第 1 天）；未填時改用 `reportDate`，顯示「通報後第 N 天尋獲」 |
| `meta.assembly` | 集合與出發時間，字串陣列 |
| `meta.status` | 搜索中／已尋獲／暫停／結案。填了發現座標（`found.lat`、`found.lng`）而狀態是「搜索中」或未填時，視為「已尋獲」；未填且沒有座標時，有 `found` 即為「已尋獲」，否則「搜索中」 |
| `meta.notice` | 頂部提醒文字 |
| `report` | 通報事由（哪裡、何時、原因、如何發生） |
| `subject` | 失聯者：`name` `nickname` `gender` `age` `height` `weight` `hair` `medical` `phone` `phoneOS` `mapReading` `experience`；`styles` 行路風格陣列；`social` `[{type, value}]`；`notes` 質性分析 `[{source, text}]` |
| `reporter` | 通報人：`name` `relation` `phone` `line` |
| `clothing` | 當天穿著 `[{part, item, desc}]` |
| `gear` | 登山裝備 `[{item, desc}]` |
| `ipp` | IPP 初始搜索計畫點與最後目擊：`lastSeen` `likelyArea` `lastContact`；`contacts` `[{name, phone, note}]`；`lat` `lng`（IPP 座標）；`pls` `{lat, lng, note}` PLS 最後目擊位置；`lkp` `{lat, lng, note}` LKP 最後已知位置；`rings` 地圖距離圈半徑（公里）陣列，未填用 `[1.6, 3]`，空陣列表示不畫 |
| `itinerary` | 原定行程 `[{day, date, plan}]` |
| `retreatPlan` | 撤退計畫及隊伍其他資訊 |
| `area.signal` / `area.weather` | 訊號握手、天氣 |
| `area.signalPoints` | 可通訊／訊號點 `[{name, via, lat, lng, note}]`：`name` 地點描述、`via` 哪一家電信或哪個無線電頻道、`note` 備註；座標選填（沒有就填 `null`），有座標的會畫在地圖上 |
| `area.localContacts` | 當地聯絡人 `[{name, phone, note}]` |
| `area.bbox` | 搜索範圍 `[[南緯度, 西經度], [北緯度, 東經度]]`，用於地圖初始畫面與離線下載 |
| `area.markers` | 地圖標記 `[{name, type, lat, lng, note}]`；`type` 可為 `ipp`(初始搜索計畫點) `camp` `cp`(指揮所) `poi`；座標未知填 `null`，隊員可在地圖長按補上（只存本機） |
| `teams` | 任務分組 `[{date, name, members, area, channel, note}]` |
| `routes` | 搜救路線 `[{id, name, team, color, note, points: [[緯度, 經度], ...], updated}]`；在 App 地圖上規劃，離線也可畫，儲存時上傳 |
| `radio` | 無線電 `{public, team}` |
| `checklist` | 檢查清單 `[{group, items: ["項目", ...]}]` |
| `log` | 每日搜救紀錄 `[{date, personnel, names: [...], entries: [...], meeting}]`（`names` 協勤人員名單，一行一個名字，協勤紀錄最後列出） |
| `found` | 發現失聯者 `{time, lat, lng, distanceFromIpp, condition, narrative, by}`；未尋獲填 `null` |
| `debrief` | 行後檢討 `{cause, lessons: [...], source, url, news}`：`cause` 原因、`lessons` 經驗與建議（字串陣列）、`source` 資料來源、`url` 連結、`news` 新聞；沒有填 `null`。舊資料可以是一段純文字，App 照樣顯示與匯出，在編輯頁打開並儲存後會轉成物件（文字放進 `lessons`） |
| `_backup` | 只有 App 匯出的備份檔才有：匯出時間、帳號、版本（`exportedAt` `exportedBy` `appVersion`），`contents` 記每種附帶資料的狀態與筆數，另有 `tracks` 航跡、`handshakes` 握手範圍（`mask` 為 base64）、`photos` 照片（`image` `thumb` 為 base64 的 JPEG）。匯入時會還原到雲端；自己手寫案件檔不用填 |

座標一律用 WGS84 十進位（緯度, 經度）。手上只有 TWD97 時，可在 App「定位」頁的座標換算輸入 `X Y` 取得經緯度。
