// App 內導覽的內容（純資料，不碰畫面，方便測試）。
// 每段導覽對應 guide.html 目錄的一節（guide），由 js/tour.js 用 driver.js 顯示。
// 選單照 guide.html 目錄的分組與順序列出，只列目前權限可以用的。
// 步驟欄位：
//   page  先切到這一頁（map、cases、admin…；{case} 會換成目前案件的代號，{callout} 是案件目錄上第一則召集），沒寫就沿用前一步
//   open  顯示這一步之前，導覽先幫忙打開的東西：layers（圖層清單）、route（畫路線工具列）、batch（批次加入）、closeSheet
//   el    要框住的元素（CSS 選擇器）；沒寫就是畫面中間的說明卡
//   keep  找不到元素時不跳過，改成畫面中間的說明卡（例如現在沒有召集）
//   title / text  說明（白話）；side 說明卡放在元素的哪一邊（可不寫）
// 導覽只會「打開」東西給你看，不會按任何會改資料的按鈕。
// 範例一律用虛構的，不可用真實案件。

export const GROUPS = ['第一次使用', '上山後常用', '其他'];

export const TOURS = [
  // ---- 第一次使用 ----
  {
    id: 'login',
    group: '第一次使用',
    title: '用 Google 帳號取得案件',
    desc: '登入後才拿得到全隊的案件',
    page: 'cases',
    guide: 's3',
    needs: [],
    steps: [
      { page: 'cases', el: '#syncCard', title: '同步與登入', text: '案件放在搜救隊的雲端，只有管理員加入名單的隊員看得到。登入和同步都在這一區。', side: 'bottom' },
      { el: '#cloudLogin', title: '按「以 Google 登入」', text: '選你的 Gmail 帳號，按「繼續」。畫面會換成 Google 登入頁，選好帳號後會自動回到 App。<b>只會分享你的 email，不會碰你的雲端硬碟。</b>', side: 'bottom' },
      { el: '#cloudSync', title: '已經登入了', text: '登入後這裡會顯示你的帳號和同步狀態。有網路時別人更新的資料會自動出現，也可以按「同步最新資料」。', side: 'bottom' },
      { title: '出現「不在成員名單內」？', text: '表示你的帳號還沒被加入。請把你的 Gmail 告訴管理員，加好之後再登入一次。' },
    ],
  },
  {
    id: 'offline',
    group: '第一次使用',
    title: '下載離線地圖',
    desc: '上山前先把地圖存在手機裡',
    page: 'map',
    guide: 's4',
    needs: ['case'],
    steps: [
      { page: 'map', title: '先在有網路的地方做', text: '地圖要先下載到手機，上山沒訊號時才看得到。地圖檔比較大，請連 Wi-Fi。' },
      { el: '#dlBtn', title: '按向下箭頭', text: '按右下角這顆向下箭頭的圓形按鈕，會跳出「離線地圖」。', side: 'left' },
      { title: '選「下載案件搜索範圍」', text: '按 <b>下載案件搜索範圍</b>，等進度條跑完。下載時不要關掉 App。' },
    ],
  },
  {
    id: 'locate',
    group: '第一次使用',
    title: '允許定位',
    desc: '讓 App 知道你在哪裡',
    page: 'gps',
    guide: 's5',
    needs: [],
    steps: [
      { page: 'gps', title: '定位頁', text: '第一次打開「定位」頁時，手機會問「是否允許使用你的位置」。' },
      { el: '#posCard', title: '按「允許」', text: '請按<b>允許</b>（iPhone 選「使用 App 期間」）。允許之後，這裡就會出現你的座標。', side: 'bottom' },
      { title: '檢查準備好了沒', text: '到「案件」→「同步與登入」看「離線準備」清單，每一項前面都是綠色打勾就可以上山了。' },
    ],
  },
  // ---- 上山後常用 ----
  {
    id: 'summary',
    group: '上山後常用',
    title: '看案件資料',
    desc: '失蹤者特徵、重要地點、聯絡窗口',
    page: 'summary',
    guide: 's6',
    needs: ['case'],
    steps: [
      { page: 'summary', el: '[data-fold="status"]', title: '目前狀態', text: '最上面是案件狀態：搜索中、已尋獲、暫停或結案。', side: 'bottom' },
      { el: '.fold-tools', title: '收起來或打開', text: '每一區點標題就可以收起來或打開；這兩顆可以一次全部展開或收合。', side: 'bottom' },
      { el: '.task-summary', title: '當前任務', text: '最新一天的分組（組名、頻道、成員、負責區域）。點一下會跳到「任務」頁。', side: 'bottom' },
      { el: '[data-fold="subject"]', title: '失蹤者', text: '姓名、年齡、穿著顏色、背包等特徵，找人時最常看這裡。', side: 'top' },
      { el: '[data-fold="ipp"]', title: 'IPP、PLS、LKP', text: '最後目擊的時間地點和三個重要點。有座標時按「在地圖上看」會直接跳到那個點。', side: 'top' },
      { el: '[data-fold="contacts"]', title: '聯絡窗口', text: '旁邊有「撥打」，按下去就能直接打電話。', side: 'top' },
      { title: '往下滑還有更多', text: '下面還有失蹤者行程、搜救紀錄、時間軸、案件所在地（訊號、天氣、可通訊點）。沒填資料的區塊不會出現。' },
    ],
  },
  {
    id: 'report-pos',
    group: '上山後常用',
    title: '回報自己的位置',
    desc: '一鍵複製座標貼到 LINE 群組',
    page: 'gps',
    guide: 's7',
    needs: [],
    steps: [
      { page: 'gps', el: '#posCard', title: '你的座標', text: '等座標出現（在空曠的地方比較快）。用無線電回報時，唸大大的那組 <b>TWD97 座標</b>數字就可以。', side: 'bottom' },
      { el: '#copyBtn', title: '按「複製回報」', text: '按下去會把座標複製起來，打開 LINE 群組，在輸入框長按 → 貼上，送出。', side: 'top' },
      { el: '#markBtn', title: '打點', text: '想記住某個地方（例如發現腳印），按這顆、取個名字就會存起來。', side: 'top' },
    ],
  },
  {
    id: 'map',
    group: '上山後常用',
    title: '看地圖、做記號',
    desc: '找自己的位置、加標記',
    page: 'map',
    guide: 's8',
    needs: ['case'],
    steps: [
      { page: 'map', title: '這是地圖頁', text: '兩根手指張開或捏合可以放大縮小，單指拖動可以移動地圖。接下來帶你看右下角這幾顆按鈕。' },
      { el: '#locBtn', title: '找自己在哪裡', text: '按這顆，藍色圓點就是你。按一次後地圖會跟著你移動，再按一次就停止跟隨。', side: 'left' },
      { title: '做記號、查座標', text: '在地圖上用手指<b>按住不放約 1 秒</b>，就會跳出選單：可以<b>加標記</b>、<b>複製座標</b>，或<b>拍照</b>標在那個位置。' },
      { el: '#dlBtn', title: '下載離線地圖', text: '上山前在有網路的地方按這顆，把這一帶的地圖存在手機裡。沒有訊號時也看得到地圖。', side: 'left' },
      { el: '#layersBtn', title: '圖層與航跡', text: '按這顆可以匯入 GPS 航跡、開關 IPP 距離圈等標示，下面還有<b>圖例</b>說明每種點的意思。', side: 'left' },
    ],
  },
  {
    id: 'route',
    group: '上山後常用',
    title: '畫搜救路線',
    desc: '在地圖上畫出每一隊要走的路線',
    page: 'map',
    guide: 's9',
    needs: ['case'],
    cleanup: ['cancelRoute'],
    steps: [
      { page: 'map', el: '#routeBtn', title: '開始畫路線', text: '按右邊<b>最上面</b>這顆（像一條彎曲的線），就可以開始畫。<b>沒有訊號也可以畫。</b>', side: 'left' },
      { open: 'route', el: '#routeBar', title: '一點一點按地圖', text: '沿著要走的路，在地圖上<b>一點一點按</b>。這裡會顯示路線的總長度。', side: 'bottom' },
      { el: '#routeUndo', title: '按錯了？', text: '按這顆可以收回上一個點。', side: 'bottom' },
      { el: '#routeDone', title: '畫好按「完成」', text: '按「完成」後填路線名稱、選負責的隊伍和顏色，再按<b>儲存並上傳</b>，全隊就會收到。沒訊號時會先存在手機，有網路再自動傳出去。', side: 'bottom' },
      { el: '#routeCancel', title: '不畫了', text: '按「取消」就會離開畫路線。導覽結束時也會自動幫你取消，不會留下畫到一半的路線。', side: 'bottom' },
    ],
  },
  {
    id: 'checklist',
    group: '上山後常用',
    title: '勾選裝備清單',
    desc: '帶了的東西打勾，也看無線電頻道和分組',
    page: 'tasks',
    guide: 's10',
    needs: ['case'],
    steps: [
      { page: 'tasks', el: '[data-tour="radio"]', title: '無線電頻道', text: '最上面是這次用的公頻和小隊頻。', side: 'bottom' },
      { el: '[data-tour="teams"]', title: '任務分組', text: '每一組的成員和負責區域。每一組下面也會列出這一組的航跡，點一下就到地圖看。', side: 'bottom' },
      { el: '#checklists', title: '裝備清單', text: '帶了的東西就按一下打勾。<b>打勾只存在你自己的手機</b>，不會影響別人。', side: 'top' },
      { el: '#resetBtn', title: '重新開始', text: '要重新勾，按「重置所有勾選」。要修改清單內容，到摘要頁最下面按「案件設定」。', side: 'top' },
    ],
  },
  // ---- 其他 ----
  {
    id: 'editcase',
    group: '其他',
    title: '新增或修改案件',
    desc: '資料組填寫、更新案件資料',
    page: 'list',
    guide: 's11',
    needs: [],
    steps: [
      { page: 'list', el: '#dirSearch', title: '案件目錄', text: '所有案件都在這裡，可以搜尋、篩選。點一下就切換到那個案件。', side: 'bottom' },
      { el: '.dir-more', title: '修改案件', text: '按案件右邊的 <b>⋯</b>，選「編輯案件資料」就能修改。也可以在「摘要」頁最下面按「編輯案件資料」。', side: 'left' },
      { el: 'a[href="#/edit"]', title: '新增案件', text: '按這裡新增案件（改成只有參與的人看得到之後，只有幹部能新增）。<b>只有「案件短名」一定要填</b>，其他知道多少填多少；每一區點標題可以打開或收起來。', side: 'top' },
      { title: '填好按「儲存並上傳」', text: '編輯頁最下面按<b>儲存並上傳</b>，全隊會自動收到。填到一半離開也沒關係，App 會自動保存草稿。' },
    ],
  },
  {
    id: 'handshake',
    group: '其他',
    title: '握手範圍',
    desc: '看失聯者手機連過的基地台涵蓋哪裡',
    page: 'map',
    guide: 's12',
    needs: ['case'],
    cleanup: ['closeSheet'],
    steps: [
      { page: 'map', el: '#layersBtn', title: '先打開圖層', text: '握手範圍放在「航跡與標記」裡。按這顆就會打開。', side: 'left' },
      { open: 'layers', el: '#hsBox', title: '握手範圍在這裡', text: '每一筆握手依連線時間由早到晚編號（1、2、3…），照編號看可以推測失聯者往哪裡移動。只有上傳到雲端的案件才有握手範圍。' },
      { el: '#hsShow', title: '顯示或隱藏', text: '勾選就會在地圖上畫出範圍。下面每一筆也可以各自勾選，例如只留第 1、2 筆來比較。' },
      { el: '#hsUnion', title: '合在一起看', text: '勾選「全部聯集」，勾選中的各筆會合成同一種紅色，任何一座基地台看得到的地方都算。這些勾選只影響你自己的手機。' },
      { el: '#hsCompute', title: '加入新的握手範圍', text: '已經用 QGIS 算好就按<b>匯入 TIFF</b>；沒有 GIS 軟體，在有網路的地方按<b>計算</b>，輸入基地台座標，App 會幫你算。' },
      { open: 'closeSheet', title: '算好會自動傳給全隊', text: '加入的握手範圍全隊會自動收到，同步過一次之後沒有網路也看得到。要刪除某一筆請找幹部或管理員。' },
    ],
  },
  {
    id: 'export',
    group: '其他',
    title: '匯出協勤紀錄或存檔（幹部、管理員）',
    desc: '把案件存成 Word 或 PDF',
    page: 'report?id={case}',
    guide: 's13',
    needs: ['staff', 'case'],
    steps: [
      { page: 'report?id={case}', el: '.seg[aria-label="匯出種類"]', title: '選要哪一種', text: '<b>協勤紀錄</b>是給總會申請補助用的草稿，不含失聯者個資；<b>存檔版</b>是整個案件留底。', side: 'bottom' },
      { el: '#saveDocx', title: '下載 Word', text: '檔案會直接下載，可以用 Word、Google 文件或 Pages 打開修改。', side: 'bottom' },
      { el: '#printPdf', title: '存成 PDF', text: '電腦在列印畫面選「儲存為 PDF」；從主畫面打開的 iPhone 會先產生 PDF，再按「分享／儲存 PDF」。', side: 'bottom' },
      { title: '送出前檢查', text: '協勤紀錄送出前，請檢查有沒有敏感照片、失聯者全名。存檔版含個資，只在隊內存檔，不要外傳。' },
    ],
  },
  {
    id: 'members',
    group: '其他',
    title: '管理成員名單（管理員）',
    desc: '加隊員、批次加學員、清空練習資料',
    page: 'admin',
    guide: 's14',
    needs: ['admin'],
    cleanup: ['closeSheet'],
    steps: [
      { page: 'admin', el: '#addForm', title: '加一位成員', text: '填 Gmail，選<b>隊員</b>、<b>幹部</b>或<b>學員</b>（學員要再選可以用到哪一天），按「加入成員」。只有名單上的帳號能登入看到案件。' },
      { el: '#batchBtn', title: '一次加很多位', text: '整班學員或一批新隊員，按這顆可以一次加入。', side: 'bottom' },
      { open: 'batch', el: '#bText', title: '把名冊貼上', text: '一行一位，可以直接從 Excel 或 Google 試算表複製整欄貼上。' },
      { el: '#bPreview', title: '先預覽，再加入', text: '按「預覽」會分開列出會新增的、已經在名單內的、格式不對的。<b>這時候還沒有寫入任何資料</b>，看過沒問題再按加入。' },
      { open: 'closeSheet', el: '#members', title: '成員名單', text: '在這裡改角色或移除成員。一頁列 10 位，按「下一頁」看其他人，或用上面的搜尋框找。', side: 'top' },
      { el: '#clearPractice', title: '上完課清空練習資料', text: '上課結束後，按這顆把練習案件全部刪掉，再把學員移出名單。', side: 'top' },
    ],
  },
  {
    id: 'backup',
    group: '其他',
    title: '備份案件資料、之後還原（幹部、管理員）',
    desc: '把案件整份帶走，之後原樣放回雲端',
    page: 'backup?id={case}',
    guide: 's15',
    needs: ['staff', 'case'],
    steps: [
      { page: 'backup?id={case}', el: 'label:has(#bkPhotos)', title: '要不要包含照片', text: '不勾檔案會小很多，但<b>還原後就沒有照片</b>，那樣不算完整備份。', side: 'bottom' },
      { el: '#bkGo', title: '下載備份檔', text: '按這顆下載這個案件的備份檔（JSON）。請在<b>有網路、同步完成</b>時做。', side: 'bottom' },
      { page: 'admin', el: 'a[href="#/backup"]', title: '一次備份全部案件', text: '這一頁從 ⚙︎ 設定進入。按「匯出全部案件」，會下載一個 zip，每個案件一個檔。', side: 'top' },
      { el: '#importBtn', title: '還原', text: '在「匯入案件 JSON」選剛剛下載的檔（JSON 或 zip 都可以），看過清單後按「匯入」。<b>備份檔含個資，不要外傳。</b>', side: 'top' },
    ],
  },
  {
    id: 'practice',
    group: '其他',
    title: '上課用的練習模式',
    desc: '打開後改看練習資料，不影響正式案件',
    page: 'cases',
    guide: 's16',
    needs: ['signedIn', 'notTrainee'],
    steps: [
      { page: 'cases', el: '#syncCard', title: '同步與登入', text: '練習模式的開關在案件頁的「同步與登入」這一區。', side: 'bottom' },
      { el: 'label:has(#practiceToggle)', title: '打開練習模式', text: '勾選後，這支手機改看<b>練習資料</b>，和學員看到的一樣；正式案件會暫時收起來，取消勾選就回來。', side: 'bottom' },
      { title: '上方會出現「練習」', text: '打開練習模式後，畫面最上面會一直顯示橘色的<b>練習</b>標籤。看到它，就表示現在看的是練習資料。<br><br><b>真的出勤前，請確認上方沒有「練習」。</b>' },
      { title: '上完課記得關掉', text: '上完課把練習模式取消勾選，就回到正式案件。管理員可以在管理頁一次清空練習資料。' },
    ],
  },
  {
    id: 'join',
    group: '其他',
    title: '看召集、報名任務',
    desc: '有任務時怎麼報名、怎麼知道有沒有核准',
    page: 'list',
    guide: 's22',
    needs: ['rescuer'],
    steps: [
      { page: 'list', keep: true, el: '[data-callouts]', title: '召集在這裡', text: '有任務時，案件目錄最上面會出現<b>召集</b>，點一下就打開。也可以直接點 LINE 群組裡的報名連結。', side: 'bottom' },
      { page: 'callout?id={callout}', keep: true, el: '[data-tour="meet"]', title: '先看集合資訊', text: '這裡有集合時間、集合地點、大概地區，還有各組需要幾人。<b>案情要核准後才看得到。</b>', side: 'bottom' },
      { keep: true, el: '#coForm [data-fld="group"]', title: '選組別', text: '在「我要報名」選一個組別。名額已滿也可以報名，會列為候補。' },
      { keep: true, el: '#coForm [data-fld="dates"]', title: '選日期', text: '寫<b>要全程參加</b>時不用選，報名就是全部日期。沒有寫的話，勾可以出勤的日期，只去其中幾天也可以。' },
      { keep: true, el: '#coForm #coSend', title: '簽名並送出', text: '現場和空拍要看投保內容，用手指簽名後送出；還沒填保險資料時，App 會先帶你去填。<b>後勤不用保險和簽名</b>，直接送出。', side: 'top' },
      { keep: true, el: '#coMine', title: '看到「已核准」才算數', text: '送出後，「我的報名」會寫現在的狀態。<b>還沒看到「已核准」，請不要前往集合。</b>要改日期、換組或取消報名，也在這裡。', side: 'top' },
    ],
  },
  {
    id: 'callout',
    group: '其他',
    title: '發送召集、審核報名（帶隊官、幹部）',
    desc: '填召集、通知大家、決定核准誰',
    page: 'callout?id={case}',
    guide: 's23',
    needs: ['case', 'leads'],
    steps: [
      { page: 'callout?id={case}', keep: true, el: '#view a[href^="#/notice"]', title: '從這裡填召集', text: '打開案件，在「摘要」頁最下面按<b>召集</b>，就會到這一頁。還沒發送過的按「建立召集」，發送過的按「修改召集」。' },
      { page: 'notice?id={case}', keep: true, el: '[data-fld="title"]', title: '填任務內容', text: '填案名、大概地區、類別、開始和結束日期，下面會顯示是幾天幾夜。「第幾梯」會自動填好，可以改。「要全程參加」已經先勾好，可以只去幾天的話就把勾拿掉。全隊都看得到，也會貼到 LINE，<b>不要寫失蹤者的姓名、電話和座標</b>。', side: 'bottom' },
      { keep: true, el: '[data-fld="meetPlace"]', title: '集合時間和地點', text: '地點寫停車場、路標或里程。要給精確位置，就把<b>集合地點</b>的 Google 地圖網址貼在下一格，不要貼失蹤者的位置。' },
      { keep: true, el: '[data-fld="groups"]', title: '各組需要幾人', text: '填現場、後勤、空拍各要幾人，不需要的填 0。後面可以寫這一組要做什麼。' },
      { keep: true, el: '[data-fld="info"]', title: '給大家的說明', text: '要帶的裝備、有沒有訊號、外地來的人住哪裡，都寫在這裡，也會寫進 LINE 通知。App 會先寫好常用的，可以改或刪掉。', side: 'top' },
      { keep: true, el: '#noSend', title: '先預覽，再發送', text: '按「預覽並發送」，看清楚內容和會通知幾個人，再按「發送召集」。還沒填完可以先存草稿。', side: 'top' },
      { page: 'callout?id={case}', keep: true, el: '[data-act="copy"]', title: '貼到 LINE 群組', text: '發送後按「複製 LINE 通知」，貼到群組。<b>沒有開啟手機通知的人，只能靠這個知道。</b>', side: 'top' },
      { keep: true, el: '#coNext', title: '人員要換班，就再開一梯', text: '發送之後，按<b>再開一梯</b>，就會帶入這一梯的內容，改好日期再發送。每一梯分開報名，出勤和補貼還是整個案件一起算。', side: 'top' },
      { page: 'signups?id={case}', keep: true, el: '.review-list li', title: '審核報名', text: '從召集頁按「審核報名、加入人員」就會到這裡。看過每個人的日期後，按「核准…」或「不採用」。App <b>不會自動核准</b>。' },
      { keep: true, el: '.card:has(> .btn-row > #addMember)', title: '替別人加入', text: '沒辦法自己報名的人，由你在這裡加入，再把手機交給本人看投保內容、簽名。後勤不用簽名。', side: 'top' },
    ],
  },
  {
    id: 'attendance',
    group: '其他',
    title: '確認出勤、核定（帶隊官、記錄人、幹部）',
    desc: '記下誰哪幾天到，核定後自動加積分',
    page: 'attendance?id={case}',
    guide: 's25',
    needs: ['case', 'records'],
    steps: [
      { page: 'attendance?id={case}', keep: true, el: '#attSum', title: '出勤總覽', text: '從「案件設定」的「出勤」進來。這裡會寫有幾個人、記錄了幾個、核定了幾個。', side: 'bottom' },
      { keep: true, el: '.att .att-head', title: '一個人一張卡片', text: '還沒記過的人，會先帶入核准的日子。還沒到的日子不會列出來。', side: 'bottom' },
      { keep: true, el: '.att .att-days', title: '改成實際的情況', text: '打開「哪幾天到、在哪一組」，每一天選<b>沒到</b>、<b>現場</b>、<b>後勤</b>或<b>空拍</b>。' },
      { keep: true, el: '.att .att-act', title: '確認這個人的出勤', text: '確認沒錯就儲存。沒有網路也可以先記，連上網路後會自動送出。' },
      { keep: true, el: '#attAdd', title: '召集日期以外的出勤', text: '有人提早到或延後離開，在這裡加那一天，每個人就會多那天可以選。', side: 'top' },
      { keep: true, el: '#attSum', title: '最後由帶隊官核定', text: '出勤都記好後，由<b>帶隊官或幹部</b>核定。核定後 App 會自動加積分、算出補貼。之後改了出勤，要再核定一次。', side: 'bottom' },
    ],
  },
];

export const OPEN_ACTIONS = ['layers', 'route', 'batch', 'closeSheet'];
export const CLEANUPS = ['closeSheet', 'cancelRoute'];
export const NEEDS = ['case', 'signedIn', 'staff', 'admin', 'notTrainee', 'rescuer', 'leads', 'records'];

export const tourById = (id) => TOURS.find((t) => t.id === id) || null;

// 頁面名稱（不含 ? 後面的參數），例如 'report?id={case}' → 'report'
export const pageName = (page) => String(page || '').split('?')[0];

// 不能開始這段導覽的原因（白話）；可以開始就回 null。leads／records：能不能管目前案件的召集／出勤
export function blockedReason(tour, { hasCase = false, signedIn = false, role = null, leads = false, records = false } = {}) {
  for (const n of tour.needs || []) {
    if (n === 'staff' && !signedIn) return '這一段只有幹部和管理員用得到，要先用幹部或管理員的 Google 帳號登入。';
    if (n === 'staff' && !['admin', 'staff'].includes(role)) return '這一段只有幹部和管理員用得到。';
    if (n === 'admin' && !signedIn) return '這一段只有管理員用得到，要先用管理員的 Google 帳號登入。';
    if (n === 'admin' && role !== 'admin') return '這一段只有管理員用得到。';
    if (n === 'case' && !hasCase) return '要先選一個案件（在「案件」頁點一下案件），再開始這段導覽。';
    if (n === 'signedIn' && !signedIn) return '要先用 Google 登入，才有練習模式。請到「案件」頁的「同步與登入」登入。';
    if (n === 'rescuer' && !signedIn) return '要先用 Google 登入，才看得到召集。請到「案件」頁的「同步與登入」登入。';
    if (n === 'rescuer' && (!role || role === 'trainee')) return '這一段只有搜救員用得到。';
    if (n === 'leads' && !leads) return '這一段只有這個案件的帶隊官和幹部用得到。請先登入，並切換到你帶隊的案件。';
    if (n === 'records' && !records) return '這一段只有這個案件的帶隊官、記錄人和幹部用得到。請先登入，並切換到那個案件。';
    if (n === 'notTrainee' && role === 'trainee') return '你是學員帳號，本來就一直在練習模式裡，不用另外打開。';
  }
  return null;
}

// 選單：照 guide.html 目錄分組，只留目前可以用的導覽；沒有可用導覽的分組不列
export function menuGroups(ctx) {
  return GROUPS.map((group) => ({ group, tours: TOURS.filter((t) => t.group === group && !blockedReason(t, ctx)) })).filter((g) => g.tours.length);
}
