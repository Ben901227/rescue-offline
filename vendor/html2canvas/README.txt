html2canvas 1.4.1（https://github.com/niklasvh/html2canvas，MIT）。用來在 iPhone 主畫面 App（不能列印）把匯出頁畫成圖片，再組成 PDF。
來源：npm html2canvas@1.4.1 的 dist/html2canvas.esm.js，原檔直接複製（沒有相依），只拿掉最後一行 sourceMappingURL：
  npm i -D -E html2canvas@1.4.1 && grep -v '^//# sourceMappingURL' node_modules/html2canvas/dist/html2canvas.esm.js > vendor/html2canvas/html2canvas.esm.js
只在 iPhone 主畫面 App 按「產生 PDF」時以 import() 載入，平常不影響 App 啟動。
