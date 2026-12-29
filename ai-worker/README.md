# LINE 整理的 AI 轉接程式

App 把自動遮蔽後的對話分段送到這裡，這裡查過登入和權限，再請模型整理成案件欄位（JSON）。金鑰只放在這裡，不進 App。對話和結果都不保存、不寫進記錄。

- **GPT-OSS 120B**：用 Cloudflare Workers AI，不需要金鑰，每天有免費額度。
- **Gemini Flash-Lite**：真實案件要用 Google 的付費方案。免費版會拿內容去訓練，也可能有人看，只開給測試站，而且只能放虛構對話。

## 第一次設定

需要 Cloudflare 帳號和 Node.js。指令都在 `ai-worker` 資料夾裡執行。

1. 登入，會打開瀏覽器請你同意：

   ```bash
   npx wrangler login
   ```

2. 部署。最後會印出網址，像 `https://rescue-line-ai.你的帳號.workers.dev`：

   ```bash
   npx wrangler deploy
   ```

3. 把網址填進 `js/config.js` 的 `lineAi`（結尾不要有 `/`）。先填測試站的專案，試過再填正式的。接著照一般流程更新 App。

做到這裡，App 就能用 GPT-OSS。

## 在測試站試免費版

`wrangler.jsonc` 的 `GEMINI_PAID` 是 `"test"` 時，只有測試站能用 Gemini，正式站看不到也送不出去。在 AI Studio 建一個沒有設定付款的專案，產生金鑰後用下面第 5 步的指令放入就會開放，不用重新部署。

## 正式開放 Gemini

需要年滿 18 歲的 Google 帳號和信用卡。Google 目前是預付，第一次通常最少 5 美元，買了不能退，12 個月後過期。下面的按鈕名稱以 [Google 的說明](https://ai.google.dev/gemini-api/docs/billing) 為準。

1. 到 [Google AI Studio](https://aistudio.google.com/projects) 建一個**只給這個用途**的新專案，不要用 App 的 Firebase 專案。
2. 在 Projects 頁找到這個專案，按「Set up billing」，選或新增付款帳戶並完成第一次儲值。確認這個專案不再顯示「Free tier」。
3. 在 Spend 頁的「Monthly spend cap」按「Edit spend cap」，設每月上限。不要開自動儲值（auto-reload），用完就會停。
4. 到 [API Keys](https://aistudio.google.com/apikey) 按「Create API key」，選這個專案。
5. 放入金鑰。指令會請你貼上，畫面不會顯示。**不要把金鑰寫進檔案或貼到對話裡**：

   ```bash
   npx wrangler secret put GEMINI_KEY
   ```

6. 把 `wrangler.jsonc` 的 `GEMINI_PAID` 改成 `"yes"`，再部署一次。App 不用更新，重新打開「LINE 整理」就會出現「用哪個 AI」。

同一個付款帳戶的額度用完時，這個帳戶底下所有專案的 Gemini 金鑰都會停。App 會請使用者換另一個 AI。

## 停用

- 只停 Gemini：把 `GEMINI_PAID` 改回 `"no"` 再部署。
- 全部停用：在 Cloudflare 後台刪掉 `rescue-line-ai`，或執行 `npx wrangler delete`。App 會顯示連不上，其他功能不受影響。

## 誰能用

和 App 的「LINE 整理」相同：管理員、幹部；案件切換成只有參與的人看得到之後，還沒結案的案件的帶隊官也可以。只接受正式站和測試站的網頁，一次最多 30,000 字，每人每分鐘大約 12 次。

模型清單在 `js/lib/lineAi.js`，給 AI 的說明和欄位在 `js/lib/lineCase.js`（Gemini 和 GPT-OSS 的說明不同，改了要兩種都用虛構對話比較），權限判斷用 `js/lib/caseAccess.js`。改了這三個檔案要重新部署，而且要比 App 先部署。測試在 `tests/lineAi.test.mjs`、`tests/lineCase.test.mjs`。
