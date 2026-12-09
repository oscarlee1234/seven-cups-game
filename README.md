# 七杯心理戰 (Seven Cups Duel)

雙人網頁連線心理戰遊戲，打開網址就能直接開房對戰。

## 本機啟動

```bash
python server.py
```

啟動後打開瀏覽器前往 `http://localhost:8080`（開兩個分頁就能自己跟自己測試）。

## 讓朋友透過網址連線玩

### 方法 1：快速產生公開網址（Cloudflare Tunnel，免註冊）
1. 下載並安裝 `cloudflared`（或用 `winget install Cloudflare.cloudflared`）。
2. 先啟動遊戲伺服器：`python server.py`
3. 另開一個終端機執行：
   ```bash
   cloudflared tunnel --url http://localhost:8080
   ```
4. 複製終端機出現的 `https://xxxx.trycloudflare.com` 網址，進房後把邀請連結傳給朋友即可！

### 方法 2：永久免費上線（Render）
1. 將此資料夾推上 GitHub。
2. 到 [Render](https://render.com) 建立 Web Service，選擇你的 repo（已附 `render.yaml` 與 `requirements.txt`，會自動設定 `pip install -r requirements.txt` 與 `python server.py`）。
3. 部署完成後就會獲得永久公開網址。
