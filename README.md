# 飛球聯盟 SkyOrb League

可愛動物無人機足球 3D 網頁遊戲（單人、3 對 3），支援電腦與手機瀏覽器。

目前是 **第 0 階段原型 v0.1**：飛行與撞擊手感、射手穿環得分、失衡跌落與修復、上下半場與黃金進球、3v3 AI、4 個族群（橘喵、翠鳥、赤柴、金鼠）與各自技能。美術全部由程式產生的幾何造型組成，之後再替換。

## 開發

```bash
npm install
npm run dev      # 本機開發伺服器
npm run build    # 輸出到 dist/
```

網址參數：`?half=60` 把半場改成 60 秒；`?demo` 讓 AI 代打玩家的無人機（展示或測試用）。

## 部署到 GitHub Pages

推上 `main` 分支後，`.github/workflows/deploy.yml` 會自動建置並發布。第一次需要在儲存庫的 Settings → Pages 把 Source 設為 **GitHub Actions**。

## 操作

- 電腦：WASD 移動、空白鍵上升、Shift 下降、←→ 或拖曳滑鼠轉視角、F 或點擊左鍵衝刺、Q 技能、Tab 切換隊友、T 或 1/2/3 切換戰術、Esc 暫停。
- 手機：左下搖桿移動、右側 ▲▼ 升降、衝刺與技能按鈕、拖曳畫面空白處轉視角（請橫向持機）。

## 程式結構

| 檔案 | 內容 |
| --- | --- |
| `src/config.ts` | 族群資料、能力值、球場尺寸、難度 |
| `src/drone.ts` | 無人機模型、能力換算、飛行物理 |
| `src/game.ts` | 場景、比賽流程、碰撞、得分、技能、鏡頭 |
| `src/ai.ts` | 射手與護衛 AI |
| `src/input.ts` | 鍵盤、滑鼠、觸控輸入 |
| `src/hud.ts` | 比分、隊伍狀態、小地圖 |
| `src/save.ts` | 本機存檔（之後同步到 Firebase） |
| `src/audio.ts` | 程式合成音效 |
