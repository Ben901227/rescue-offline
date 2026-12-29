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
    id: 'points',
    group: '其他',
    title: '我的效期與積分、人員名單',
    desc: '看自己還差幾分、填電話、找其他隊員',
    page: 'settings',
    guide: 's17',
    needs: ['rescuer'],
    steps: [
      { page: 'settings', keep: true, el: '#peopleCard a[href="#/person"]', title: '從設定進來', text: '按右上角的 ⚙︎ 打開設定，在「人員與積分」按<b>我的資料</b>。', side: 'bottom' },
      { page: 'person', keep: true, el: '#view .card', title: '效期和還差幾分', text: '這裡會寫可以用到哪一天、這段效期有幾分、還差幾分。滿 <b>12 分</b>效期就再延三年。寫「帳號還沒有連到名冊」時，按<b>申請綁定</b>。', side: 'bottom' },
      { keep: true, el: '#contactForm', title: '填電話與緊急聯絡人', text: '填好按<b>儲存</b>。電話只有你自己、幹部和管理員看得到；報名任務後，那次任務的帶隊官和保險承辦人也看得到。', side: 'top' },
      { keep: true, el: '[data-tour="points"]', title: '積分紀錄', text: '每一次活動、出勤加了幾分，都列在這裡。', side: 'top' },
      { page: 'people', keep: true, el: '#pplQ', title: '找其他隊員', text: '在設定按<b>人員名單</b>就會到這裡。打名字或選第幾期，點名字看他的積分紀錄和出勤履歷。效期過了就看不到名單，要恢復請找管理員。', side: 'bottom' },
    ],
  },
  {
    id: 'activity',
    group: '其他',
    title: '登記活動、結算積分（幹部、管理員）',
    desc: '活動結束後登記誰參加，自動算分數',
    page: 'activity',
    guide: 's18',
    needs: ['staff'],
    steps: [
      { page: 'activity', keep: true, el: '#actFields', title: '填活動內容', text: '從「設定」按<b>登記活動</b>進來。選類別、填活動名稱、第一天的日期和天數。要有網路才能登記。', side: 'bottom' },
      { keep: true, el: '#actPick', title: '勾選參加的人', text: '可以打名字找，或只看某一期。換一期再勾，前面勾的都還在。有人只參加一部分天數，就分兩次登記。', side: 'top' },
      { keep: true, el: '#actGo', title: '登記要按兩次', text: '按<b>登記</b>，看清楚人數和分數，再按一次<b>登記</b>。出現「已登記」才算完成。', side: 'top' },
      { keep: true, el: '#actRecent', title: '先看有沒有人登記過', text: '最近登記的活動列在這裡。登記前先看一下，才不會同一場登記兩次。', side: 'top' },
      { page: 'people', el: '#pplAdmin', title: '新增人員、結算、匯出（管理員）', text: '新登記的分數，要按<b>結算積分與效期</b>才會改到名單上的總分和到期日。按下去會先列出誰會改變，看過再確定。', side: 'bottom' },
      { keep: true, el: '#pplList', title: '登記錯了就作廢', text: '在人員名單點那個人，在那一筆按<b>作廢</b>，填原因。作廢後<b>不能復原</b>，需要的話再重新登記。', side: 'top' },
    ],
  },
  {
    id: 'participants',
    group: '其他',
    title: '參與的人與結案（帶隊官、幹部）',
    desc: '決定誰看得到案件，任務結束後結案',
    page: 'access?id={case}',
    guide: 's19',
    needs: ['case', 'leads'],
    steps: [
      { page: 'access?id={case}', keep: true, el: '#view .card:has(.acl-list)', title: '參與的人', text: '從「摘要」頁最下面按<b>參與的人</b>進來。這裡分成帶隊官、記錄人和其他參與的人，第一位帶隊官是「主」。', side: 'bottom' },
      { keep: true, el: '[data-add="leaders"]', title: '加人', text: '按「加入帶隊官」，勾選名字再按<b>加入</b>，可以一次勾好幾位。記錄人和其他參與的人，也是在各自那一區加。' },
      { keep: true, el: '[data-out]', title: '移除', text: '按名字右邊的 ✕。帶隊官和記錄人會先移到「其他參與的人」，在那裡再按一次才是整個移出。' },
      { keep: true, el: '#aclSave', title: '一定要按「儲存名單」', text: '改完名單，按<b>儲存名單</b>才算數。要有網路才能存。', side: 'top' },
      { keep: true, el: '#caseClose', title: '任務結束後結案', text: '資料補齊後再按<b>結案</b>。結案後大家只能看，行後檢討還可以補寫 30 天。結錯了，請幹部按「重新開案」。還沒改成「只有參與的人看得到」之前，結案是在編輯頁選狀態。', side: 'top' },
    ],
  },
  {
    id: 'history',
    group: '其他',
    title: '看修改歷史、改回舊的內容',
    desc: '誰改了什麼，寫錯時怎麼改回來',
    page: 'history?id={case}',
    guide: 's20',
    needs: ['case', 'history'],
    steps: [
      { page: 'history?id={case}', keep: true, el: '.hist', title: '一筆就是一次修改', text: '從「案件設定」的「修改歷史」進來。最新的在最上面，寫著誰、什麼時候改的。', side: 'bottom' },
      { keep: true, el: '.hist .hist-item', title: '修改前、修改後', text: '點開一筆，就會列出每一項<b>修改前</b>和<b>修改後</b>的內容。' },
      { keep: true, el: '[data-restore]', title: '改回舊的內容', text: '<b>帶隊官、記錄人、幹部和管理員</b>才有這個按鈕。先勾選要改回去的項目，再按還原。還原也會留下紀錄，按錯了可以再改回來。', side: 'top' },
      { title: '這些改不回來', text: '<b>照片、航跡、握手範圍</b>的變動不會記在這裡，刪掉就沒有了。沒有網路時只能看以前載入過的，不能還原。' },
    ],
  },
  {
    id: 'insurance',
    group: '其他',
    title: '保險資料、簽名與投保名單',
    desc: '報名現場或空拍前要先填，填一次就好',
    page: 'insurance',
    guide: 's21',
    needs: ['rescuer'],
    steps: [
      { page: 'insurance', keep: true, el: '#view h1', title: '我的保險資料', text: '從「設定」按<b>我的保險資料</b>進來。第一次會先說明資料怎麼使用，看完按「我同意，開始填寫」；之後會列出投保要用的 8 項，沒填的寫著「還沒填」。<b>後勤不用填。</b>', side: 'bottom' },
      { keep: true, el: '#insForm, #insEdit', title: '填寫或修改', text: '填身分證字號、出生年月日和保險受益人，按<b>儲存</b>。電話和緊急聯絡人在「我的資料」填。', side: 'top' },
      { title: '誰看得到', text: '身分證字號、生日和受益人，只有<b>保險承辦人</b>看得到。你自己也只看得到號碼的末四碼。資料不會存在手機，所以這一頁要有網路才能看。' },
      { title: '報名時要簽名', text: '每次報名現場或空拍，看過投保內容後，用手指在白色框裡簽名。寫壞了按「清除重簽」。' },
      { title: '投保名單（保險承辦人）', text: '保險承辦人的設定裡會多一個<b>投保名單</b>。選一個召集，就可以看名單、按「匯出 Excel」。每次查看和匯出都會留下紀錄，<b>檔案只能交給保險公司，用完請刪除</b>。' },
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
    id: 'push',
    group: '其他',
    title: '開啟手機通知',
    desc: '有召集、報名結果時手機會跳通知',
    page: 'settings',
    guide: 's24',
    needs: ['rescuer', 'push'],
    steps: [
      { page: 'settings', keep: true, el: '[data-push-card]', title: '手機通知', text: '有任務召集、報名結果、集合時間或地點變更時，手機會跳出通知。<b>iPhone 要先把 App 加到主畫面</b>，從主畫面的圖示打開才能用。', side: 'top' },
      { keep: true, el: '[data-push]', title: '按「開啟通知」', text: '手機問要不要允許時，按<b>允許</b>。看到「這支手機已開啟通知」就好了。不想收到時，在同一個地方關閉。', side: 'top' },
      { title: '每支手機都要開', text: '換手機要再開一次。登出後會自動關閉，重新登入也要再開。不小心按了「不允許」，這裡會寫要到手機設定的哪裡打開。' },
      { title: '緊急任務還是要看 LINE', text: '手機沒網路、關機或省電時，通知可能會慢或收不到。<b>緊急任務請看 LINE 大群。</b>' },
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
  {
    id: 'linechat',
    group: '其他',
    title: '整理 LINE 群組對話（帶隊官、幹部）',
    desc: '遮掉個資，整理成每日搜救紀錄',
    page: 'linechat?id={case}',
    guide: 's26',
    needs: ['case', 'leads'],
    steps: [
      { page: 'linechat?id={case}', keep: true, el: '#lcPick', title: '選擇聊天記錄', text: '從「案件設定」的「LINE 整理」進來。先在 LINE 群組的設定按「傳送聊天記錄」存成檔案，再按這裡選檔案。<b>原本的對話和姓名不會上傳</b>，離開這一頁就會清掉。', side: 'bottom' },
      { keep: true, el: '#lcRange', title: '選要整理哪幾天', text: '選好檔案後，選從哪一天到哪一天，按<b>開始檢查</b>。天數越少，要看的越少。', side: 'top' },
      { keep: true, el: '#lcList', title: '一段一段檢查', text: '電話、身分證字號和名單上的姓名，會自動換成「隊員 A」這樣的代號。遮錯了就點一下代號取消。', side: 'top' },
      { keep: true, el: '#lcAdd', title: '漏掉的自己遮', text: '用手指選取文字，再按<b>遮住文字</b>。App 認不出<b>暱稱、外號和地址</b>，一定要自己看過。', side: 'top' },
      { keep: true, el: '#lcOk', title: '看完再到下一步', text: '每一段都看完，勾選「我看完了…」，再按<b>下一步</b>。', side: 'top' },
      { keep: true, el: '#lcAi', title: '請 AI 幫忙整理', text: '畫面上有「用 AI 整理」才能用。選模型，按<b>整理這一天</b>，確認後才會送出<b>遮蔽後</b>的那一天，送出後收不回來。AI 會漏記也會寫錯，要對照原本的對話看過。', side: 'bottom' },
      { keep: true, el: '#lcDraft', title: '留下重點，存進紀錄', text: '選日期，刪掉不需要的，再按<b>存進這一天的紀錄</b>。原本的紀錄不會被蓋掉，新的會加在後面。從 LINE 存下來的檔案，用完請自己刪掉。', side: 'top' },
    ],
  },
  {
    id: 'family',
    group: '其他',
    title: '請家屬填資料、選要採用哪些（帶隊官、幹部）',
    desc: '傳連結給家屬，看過再存進案件',
    page: 'family?id={case}',
    guide: 's27',
    needs: ['case', 'leads'],
    steps: [
      { page: 'family?id={case}', keep: true, el: '.fam-link', title: '給家屬的連結', text: '從「案件設定」的「家屬表單」進來。家屬不用登入，也看不到案件的內容。寫著「表單還沒設定好」時，請聯絡管理員。', side: 'bottom' },
      { keep: true, el: '#famCopy, #famNew', title: '產生連結，傳給家屬', text: '按<b>產生連結</b>，再按<b>複製連結</b>，貼到 LINE 傳給家屬。請家屬不要改「案件代號」那一格，改了就收不到。', side: 'bottom' },
      { keep: true, el: '.fam:not([data-item="done"]) .fam-list', title: '看家屬填的資料', text: '家屬送出後，大約 5 分鐘會出現在「待審」。左邊是家屬填的，右邊是案件現有的。<b>先打電話跟家屬確認</b>，再勾選要用的項目。', side: 'top' },
      { keep: true, el: '[data-act="adopt"]', title: '採用勾選的', text: '按<b>採用勾選的</b>，看清楚會換掉哪些再確定。沒有勾的不會存進案件。整份都不用，就按「不採用這份」。', side: 'top' },
      { keep: true, el: '#famStop', title: '連結傳錯人', text: '按<b>停用連結</b>，舊的連結就不能用了。要換新的就按「重新產生」，記得把新的傳給家屬。', side: 'bottom' },
    ],
  },
];

export const OPEN_ACTIONS = ['layers', 'route', 'batch', 'closeSheet'];
export const CLEANUPS = ['closeSheet', 'cancelRoute'];
export const NEEDS = ['case', 'signedIn', 'staff', 'admin', 'notTrainee', 'rescuer', 'leads', 'records', 'history', 'push'];

export const tourById = (id) => TOURS.find((t) => t.id === id) || null;

// 頁面名稱（不含 ? 後面的參數），例如 'report?id={case}' → 'report'
export const pageName = (page) => String(page || '').split('?')[0];

// 不能開始這段導覽的原因（白話）；可以開始就回 null。leads／records：能不能管目前案件的召集／出勤；history：目前案件有沒有修改歷史可看；push：手機通知啟用了沒
export function blockedReason(tour, { hasCase = false, signedIn = false, role = null, leads = false, records = false, history = false, push = false } = {}) {
  for (const n of tour.needs || []) {
    if (n === 'staff' && !signedIn) return '這一段只有幹部和管理員用得到，要先用幹部或管理員的 Google 帳號登入。';
    if (n === 'staff' && !['admin', 'staff'].includes(role)) return '這一段只有幹部和管理員用得到。';
    if (n === 'admin' && !signedIn) return '這一段只有管理員用得到，要先用管理員的 Google 帳號登入。';
    if (n === 'admin' && role !== 'admin') return '這一段只有管理員用得到。';
    if (n === 'case' && !hasCase) return '要先選一個案件（在「案件」頁點一下案件），再開始這段導覽。';
    if (n === 'signedIn' && !signedIn) return '要先用 Google 登入，才有練習模式。請到「案件」頁的「同步與登入」登入。';
    if (n === 'rescuer' && !signedIn) return '要先用 Google 登入，才能用這一段。請到「案件」頁的「同步與登入」登入。';
    if (n === 'rescuer' && (!role || role === 'trainee')) return '這一段只有搜救員用得到。';
    if (n === 'leads' && !leads) return '這一段只有這個案件的帶隊官和幹部用得到。請先登入，並切換到你帶隊的案件。';
    if (n === 'records' && !records) return '這一段只有這個案件的帶隊官、記錄人和幹部用得到。請先登入，並切換到那個案件。';
    if (n === 'history' && !history) return '這個案件沒有修改歷史可以看。請先登入，並切換到雲端上的案件。';
    if (n === 'push' && !push) return '搜救隊還沒啟用手機通知，啟用後才能看這一段。';
    if (n === 'notTrainee' && role === 'trainee') return '你是學員帳號，本來就一直在練習模式裡，不用另外打開。';
  }
  return null;
}

// 選單：照 guide.html 目錄分組，只留目前可以用的導覽；沒有可用導覽的分組不列
export function menuGroups(ctx) {
  return GROUPS.map((group) => ({ group, tours: TOURS.filter((t) => t.group === group && !blockedReason(t, ctx)) })).filter((g) => g.tours.length);
}
