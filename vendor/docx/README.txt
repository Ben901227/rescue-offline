docx 9.16.0（https://github.com/dolanmiu/docx，MIT）。用來在瀏覽器產生 Word（.docx）存檔。
來源：npm docx@9.16.0 的 dist/index.mjs，原檔直接複製（已自帶所有相依，不需打包）：
  npm i -D -E docx@9.16.0 && cp node_modules/docx/dist/index.mjs vendor/docx/docx.mjs
只在按下「下載 Word」時以 import() 載入，平常不影響 App 啟動。
