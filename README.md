# 大業里便民服務網

給里民用的網站，加上里長專用的管理後台。

- 網站：`/`，有首頁、我要通報、案件查詢、公佈欄、各鄰鄰長、活動照片、聯絡里辦公處
- 後台：`/admin`，要輸入密碼才能進去

不需要安裝任何套件，只要 Node.js 22.5 以上。

## 後台可以做什麼

| 分頁 | 功能 |
|---|---|
| 案件管理 | 看里民的通報（含照片、聯絡電話），更新處理階段與進度 %，寫回覆給里民，決定要不要公開 |
| 公佈欄 | 新增、編輯、刪除、置頂公告，每則可標日期與分類。分類選「活動」會出現在社區活動頁，選「里長動態」會出現在首頁的「里長今天去哪裡做事？」 |
| 路段 | 設定「大業好家在」的路段與巷弄（例如春日路632巷），可新增、刪除、加範圍說明 |
| 各鄰鄰長 | 填 16 鄰的鄰長姓名、電話、範圍 |
| 活動照片 | 一次上傳多張照片，標活動名稱與日期 |
| 基本設定 | 單位名稱、聯絡人、地址、電話、Email、首頁的人口戶數 |

## 放到 Railway 上線

1. **上傳程式到 GitHub**：註冊 GitHub，新增一個 repository（建議設成 Private），按「uploading an existing file」，把這個資料夾裡的所有檔案拖進去，按 Commit。
2. **建立 Railway 專案**：到 railway.com 用 GitHub 登入，選 New Project → Deploy from GitHub repo，選剛剛那個 repository。
3. **加上存放資料的空間（Volume）**：在服務上按右鍵（或按 + ）→ Volume，掛載路徑（Mount path）填 `/data`。沒有這一步的話，每次更新網站，資料都會消失。
4. **設定環境變數**：服務的 Variables 頁面新增兩個：
   - `ADMIN_PASSWORD`：後台密碼，請設 12 個字以上、不要用生日或電話
   - `DATA_DIR`：填 `/data`
5. **開網址**：Settings → Networking → Generate Domain，就會得到一個網址。之後要用自己的網域（例如 daye.tw）也是在這裡設定。
6. 打開「網址/admin」，用剛剛設的密碼登入。

## 更新網站

在 GitHub 上修改或重新上傳檔案，Railway 會自動重新部署，資料（存在 `/data`）不會受影響。

## 備份

資料都在 `/data/daye.db` 這一個檔案。可以在 Railway 的 Volume 頁面設定備份（Backups）。

## 在自己電腦試用

```
ADMIN_PASSWORD=自己設的密碼 npm start
```
然後打開 http://localhost:3000 和 http://localhost:3000/admin

## 安裝到手機（App）

網站已經可以安裝到手機桌面：
- 安卓：用 Chrome 打開網站，按「安裝應用程式」或選單裡的「加到主畫面」
- iPhone：用 Safari 打開，按分享 →「加入主畫面」
