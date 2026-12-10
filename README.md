# 注音交換禮物 · Bopomofo Secret Santa

給朋友、同事和社團使用的聖誕匿名交換禮物網站。參加者開啟活動連結後用 Google 帳戶登入，填寫姓名或暱稱及注音願望。主辦人核准參加申請後啟動抽籤，參加者依抽中的注音與預算準備一份禮物，再依各場活動的規則完成交換。到達揭曉時間或經主辦人提前解鎖後，主辦人可以查看購禮配對、記錄交付，並在現場逐組投影。

## 目錄結構

```text
src/
  main.tsx          首頁、Email OTP、活動入口
  participant.tsx   加入、許願、拆開個人任務
  organizer.tsx     活動管理、倒數、交付登記、投影模式
  api.ts            Supabase Auth 與 RPC 介面
  model.mjs         注音驗證、台北時間與 hash 路由
  ui.tsx            共用顯示元件
  styles.css        Tailwind CSS 與全站樣式
  assets/           網站用的聖誕靜物圖
supabase/
  config.toml       本機 Supabase 設定
  migrations/       資料模型、RLS、SQL RPC 與抽籤
  templates/        本機與正式環境可共用的 OTP 信件
tests/              前端邏輯、PostgreSQL 與 Playwright 整合測試
.github/workflows/  自動測試與 GitHub Pages 部署
.env.example        前端公開環境變數範例
```

React、TypeScript、Vite 與 Tailwind CSS 產出靜態網站。Supabase Auth 以 Google OAuth 驗證身分，PostgREST 只開放指定的 PostgreSQL RPC。抽籤、收件截止和管理揭曉都在資料庫內判定。資料庫函式讓鎖定名單、驗證提交、寫入配對及更新狀態共用一個交易。揭曉是即時的伺服器時間檢查，因此不需要另行部署 Edge Function 或排程工作。

## 本機執行

需要 Node.js 22.12 以上、npm，以及支援 Docker API 的容器執行環境與 Supabase CLI。已用 Supabase CLI 2.58.5 測試本機設定。

1. 在專案目錄執行下列指令。

   ```sh
   npm ci
   supabase start
   supabase status
   cp .env.example .env.local
   ```

2. 把本機 API URL 和公開的 publishable key（或 legacy anon key）填入 `.env.local`。本機 URL 通常是 `http://127.0.0.1:54321`。
3. 執行 `npm run dev` 並開啟 `http://127.0.0.1:5173`。若本機尚未設定 Google，把 `VITE_DEV_EMAIL_LOGIN=true` 寫在 `.env.local`，即可透過 `http://127.0.0.1:54324` 的本機 Mailpit 收取測試用 Email OTP。這個入口只在 Vite 開發模式且 Supabase 位於本機時顯示。
4. 在「我的聖誕活動」點「建立活動」。可以用第二個瀏覽器或無痕視窗登入另一個測試帳號來申請參加。
5. 完成本機工作可執行 `supabase stop`。`npm run build` 會產生 `dist/`，可用 `npm run preview` 預覽。

[Supabase 本機開發文件](https://supabase.com/docs/guides/local-development)

## 建立正式 Supabase 專案

1. 在 Supabase 建立獨立專案，將資料庫和部署權限交給可信的基礎設施管理者。準備專案的 Project Reference、Project URL 和公開的 **Publishable key**。
2. 本機登入 CLI，連結專案並套用 migration。先檢查 `--dry-run` 顯示的是預期的 migration。

   ```sh
   supabase login
   supabase link --project-ref YOUR_PROJECT_REF
   supabase db push --dry-run
   supabase db push
   ```

3. 在 Supabase 的 Data API 設定確認可用 `public` schema，且 `santa_private` 未列在 Exposed schemas。保持私有資料表未加入 Realtime publication。
4. 在前端和 GitHub Actions 僅設定 Project URL 與公開金鑰。Supabase dashboard、SQL Editor、連線密碼、secret key 和 service role key 只由基礎設施管理者持有。

[資料庫 migration 文件](https://supabase.com/docs/guides/local-development/cli-workflows) · [API 金鑰文件](https://supabase.com/docs/guides/api/api-keys)

## 設定正式 Google OAuth

先建立正式 Supabase 專案。這個 repository 的 GitHub Pages 預定網址為 `https://jingjin412.github.io/bopomofo-secret-santa/`。

1. 在 Google Auth Platform 設定應用程式名稱、聯絡資料和受眾。給公開使用者時選擇 **External**，並在上架前依控制台指示完成 **Publish app**。Google OAuth client 類型選擇 **Web application**。
2. 在 Google OAuth client 的 **Authorized JavaScript origins** 填網站來源 `https://jingjin412.github.io`。在 **Authorized redirect URIs** 貼上 Supabase **Authentication → Sign In / Providers → Google** 顯示的 callback URL，通常是 `https://YOUR_PROJECT_REF.supabase.co/auth/v1/callback`。
3. 在 Supabase 啟用 Google provider，把 Google **Client ID** 和 **Client Secret** 填在 Supabase 的 Google provider 設定。保留新使用者註冊，正式專案停用 Email provider 和 Anonymous Sign-Ins。Google Client Secret 留在服務端設定。
4. 在 Supabase **Authentication → URL Configuration** 把 **Site URL** 和允許的 **Redirect URLs** 設為完整 Pages 網址 `https://jingjin412.github.io/bopomofo-secret-santa/`，包含 repository 子路徑與結尾斜線。前端用 PKCE 交換一次性授權碼，登入成功後回到原本的邀請頁、我的活動或後台。
5. 上線前，用兩個 Google 帳戶驗證一輪。分別建立活動確認各自的名單和願望只能依權限取得，也測試受邀連結能在登入後回到原活動。有既有帳號的話，請先用同一個已驗證信箱確認身分連結和既有活動歸屬。

[Supabase Google 登入設定](https://supabase.com/docs/guides/auth/social-sign-in/auth-google) · [Supabase 帳號身分連結](https://supabase.com/docs/guides/auth/auth-identity-linking)

## 部署到 GitHub Pages

1. 建立或選擇 GitHub repository，將原始碼推到 `main`。推送前確認 `.env.local`、Google Client Secret 與資料庫憑證均未被 Git 追蹤。
2. 在 **Settings → Secrets and variables → Actions → Variables** 新增下列 repository variables。
   - `VITE_SUPABASE_URL` 填寫 Supabase Project URL，例如 `https://YOUR_PROJECT_REF.supabase.co`。
   - `VITE_SUPABASE_PUBLISHABLE_KEY` 填寫公開的 Publishable key，也可使用 legacy anon key。
3. 在 **Settings → Pages → Build and deployment → Source** 選取 **GitHub Actions**。
4. 推送到 `main`，或在 Actions 手動執行 **Test and deploy GitHub Pages**。等測試與部署成功後，打開 job 顯示的 Pages URL，用正式 Google 帳戶驗證登入、回到邀請頁及建立活動。

前端用相對資源路徑與 `#/event/<UUID>` 邀請路由，可部署在 repository 子路徑。重新整理邀請、後台與投影頁會由同一個 `index.html` 載入。部署工作流程發布靜態網站，正式 Supabase migration 由可信管理者用 CLI 套用。

[GitHub Pages 自訂工作流程](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)

## 建立活動與審核

1. 用 Google 帳戶登入，按「建立活動」。填寫交換日期、新台幣預算上下限、願望提交截止、配對揭曉時間及規則。新活動預設預算為 NT$500–1,000，並預設一份願望最多 6 個注音。主辦人可設定注音上限，收到第一份申請或截止後鎖定。所有時間欄位使用 Asia/Taipei（UTC+8）。
2. 活動的申請密語可以留空。若有設定，請把密語告知預期的參加者。複製活動連結貼到群組即可開放申請。主辦人若也要參加，可從後台點「以參加者身分申請」。
3. 每個已驗證帳號在同一場可以申請一次。參加者開連結、登入、輸入密語（若有），一次填寫姓名或暱稱與一份注音願望。接受標準 37 個注音符號與半形、全形空白，分隔空白不計字數。送出後可以使用原連結查看狀態。
4. 主辦人到「參加申請」核准或拒絕。申請名單顯示姓名或暱稱與狀態。核准時會同一交易把參加者和已填願望納入抽籤，已核准願望在截止前仍可修改。每場最多核准 200 人，至少核准兩人即可抽籤。待審及已拒絕申請不列入抽籤。收件截止後也會停止審核。
5. 參加者從同一活動連結登入，再按「拆開我的神祕任務」，即可看自己的注音線索。裝置或工作階段不影響結果。
6. 若活動行程變動，主辦人可在「配對名單已封存」區塊編輯為較早的未來時間，或確認「立即揭曉」。後端會保存異動紀錄，主辦人及已加入的參加者可在活動頁查看。完整配對解鎖後，揭曉時間即確定。
7. 揭曉時間到達後，後台會向伺服器重新確認。主辦人按「揭開聖誕秘密」查看送禮者與原許願者的配對，並可勾選交付或開啟「投影模式」逐組揭曉。

升級前已存在的活動會繼續使用原本的信箱邀請名單，既有參加資格和抽籤結果會保留。

## 測試抽籤與權限

```sh
npm test
npm run build
npx playwright install chromium
supabase start
npm run test:stack
```

- `npm test` 在臨時的 PostgreSQL 17 實例套用正式 migrations。覆蓋自行建立活動、選填密語與錯誤次數限制、主辦人審核、待審與被拒絕者排除、預算區間與既有金額升級、2、3、5、8、20 人錯排、重複注音、截止與提前封存、未完成提交、交易回滾、並行及重複抽籤、角色與資料表權限、揭曉時間等於邊界的行為、主辦人提前與立即揭曉、解鎖後鎖定、交付及刪除。測試用一般作業系統帳號執行，因為 PostgreSQL 不允許 root 啟動。
- `npm run test:stack` 連線到已啟動的本機 Supabase，確認 Google 登入送出 PKCE 挑戰並在取消後返回邀請頁。測試也透過本機 Mailpit 的開發登入與真實 PostgREST 驗證登入後的主頁、手機輸入、審核、抽籤、揭曉權限及投影。正式 Google 帳戶的同意頁、授權碼兌換及首次登入須在已設定 Google provider 的正式環境驗證。若已有 Google Chrome，可使用 `PLAYWRIGHT_CHANNEL=chrome npm run test:stack`。
- 在未已有本機資料的獨立開發環境，可用 `supabase db reset --local` 重建測試資料庫。測試自己建立獨立測試活動，結束後清除該活動。測試以 loopback 限制 SQL 輔助連線，勿以正式專案執行。

### 抽籤公平性

每位參加者以活動內唯一 UUID 代表。PostgreSQL 用 `pgcrypto.gen_random_bytes` 取得 32 位元隨機數，再透過拒絕取樣消除取模偏差。Fisher–Yates 對每種排列等機率取樣，捨棄任何包含固定點的排列，因此接受後的每一種合法錯排也等機率。配對表有唯一送禮者、唯一許願者、禁止自己抽自己以及必須對應同活動願望的約束。

所有影響名單、願望或活動狀態的寫入都先鎖定同一個活動列。抽籤在同一交易檢查全員提交、寫入完整配對及標記已抽籤。並行或重複請求會在取得鎖後讀到已完成的狀態，沿用已保存的配對。

## 隱私保證與信任假設

| 身分 | 一般權限 |
| --- | --- |
| 未登入 | 無法讀寫活動或配對 |
| 取得新活動連結並驗證信箱的帳號 | 可以查閱活動規則和送出一份申請，並查詢自己的審核狀態。已設定密語的活動在提交時由後端驗證 |
| 已加入的參加者 | 活動資訊、總進度、自身願望。抽籤後取得自己的購禮注音、預算、日期、規則，完整配對欄位不會回到參加者的 API |
| 應用層主辦人 | 自己活動的申請姓名或暱稱、審核與提交狀態、活動設定。舊邀請制活動也顯示邀請信箱。達到揭曉時間後可查看完整配對並記錄交付。主辦人若有參加資格，也有同樣的個人權限 |
| 基礎設施擁有者 | 有能力讀取底層資料、備份、變更系統權限或修改部署內容 |

- 活動資料以活動與已驗證帳號為授權範圍。「我的聖誕活動」只列自己的主辦場次、已加入場次與申請。持有連結的人可查看供報名的基本活動資訊，名單、個人願望與配對仍依活動及身分授權。
- 私有資料表使用預設拒絕的 RLS、明確的用戶端拒絕 policy、撤回資料表權限，且不在公開 API schema。公開 RPC 的執行權只授予登入角色，並逐一檢查 Auth 身分、活動所有權或成員資格。參加者的結果 RPC 只傳注音、預算、日期及規則。配對揭曉與交付 RPC 使用 PostgreSQL 的時間，比較條件為 `server_time >= reveal_at`。抽籤後、解鎖前，主辦人可以透過專用 RPC 把揭曉時間提前，或立即解鎖。時間異動和紀錄一起寫入，原配對不會重抽。其他人沒有調整與讀取完整配對的權限。
- 密語作為活動申請的額外檢查，資料庫只保存加鹽雜湊。每個已驗證帳號在同一場連續猜錯八次後會受短暫限制，並且每場只允許送出一份申請。審核 RPC 只授權給該活動主辦人。待審資料獨立儲存，主辦人資料回傳沒有注音或待審者信箱。拒絕時立即移除該筆申請的注音。
- 活動邀請 URL 只有活動 UUID，配對及注音經 HTTPS 請求與回應傳遞。網站未安裝分析追蹤、瀏覽器端日誌收集或資料匯出功能。前端暫存 Auth 工作階段以支援重新整理，資料授權由伺服器驗證。正式環境請維持 API、代理與資料庫的請求本文、回應本文、SQL bind 參數與 APM 擷取關閉。基礎設施管理者須遵守相同的保密要求。
- 依定時揭曉需求，資料庫保留原始願望與配對到活動結束。每份願望只儲存一次，配對列記錄 ID 和交付旗標；投影用同一份已授權的配對。只收必要的 Email、姓名或暱稱與注音字首。網站未實作由應用層持有金鑰的欄位加密。傳輸用 HTTPS，靜態資料及備份的加密與金鑰管理依基礎設施服務設定。由同一部署管理者持有解密金鑰，不能防止該管理者提前讀取。短字串容易枚舉，雜湊也不能取代解密與讀取授權。
- **基礎設施權限可以越過應用層的匿名與時間鎖。** Supabase database owner、可修改資料庫 schema 或 Auth 的人，可能讀表、備份或改變授權邏輯。可修改 GitHub Pages 的人也可能向參加者提供改過的 JavaScript，竊取工作階段或資料。若要讓應用層流程與異動紀錄具約束力，應由獨立且可信的人管理 Supabase、GitHub 部署與 Google OAuth 憑證，主辦人只取得網站裡的主辦人角色。若基礎設施管理者本身也不受信任，需要另行設計並審核強化架構，例如由不同信任域分持揭曉金鑰，由獨立服務到時釋放，以及用經獨立驗證的客戶端和多方協定處理抽籤與個人解密。本專案依賴可信的基礎設施管理者。
- 小型活動中的身分推論無法完全防止。兩人交換時，參加者自然知道對象；三人時，知道自己對應到誰便可推得剩餘配對。主辦人或成員也能靠線下分享、辨認獨特注音或控制多個受邀信箱取得額外線索。抽籤公平性針對實際名單。揭曉後，任何已獲授權看到配對的人都可能記錄或轉述結果。

[Supabase API 安全與 RLS](https://supabase.com/docs/guides/api/securing-your-api)

## 活動結束後刪除資料

抽籤前，申請制活動可在後台的「已核准參加者」移除成員。已提交的願望會一併刪除，同一帳號在這場活動會保留未通過的申請狀態。抽籤後名單鎖定。

建立錯誤或取消舉辦的活動，可在「我的活動」的「我主辦的活動」選擇「刪除」。未抽籤活動可直接刪除。已抽籤的活動依以下步驟關閉再刪除。

1. 確認禮物已交換、已不需要投影或查閱配對。在後台按「關閉活動」。已抽籤的活動須等交換日期與揭曉時間均已到達，才可關閉。關閉後停止所有參加者及主辦人的配對讀取。
2. 按「永久刪除活動資料」並確認。活動、申請、密語雜湊、邀請信箱、活動暱稱、願望、配對與揭曉異動會由外鍵級聯從使用中的資料庫移除。
3. Supabase Auth 帳號可供其他活動登入，這個步驟會保留帳號。若有獨立的帳號刪除需求，由可信管理者確認跨活動引用後透過 Supabase Auth 管理。既有備份、供應商留存，以及已在現場公開或自行記錄的資料，依相應的保存政策及現場處理方式管理。
