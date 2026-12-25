// Firebase JS SDK 13.1.0 (app, auth, firestore)，用 esbuild 打包成單一檔案以便離線使用。
//
// 重新打包（在 repo 根目錄執行；SDK 版本由 package-lock.json 固定，要用新的函式就加進下面的清單）：
//   npm ci        （不要加 --ignore-scripts，否則授權註解會差一行）
//   npx esbuild@0.28.2 --bundle --minify --format=esm --target=es2020 --outfile=vendor/firebase/firebase.js <<'EOF'
//   export { initializeApp } from 'firebase/app';
//   export { initializeAuth, indexedDBLocalPersistence, GoogleAuthProvider, signInWithCredential, onAuthStateChanged, signOut } from 'firebase/auth';
//   export { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, CACHE_SIZE_UNLIMITED, doc, collection, getDoc, getDocs, getDocsFromServer, getDocFromServer, getDocFromCache, setDoc, updateDoc, deleteDoc, writeBatch, onSnapshot, serverTimestamp, deleteField, FieldPath, query, where, orderBy, limit, startAfter, terminate, clearIndexedDbPersistence, waitForPendingWrites, Bytes, runTransaction, increment } from 'firebase/firestore';
//   EOF
//
// messaging.js：手機通知用（messaging），另外打包，開啟通知時才載入：
//   npx esbuild@0.28.2 --bundle --minify --format=esm --target=es2020 --outfile=vendor/firebase/messaging.js <<'EOF'
//   export { initializeApp } from 'firebase/app';
//   export { getMessaging, register, unregister, onRegistered } from 'firebase/messaging';
//   EOF
//
// 打包完執行 npm run hashes。同樣的指令會產生完全相同的檔案；換 SDK 版本時要一併檢查 THIRD_PARTY_NOTICES.txt。
