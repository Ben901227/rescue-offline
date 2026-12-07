# 案件匯出（存檔版）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 管理員可以把案件匯出成存檔版 Word（.docx）或 PDF（瀏覽器列印），內容完整。

**Architecture:** `js/lib/report.js` 是純函式，把案件和照片轉成與格式無關的內容模型。`js/views/report.js` 負責兩件事：把模型排成可列印頁面（`#/report?id=…`），以及用 vendored `docx` 把同一個模型轉成 .docx。案件目錄的「⋯」選單只對管理員顯示入口。

**Tech Stack:** 原生 ES modules、無打包工具、`node --test`、`docx`（npm，vendored ESM build）。

**Spec:** `docs/superpowers/specs/2026-12-07-case-export-design.md`

## Global Constraints

- 只有 `isAdmin()` 為真時顯示匯出入口；Firestore 規則不改。
- 不內嵌字型；`docx` 只在按下「下載 Word」時以動態 `import()` 載入，並加入 `sw.js` 的 SHELL 供離線使用。
- 檔名：`{案件短名}_存檔_{YYYYMMDD}.docx`；列印時 `document.title` 設為 `{案件短名}_存檔_{YYYYMMDD}`。
- 封面要有「含個資，僅限隊內存檔」。
- 敏感照片照樣收錄，旁邊標「敏感」。
- 不含本機資料（航跡、打點、勾選狀態）。
- 版本 `v0.0.27` → `v0.0.28`（`js/version.js`、`sw.js` 一起改），`guide.html` 同步更新。
- 依使用者規則：**不 commit**，在 localhost 驗證完成、使用者同意後才 commit。

## Review Focus

1. 幾乎空白的案件（只有 id 和名稱）：不能當掉，也不能出現空章節。→ Task 1 `empty case` 測試。
2. 照片讀不到（未登入、離線、只在本機的案件）：照片章節要寫「照片未讀取（未登入、離線，或案件只在這支手機）」，不能直接省略。→ Task 1 `photos unavailable` 測試。
3. 多行文字（通報事由、經過）：換行在 PDF 和 Word 都要保留。→ Task 1 斷言 `text` 區塊保留 `\n`；Task 2 斷言 docx 段落拆行。
4. 案件名稱含 `/ \ : * ? " < > |` 或空白：檔名必須清理乾淨。→ Task 1 `fileBase sanitizes` 測試。
5. 地圖標記座標為 null（待補）：表格顯示「待補」，不能顯示 `null, null` 或在算 TWD97 時當掉。→ Task 1 `marker without coords` 測試。

---

### Task 1: 內容模型 `buildArchive`

**Files:**
- Create: `js/lib/report.js`
- Test: `tests/report.test.mjs`

**Interfaces:**
- Consumes: `normalizeCase`、`caseStatus`（`js/lib/caseSchema.js`）；`wgs84ToTwd97`（`js/lib/twd97.js`）；`routeLength`（`js/lib/route.js`）。
- Produces:
  - `buildArchive(c, photos, { exportedAt: Date, exportedBy: string, version: string }) → Model`
    - `c`：normalizeCase 過的案件。
    - `photos`：`listPhotos` 的結果陣列；照片讀不到時傳 `null`。
  - `Model = { title: string, fileBase: string, cover: [label, value][], notice: string, sections: Section[] }`
  - `Section = { title: string, blocks: Block[] }`；沒有任何 block 的章節不輸出。
  - `Block`，以下其中一種：
    - `{ type:'fields', rows:[label, value][] }`：空值的列要去掉。
    - `{ type:'text', text }`：保留原本的換行。
    - `{ type:'heading', text }`
    - `{ type:'list', items:string[] }`
    - `{ type:'table', head:string[], rows:string[][] }`
    - `{ type:'photos', groups:[{ label, items:[{ photo, caption, info, sensitive }] }] }`：`info` 是「拍攝時間・座標」字串，`photo` 是原始照片物件，讓 renderer 讀 bytes。
    - `{ type:'note', text }`
  - `fileBase(name, date: Date) → string`：先把 `/\:*?"<>|` 和空白換成 `_`，再接 `_存檔_YYYYMMDD`。

章節順序和內容照 spec 第 1–14 項：

- 座標：格式為 `lat, lng（TWD97 x, y）`；沒有座標時顯示「待補」。
- 路線長度：`routeLength` 算出公尺數，換成公里、取一位小數，例如 `2.3 km`。
- 照片：分組順序與 `KIND_LABEL` 一致，依序為失聯者、現場、路線圖。
- 附錄（第 14 項）：
  - 已知的頂層 key 有：`id`、`schemaVersion`、`_sync`、`meta`、`report`、`subject`、`reporter`、`clothing`、`gear`、`ipp`、`itinerary`、`retreatPlan`、`area`、`teams`、`routes`、`radio`、`checklist`、`log`、`found`、`debrief`。
  - 不在清單裡的頂層 key，以及 `meta`、`subject`、`ipp`、`area`、`found`、`reporter`、`radio` 裡模型沒用到的子欄位，以 `fields` 列出：label 為 `路徑`，value 為 `JSON.stringify`。
  - `debrief` 不是 null 時也放進附錄。
  - `_sync` 和 `schemaVersion` 一律略過。

- [ ] **Step 1: 寫會失敗的測試** `tests/report.test.mjs`，fixture 讀 `cases/template.json` 後經過 `normalizeCase`：
  - `full case covers every field`：用 template 加上 `found`、2 條路線、1 個無座標標記。斷言：
    - 章節標題依序包含 `案件基本資料`、`通報事由`、`失聯者`、`最後已知點（IPP）`、`原定行程`、`案件所在地`、`每日搜救紀錄`、`任務分組`、`無線電與搜救路線`、`檢查清單`、`發現失聯者`、`照片`。
    - 把整個 model 序列化成字串後，包含 `subject.phone`、`reporter.phone`、`subject.medical` 的值。
  - `empty case`：`normalizeCase({id:'x', meta:{name:'空'}})`，加上 `photos=[]`。斷言：
    - 不會丟例外。
    - 每個 section 的 `blocks.length > 0`。
    - 照片章節是 `note`，文字為「沒有照片」。
  - `photos unavailable`：`photos=null`。斷言照片章節的 note 是「照片未讀取（未登入、離線，或案件只在這支手機）」。
  - `sensitive photo marked`：傳入一張 `{id:'p1', kind:'scene', sensitive:true, caption:'遺留物', created:'2026-10-01T08:00:00Z'}`。斷言照片 item 的 `sensitive === true`，而且 `caption === '遺留物'`。
  - `multiline text kept`：`report='第一行\n第二行'`。斷言通報事由的 text block 是 `'第一行\n第二行'`。
  - `marker without coords`：markers 裡有 `{name:'水源', type:'poi', lat:null, lng:null}`。斷言標記表格中這一列的座標欄是 `'待補'`。
  - `unknown fields go to appendix`：case 加上 `extra:{a:1}` 和 `subject.blood='O'`。斷言最後一章是 `附錄`，fields 裡有 `['extra', '{"a":1}']` 和 `['subject.blood', '"O"']`。
  - `fileBase sanitizes`：斷言 `fileBase('牡丹岩 a/b:c', new Date('2026-12-07T10:00:00+08:00')) === '牡丹岩_a_b_c_存檔_20261207'`。
  - `cover has notice`：斷言 `model.notice === '含個資，僅限隊內存檔'`，而且 `cover` 包含 `['匯出人', exportedBy]` 和 `['App 版本', version]`。
- [ ] **Step 2:** 執行 `node --test tests/report.test.mjs`。預期 FAIL，因為找不到模組。
- [ ] **Step 3:** 在 `js/lib/report.js` 實作 `buildArchive` 和 `fileBase`。這個檔案不 import DOM、Firebase 或 `photos.js`；`KIND_LABEL` 的順序直接寫死成 `['subject','失聯者'],['scene','現場'],['route','路線圖']`。
- [ ] **Step 4:** 執行 `node --test tests/report.test.mjs`。預期 PASS。再執行 `npm test`，預期全部 PASS。

### Task 2: Word 輸出

**Files:**
- Create: `vendor/docx/docx.mjs`、`vendor/docx/README.txt`（寫明版本與來源）
- Create: `js/export/docx.js`
- Test: `tests/docxExport.test.mjs`
- Modify: `package.json`（devDependencies 加 `docx`，只用來取得 vendored 檔案和跑測試）

**Interfaces:**
- Consumes: Task 1 的 `Model`。
- Produces: `toDocx(model, lib, readImage) → Promise<Blob>`
  - `lib`：`docx` 模組。
  - `readImage(photo) → Uint8Array | null`：讓 renderer 不依賴 Firestore 的 `Bytes`。
  - 瀏覽器端用 `await import('../../vendor/docx/docx.mjs')` 取得 `lib`。

- [ ] **Step 1:** 執行 `npm i -D docx@9`，確認 `node_modules/docx/dist/index.mjs` 是否自帶所有相依（`grep -c "^import" ` 應為 0）。若是，複製成 `vendor/docx/docx.mjs`；若否，用 `npx esbuild node_modules/docx/dist/index.mjs --bundle --format=esm --minify --outfile=vendor/docx/docx.mjs` 產生（esbuild 只用一次，不留在 devDependencies）。README 記錄版本號和指令。
- [ ] **Step 2: 寫會失敗的測試** `tests/docxExport.test.mjs`：用 Task 1 的 full fixture 建 model，`readImage` 回傳一張 1×1 JPEG 的 bytes，`lib` 用 `import('../vendor/docx/docx.mjs')`。斷言：
  - 回傳 Blob 的前兩個 byte 是 `PK`。
  - 用 `lib` 內附的 JSZip（若沒有內附，改用 `node:zlib` 搭配手動解析不划算，此時就只斷言 `word/document.xml` 字串出現在解壓前的 central directory）讀出 `word/document.xml`，裡面包含 `含個資，僅限隊內存檔`、`subject.phone` 的值、`第二行`（多行文字拆成不同的 `<w:t>`），以及 `word/media/` 至少一個檔案。
- [ ] **Step 3:** 執行 `node --test tests/docxExport.test.mjs`，預期 FAIL。
- [ ] **Step 4:** 在 `js/export/docx.js` 實作 `toDocx`，各 block 的對應如下：
  - 封面：標題用 `HeadingLevel.TITLE`，`notice` 用紅色粗體段落，`cover` 用兩欄表格。
  - section：標題用 `HEADING_1`。
  - `fields`：兩欄表格，label 欄寬 25%。
  - `text`：依 `\n` 拆成多個 `TextRun`，第二個之後加 `break: 1`。
  - `heading`：`HEADING_2`。
  - `list`：bullet。
  - `table`：第一列是表頭並設為粗體。
  - `photos`：每組先放 `HEADING_2`；每張照片一個 `ImageRun`，寬度 450px、依比例縮放，比例從 JPEG SOF 讀；讀不到就用 4:3。下一段放 caption 和 info；`sensitive` 時在 caption 前加 `【敏感】`。`readImage` 回傳 null 時，改寫一行「（照片讀取失敗）」。
  - 頁尾：`含個資，僅限隊內存檔・第 N 頁`。
  - 最後用 `Packer.toBlob` 輸出。
- [ ] **Step 5:** 執行 `node --test tests/docxExport.test.mjs`，然後執行 `npm test`。預期全部 PASS。

### Task 3: 列印頁、入口、PDF

**Files:**
- Create: `js/views/report.js`
- Modify: `js/app.js:18`（`views` 加 `report`）、`js/app.js:67`（白名單加 `'report'`，讓沒有選目前案件時也能開）
- Modify: `js/views/directory.js`（「⋯」選單）
- Modify: `css/app.css`（`.report` 樣式和 `@media print`）

**Interfaces:**
- Consumes: `buildArchive`、`fileBase`（Task 1）；`toDocx`（Task 2）；`listPhotos`、`photoUrl`（`js/photos.js`）；`isAdmin`、`state`（`js/cloud.js`）；`db.get('cases', id)`、`normalizeCase`；`downloadFile`、`toast`（`js/ui.js`）；`APP_VERSION`。
- Produces: 路由 `#/report?id=<caseId>`。

- [ ] **Step 1:** 在 `directory.js` 的 sheet 中，`isAdmin()` 為真時加入以下兩項（放在刪除按鈕之前）：
  - `<a class="btn" href="#/report?id=…">匯出存檔（PDF）</a>`
  - `<a class="btn" href="#/report?id=…&format=docx">匯出存檔（Word）</a>`
- [ ] **Step 2:** `js/views/report.js` 的 `render(el, app)`：
  - 如果不是 `isAdmin()`，顯示「只有管理員可以匯出」並結束。
  - 讀案件：`normalizeCase(await db.get('cases', id))`。
  - 讀照片：`cloud.user && c._sync?.source === 'cloud' ? await listPhotos(id) : null`。
  - 用 `buildArchive` 建 model。
  - 畫面頂部放 `.report-tools`：「列印／儲存為 PDF」按鈕、「下載 Word」按鈕、提示文字「在列印畫面選『儲存為 PDF』」。
  - 下方是 `<article class="report">`，依 block 輸出 HTML：
    - 一律 `esc`。
    - `text` 用 `nl2br`。
    - 照片用 `<img src="${photoUrl(p,'image')}">`，**敏感照片也直接顯示**，並在 figcaption 前加 `<span class="chip warn">敏感</span>`。
  - 列印按鈕：設 `document.title = model.fileBase`，呼叫 `window.print()`，`afterprint` 時還原標題。
  - Word 按鈕：先 `toast('產生中…')`，載入 `lib`，執行 `toDocx(model, lib, (p) => p.image?.toUint8Array?.() ?? null)`，再 `downloadFile(model.fileBase + '.docx', blob, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')`。失敗時 `toast('Word 產生失敗：' + e.message, 5000)` 並 `log.warn('匯出', …)`。
  - `format=docx` 時，render 完自動觸發 Word 按鈕。
  - 成功時記 `log.info('匯出', '存檔 PDF/Word', 案件名)`。
  - `destroy()` 時呼叫 `releaseUrls()`。
- [ ] **Step 3:** CSS：
  - `.report` 的版面：A4 寬度上限、標題層級、`table` 加框線，`figure` 設 `break-inside: avoid`，`img` 設 `max-width:100%; max-height:120mm`。
  - `@media print`：隱藏 header、tabbar、`.report-tools`、`#updateBar`；背景改白、字改黑；`@page { size: A4; margin: 15mm }`；`h2 { break-after: avoid }`。
- [ ] **Step 4: 在 localhost 驗證**（用 preview 工具，參見 Task 4 Step 4）：
  - 用管理員帳號，從「⋯」選單進入匯出頁。
  - 頁面內容完整，console 沒有錯誤。
  - 下載的 .docx 大於 0 bytes。
  - 用 `resize_window` 搭配 print emulation 截圖，確認列印版型。
  - 切成非管理員時，選單裡沒有匯出入口。

### Task 4: 離線快取、版本、教學

**Files:**
- Modify: `sw.js`（`VERSION` 改成 `v0.0.28`；SHELL 加入 `js/lib/report.js`、`js/export/docx.js`、`js/views/report.js`、`vendor/docx/docx.mjs`）
- Modify: `js/version.js`（`APP_VERSION` 改成 `v0.0.28`，`APP_DATE` 改成 `2026-12-07`）
- Modify: `tests/version.test.mjs`（必含清單加入上述 4 個檔案）
- Modify: `guide.html`（在「資料組使用」部分新增一個 step：管理員匯出存檔，寫明 PDF 和 Word 的操作步驟、iPhone 從分享選單存 PDF、檔案含個資）
- Modify: `README.md`（「設定頁」或新的「匯出」小節，用一段話說明）

- [ ] **Step 1:** 修改 `tests/version.test.mjs`，然後執行 `node --test tests/version.test.mjs`。預期 FAIL，因為 SHELL 還沒有新檔案。
- [ ] **Step 2:** 修改 `sw.js` 和 `js/version.js`，然後執行 `npm test`。預期全部 PASS。
- [ ] **Step 3:** 更新 `guide.html` 和 `README.md`，風格比照現有的 step：大字、短句。
- [ ] **Step 4:** 用 `preview_start` 開 localhost，完整跑一次 Task 3 Step 4 的流程，並確認 `guide.html` 裡新的段落和目錄連結正確。
- [ ] **Step 5:** 回報給使用者，附上截圖和下載的 .docx 路徑。**等使用者同意才 commit。**

---

# Part 2：協勤紀錄草稿

**Goal:** 匯出頁可切換成「協勤紀錄」。它和存檔版用同一套 renderer，產生不含個資、以圖片和敘述為主的 Word 與 PDF 草稿。
**Spec:** 同一份 spec 的「第二部分」。

## Global Constraints（Part 2）

- 共用 `Model`，新增以下欄位：
  - `kind`：`'archive'` 或 `'assist'`
  - `header`、`footer`、`subtitle`
  - 新的 block：`{ type:'figures', items:[{ photo, label, caption }] }`
- 排除 `kind==='subject'` 與 `sensitive===true` 的照片。
- 版本維持 v0.0.33。

## Review Focus（Part 2）

1. 只有失聯者照片：不能出現空的「圖片」章節，也不能出現 0 張的 figures。
2. 照片沒有說明：圖說只顯示 `圖 n`，不能出現 `undefined`。
3. 搜救紀錄是空的、只有 found：任務經過只放尋獲那一段。
4. Word 圖片是奇數張：最後一列只有一格，程式不能當掉。
5. 失聯者姓名出現在經過或圖說：這是預期行為，原文照帶；匯出頁要顯示提醒。

### Task 5：`buildAssistReport`

**Files:** `js/lib/report.js`；測試寫在 `tests/report.test.mjs`。

**Produces:**
- `buildAssistReport(c, photos, { exportedAt, exportedBy, version }) → Model`，其中：
  - `kind:'assist'`
  - `header:'{team}　{name}'`
  - `footer:'協勤紀錄'`
  - `title:'{name}協勤紀錄'`
  - `subtitle`
  - `cover:[]`、`notice:''`
  - `fileBase:'{name}_協勤紀錄_YYYYMMDD'`
- `splitEntry(text) → { head, body }`
- `fileBase(name, date, label = '存檔')`
- `buildArchive` 補上 `kind:'archive'`、`header:''`、`footer:NOTICE`、`subtitle:''`

- [ ] 測試：
  - `assist no personal data`：結果不含電話、病史、通報人姓名；章節依序為 `['任務經過', '圖片', '協勤分工']`。
  - `assist header and subtitle`
  - `assist splitEntry`
  - `assist entries become head/text`
  - `assist figures exclude subject and sensitive`
  - `assist no figures section when only subject photos`
  - `assist photos unavailable`
  - `assist only found`
  - `assist teams`
  - `fileBase label`
- [ ] 先執行，確認失敗；實作後執行 `npm test`，確認通過。

### Task 6：renderer、匯出頁、入口、教學

- [ ] docx 測試：
  - `assist docx`：3 張照片（奇數張）。`document.xml` 要有 `圖 1` 和 `圖 3`，media 有 3 個檔案，header 有單位名稱，footer 有 `協勤紀錄`。
  - `archive docx footer unchanged`：存檔版的 footer 不受影響。
- [ ] docx renderer：
  - 有 `model.header` 時加上 Header。
  - Footer 改用 `model.footer`。
  - assist 版的封面是「單位 → 標題 → 副標」。
  - figures 用兩欄、無框線的表格排列；奇數張時，最後一格補空段落。
- [ ] 匯出頁：
  - 加上 `?type=assist|archive` 切換，預設 `assist`，切換時用 `history.replaceState`。
  - assist 版顯示草稿提醒。
  - 列印頁加 `.report-header`（只在列印時顯示），以及兩欄的 `.report-figs`。
  - Ruling：列印頁不做頁尾頁碼，Word 版才有。
- [ ] 「⋯」選單改成單一「匯出（協勤紀錄／存檔）」，拿掉 `format=docx` 自動下載。
- [ ] 改寫 guide s13、toc 和 README。
- [ ] 執行 `npm test`，再到 localhost 用 1108 滴水山案件實際操作確認。
