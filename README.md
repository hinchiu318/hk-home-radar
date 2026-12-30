# 最宜居的地址 · 香港買樓盲點掃描器 (HK Home Blind-Spot Radar)

🌐 **線上版（GitHub Pages，免安裝即用）**：**https://hinchiu318.github.io/hk-home-radar/**

一個零收費牆、只用香港公開數據嘅買樓／睇樓盲點掃描工具——唔俾總分，只講人話，幫你快速睇清地產 App 唔會主動話你知嘅空間與工程維度。支援 **純瀏覽器靜態模式（GitHub Pages）** 及 **本地 Python Server 模式** 雙重運作。

## 主要功能（A–L）

- **紅旗一覽**：報告最頂直接列出由公開數據搵到嘅重點留意位（例如長命斜、高水浸風險、黑雨出入斷路、50m 私人維修斜坡、OZP `G/IC`／`CDA` 用途、高噪音／空氣壓力）；冇紅旗亦會老實寫冇。
- **適合邊種人**：唔俾「宜居分」，直接分開「較適合」同「唔太適合／要三思」俾買家對號入座。
- **兩個地址對比模式（A vs B）**：置頂 Sticky 對比條，並排比較兩個心水地址並列出客觀差異（唔計總分，由買家按自己家庭需要衡量），支援一鍵複製對比連結。
- **大型互動社區、OZP 與水浸地圖**：使用地政總署官方底圖（鎖定香港範圍及 `minZoom`，附「🎯 回到地址」重置掣），可開關 **200 年／50 年暴雨圖層**、**城規會法定 OZP 土地用途多邊形（附人話翻譯）**、**3D 步行路線**、**港鐵**、**運輸署公眾停車場／EV 充電及實時空位**、**圖書館／體育館**、**公園**、**街市／超市**、**幼稚園／托兒**、**診所／醫院**。
- **可分享深連結（Deep Link）**：搜尋後網址自動更新（`?lat=...&lng=...&name=...`），支援一鍵複製分享單份報告或雙盤對比連結。
- **通勤年成本 & 3D 真實行路痛苦指數（Walkin' HK）**：可切換 `返中環／金鐘／觀塘／尖沙咀` 計算每年通勤小時／日數與官方港鐵八達通年費估算；整合地政總署 **3D 行人網絡路線搜尋 API (`PedRoute`)**，繪製真實步行路線、有蓋／室內比例、扶手電梯／升降機／樓梯數目、無障礙路線（`travelMode=2`），扣除機械垂直代勞計算真實室外爬升（偏遠地區自動回退至 LiDAR 裸地估算）。
- **8 大分項報告（前半 1–5 日常感受 → 後半 6–8 專業差異化層）**：
  1. 交通層（含行路痛苦指數、巴士／小巴、停車場／EV）
  2. 生活配套層（300m 日常補給圈、街市／超市、公園、圖書館、體育館）
  3. 校網／家庭層（教育局官方小一校網＋18 區中學校網、幼稚園）
  4. 環境舒適層（24h 噪音／氣味源、機場航道走廊、日照與西斜估算）
  5. 樓宇同社區層（100m 建築密度、社區設施、30 年樓齡／強制驗樓官方自查指引）
  6. 打風黑雨實戰（水浸風險、地勢 mPD、出入斷路、CEDD 50m 註冊斜坡及坡費提示、IPCC AR6 2050/2100 情境＋明確 Basis）
  7. 醫療層（A&E Radar：醫管局實時急症室輪候、車程估算＋12 間私家醫院 24h 門診＋明確 Basis）
  8. 未來情境層（TPB 法定 OZP 200m 土地用途翻譯——風險提示非預測、公開基建計劃、保險／按揭提醒）
- **「十年後嘅你」反思卡**＋**5–8 條動態買家睇樓檢查清單**＋**純前端一頁 A4 PDF 下載**。

## 啟動方式

需要 Python 3.10+：

```powershell
pip install -r requirements.txt
python server.py
```

打開瀏覽器前往 `http://127.0.0.1:8770`。

### 可選本地公開數據快取

後端會以只讀方式讀取以下相鄰資料夾（如未有該資料夾會自動降級，唔會令伺服器崩潰）：
- `../hk-flood-3d/data`：LiDAR / 2D 暴雨模擬影像、潮位站及氣候情境 JSON、渠務署公開熱點與工程
- `../hk-commute-deck/.cache/hk_route_index.json`：運輸署巴士／專線小巴路線及港鐵官方八達通票價

## 公開數據來源

- 香港地政總署 3D 行人網絡路線搜尋 API (`PedRoute` / CSDI 3D Pedestrian Network / Walkin' HK)
- 香港地政總署 5m/35m LiDAR DTM (`Whole_HK_DTM_5m`) 及地理資訊地圖 API
- 城市規劃委員會法定分區計劃大綱圖 (`TPB OZP_PLAN_CSDI`) 公開 GIS（執行時自動快取至 `data/ozp_cache/`，已列入 `.gitignore`）
- 土木工程拓展署 (CEDD) 已登記人造斜坡名單（50m，CSDI）
- 香港運輸署巴士／小巴路線及公眾停車場資訊／空位 API (`data.gov.hk`)
- 渠務署公開沿岸低窪地點、改善工程及 `hk-flood-3d` 2D 暴雨模擬
- 教育局 (EDB) 小一入學統籌辦法校網界線 (CSDI) 及官方 18 區中學校網對應表
- 醫院管理局 (HA) 急症室實時輪候 Open Data (`aedwtdata2-tc.json`) 及私家醫院 24h 門診公開地址
- 政府地址查詢服務 (ALS) 及 OpenStreetMap Overpass API（估算項目均已清楚標明）

## 免責聲明 / Disclaimer

本報告只用公開數據，僅供教育及初步篩選參考，並非專業工程意見，亦不構成物業買賣、保險承保或按揭估價建議。

This report uses public open data only and is provided solely for educational and preliminary screening reference. It is not professional engineering advice and does not constitute property transaction, insurance underwriting, or mortgage valuation advice.
