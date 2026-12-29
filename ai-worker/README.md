# LINE 整理的 AI 轉接程式

App 把自動遮蔽後的對話分段送到這裡，這裡查過登入和權限，再請模型整理成案件欄位（JSON）。金鑰只放在這裡，不進 App。對話和結果都不保存、不寫進記錄。

- **GPT-OSS 120B**：用 Cloudflare Workers AI，不需要金鑰，每天有免費額度。
- **Gemini Flash-Lite**：要 Google 的付費方案。免費版會拿內容去訓練，也可能有人看，不能用在真實案件。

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

## 開放 Gemini

1. 到 Google AI Studio 的 API Keys，把專案改成付費，確認不再顯示「Free tier」，並在 Google Cloud 設定預算提醒。
2. 放入金鑰。指令會請你貼上，畫面不會顯示。**不要把金鑰寫進檔案或貼到對話裡**：

   ```bash
   npx wrangler secret put GEMINI_KEY
   ```

3. 把 `wrangler.jsonc` 的 `GEMINI_PAID` 改成 `"yes"`，再部署一次。App 不用更新，重新打開頁面就能選。

## 停用

- 只停 Gemini：把 `GEMINI_PAID` 改回 `"no"` 再部署。
- 全部停用：在 Cloudflare 後台刪掉 `rescue-line-ai`，或執行 `npx wrangler delete`。App 會顯示連不上，其他功能不受影響。

## 誰能用

和 App 的「LINE 整理」相同：管理員、幹部；案件切換成只有參與的人看得到之後，還沒結案的案件的帶隊官也可以。只接受正式站和測試站的網頁，一次最多 30,000 字，每人每分鐘大約 6 次。

模型清單在 `js/lib/lineAi.js`，給 AI 的說明和欄位在 `js/lib/lineCase.js`，權限判斷用 `js/lib/caseAccess.js`。改了這三個檔案要重新部署，而且要比 App 先部署。測試在 `tests/lineAi.test.mjs`、`tests/lineCase.test.mjs`。
