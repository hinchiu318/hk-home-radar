# 最宜居的地址 · 香港買樓盲點掃描器 (HK Home Blind-Spot Radar)

🌐 **線上版（GitHub Pages，免安裝即用）**：**https://hinchiu318.github.io/hk-home-radar/**

一個零收費牆、只用香港公開數據嘅買樓／睇樓盲點掃描工具——唔俾總分，只講人話重點，幫你快速睇清地產 App 唔會主動話你知嘅空間與工程維度。支援 **純瀏覽器靜態模式（GitHub Pages）** 及 **本地 Python Server 模式** 雙重運作。

> 註：v6 版本已暫停水浸模擬圖層（因現時公開水深模型對個別屋苑精度未夠穩定），集中保留高可信度官方數據：**3D 行人步程、官方康體／街市使用權標示、CEDD 註冊斜坡及坡費、A&E 急症、城規申請及官方計劃工程**。

## 主要功能（v6）

- **紅旗一覽 & 適合邊種人**：開頭直接列重點，唔俾總分；文案大幅精簡，手機一眼睇明。
- **兩個地址對比模式（A vs B）**：跟隨所選返工地點計算（18 區＋雙人通勤），列出中性差異同 10 年通勤差；**手機窄螢幕（≤640px）自動轉為上下卡片排版**，零裁欄。
- **大型互動社區與 OZP 地圖**：
  - 地政總署底圖（鎖定香港範圍，`🎯 回到地址` 置中 16 倍縮放，`ResizeObserver` 確保深連結載入即置中）。
  - **獨立開關** 3D 步行路線（唔再跟港鐵標記一齊消失）。
  - **OZP 圖例全面人話翻譯**（商業／其他用途改為虛線灰框，避免混淆）。
  - 官方設施標示使用權：`公共設施（政府）`／`公共專項設施（政府）`／`商業設施`／`附近設施（使用權未確認）`；剔除他盤私家會所及專項設施（如划艇、射箭）當一般體育館。
- **3D 步行平滑斜度 & 雙高度基準**：扣除扶手梯／升降機並拆開樓梯段後，改用 **15m 滑動窗口** 計算代表性斜度，附一致性檢查避免單點噪音；清楚區分「**地面高程 (LiDAR)**」與「**起點行人層 (3D 網絡，含平台／天橋)**」。
- **精準搜尋去重**：按同門牌／近座標合併重複項目，過濾學校、巴士總站及無關 POI，屋苑與地址優先。
- **2 頁完整 A4 PDF 報告**：第 1 頁為摘要（地址、自選通勤目的地、全部紅旗、全部適合對象、8 層重點），第 2 頁為睇樓清單（全部項目）、十年後嘅你、官方工程摘要、動態排版公開數據來源及中英文免責聲明（零漏項、零疊字）。
- **實用小工具**：`localStorage` 按地址自動保存清單勾選狀態、買家視角濾鏡、一鍵複製問 AA 劇本＋Toast 提示、所有數據來源可點擊直達官方網頁。

## 啟動方式

需要 Python 3.10+：

```powershell
pip install -r requirements.txt
python server.py
```

打開瀏覽器前往 `http://127.0.0.1:8770`。

## 公開數據來源

- 香港地政總署 3D 行人網絡路線搜尋 API (`PedRoute` / CSDI) 與 LiDAR 地面高程 DTM
- 康文署 (LCSD) 公共康體場地名錄與食環署 (FEHD) 公眾街市 (`static/data/hk_official_facilities.json`)
- 土木工程拓展署 (CEDD) 主要工程、路政署道路／無障礙／隔音屏障工程、發展局未來公營房屋用地、渠務署改善工程 (`static/data/hk_planned_works.json`)
- 城規會法定大綱圖 (`TPB OZP_PLAN_CSDI`) 及規劃申請 (`APP_AMEND_CSDI` S12A/S16)
- CEDD 已登記人造斜坡名單（50m，含 `SLOPE_NO` 及維修責任）
- 屋宇署新落成樓宇佔用許可證 (`BDMD56`) 及民政處私人大廈業委會資料庫 (`OCOMM_INDEX`)
- 運輸署巴士／小巴路線及公眾停車場 API、港鐵 18 區八達通票價
- 教育局 (EDB) 小一校網界線、醫管局 (HA) 急症室實時輪候 API 及 OpenStreetMap（背景補充估算）

## 免責聲明 / Disclaimer

本報告只用公開數據，僅供教育及初步篩選參考，並非專業工程意見，亦不構成物業買賣、保險承保或按揭估價建議。

This report uses public open data only and is provided solely for educational and preliminary screening reference. It is not professional engineering advice and does not constitute property transaction, insurance underwriting, or mortgage valuation advice.
