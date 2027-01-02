# 最宜居的地址 · 香港買樓盲點掃描器 (HK Home Blind-Spot Radar)

🌐 **線上版（GitHub Pages，免安裝即用）**：**https://hinchiu318.github.io/hk-home-radar/**

一個零收費牆、只用香港公開數據嘅買樓／睇樓盲點掃描工具——唔俾總分，多用 Icon、精簡文字，一眼睇清重點。

> 註：水浸模擬圖層已暫停（現時公開水深模型對個別屋苑精度未夠穩定），集中提供高可信度官方公開數據。

## 主要功能（v7）

- **⚖️ A vs B 雙盤對比（主打功能）**：首頁直接切換「**單盤掃描**」或「**A vs B 雙盤對比**」，提供熱門樓盤一撳對決、單盤內「**⚖️ 搵個盤同佢比**」快速挑選，對比頁頂置 3 格差異卡（**10 年通勤差**、**紅旗數目**、**每年車費差**），手機自動轉上下卡片，零總分。
- **🏢 自訂我嘅公司通勤**：唔再只限固定區域，直接搜尋任何香港返工地址，用 **97 站官方港鐵八達通票價矩陣（含機鐵）** 計出每年通勤小時／日數同車費；可按需要展開「+ 同行者」。
- **🎓 校網與學校 Top 3 互動切換**：官方教育局小一／中學校網＋2,114 間官方幼稚園／小學／中學及 13 間大學院校，喺卡片內即時切換 **`幼稚園` / `小學` / `中學` / `大學`** 睇最近 3 間。
- **🏗️ 工程官網直連**：CEDD 主要工程（86/97 直連獨立 `index-id-*.html` 專頁）、路政署、渠務署項目於卡片標題及地圖 Popup 一撳直達項目官網。
- **Icon 優先、少字設計**：8 層卡片表面只留 Icon、短標題、一句重點同 4 個核心數據格；詳細解釋與數據基準摺疊於 `ⓘ 詳情與數據基準`。
- **兩份實用 PDF**：
  - **📄 睇樓紙 (PDF，2 頁 A4)**：第 1 頁 30 秒決策卡（Send 俾屋企人）；第 2 頁 **現場睇樓手寫記分表（6 大現場必驗項＋橫線備註欄）**＋全部問 AA 必問清單＋動態數據來源。
  - **📄 A vs B 決策紙 (PDF，1 頁 A4)**：並排中性差異表＋3 格差異＋紅旗／適合配對＋家庭拍板備忘欄。

## 啟動方式

```powershell
pip install -r requirements.txt
python server.py
```

前往 `http://127.0.0.1:8770`。

## 免責聲明 / Disclaimer

本報告只用公開數據，僅供教育及初步篩選參考，並非專業工程意見，亦不構成物業買賣、保險承保或按揭估價建議。

This report uses public open data only and is provided solely for educational and preliminary screening reference. It is not professional engineering advice and does not constitute property transaction, insurance underwriting, or mortgage valuation advice.
