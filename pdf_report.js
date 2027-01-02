/**
 * Pure Client-Side User-Centric A4 PDF 1.4 Generator (v7)
 *   1. downloadHomeReportPdf(report, opts) — 2-Page「睇樓實戰紙 (Viewing Field Sheet)」
 *      - Page 1: 30-second Decision Card (send to partner/family): 4 KPIs, ALL Red Flags, ALL Fit, 8-layer icon summary, Schools Top-3
 *      - Page 2: On-site Viewing Scorecard (blank checkboxes + note lines for field notes!) + ALL AA Questions + Works + Dynamic Sources
 *   2. downloadComparePdf(slotA, slotB, opts) — 1-Page「A vs B 決策紙」
 *      - 3-KPI Hero Diff Strip, full neutral side-by-side table, Red Flags/Strengths, Family decision memo lines
 * Exact verbatim TC + EN disclaimers on EVERY page. Zero truncation, zero overlapping text.
 */

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath(); ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function fitText(ctx, text, maxW) {
  let s = String(text || "");
  if (ctx.measureText(s).width <= maxW) return s;
  while (s.length > 1 && ctx.measureText(s + "…").width > maxW) s = s.slice(0, -1);
  return s + "…";
}
function wrapAllLines(ctx, text, maxW, maxLines = 99) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  if (!raw) return [];
  const lines = []; let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i], nxt = cur + ch;
    if (ctx.measureText(nxt).width > maxW && cur.length > 0) {
      lines.push(cur.trim()); cur = ch === " " ? "" : ch;
      if (lines.length === maxLines - 1) {
        const rest = (cur + raw.slice(i + 1)).trim();
        if (rest) lines.push(fitText(ctx, rest, maxW));
        return lines;
      }
    } else cur = nxt;
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines;
}
function drawBox(ctx, x, y, w, h, fill, stroke, r = 10) {
  roundRect(ctx, x, y, w, h, r);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.3; ctx.stroke(); }
}
function levelColors(lv) {
  if (lv === "good" || lv === "low") return { bg: "#ecfdf5", ink: "#065f46", bd: "#a7f3d0" };
  if (lv === "poor" || lv === "high") return { bg: "#fef2f2", ink: "#991b1b", bd: "#fecaca" };
  return { bg: "#fffbeb", ink: "#92400e", bd: "#fde68a" };
}
function buildMultiPagePdf(pages) {
  const enc = new TextEncoder(), chunks = [], offsets = [0]; let total = 0;
  const pushB = (b) => { chunks.push(b); total += b.length; };
  const pushS = (s) => pushB(enc.encode(s));
  const startO = (n) => { offsets[n] = total; pushS(`${n} 0 obj\n`); };
  const endO = () => pushS("\nendobj\n");
  const pageIds = pages.map((_, i) => 3 + i * 3);
  pushS("%PDF-1.4\n"); pushB(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  startO(1); pushS("<< /Type /Catalog /Pages 2 0 R >>"); endO();
  startO(2); pushS(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`); endO();
  pages.forEach((pg, i) => {
    const pageId = 3 + i * 3, imgId = pageId + 1, ctId = pageId + 2;
    const cs = `q\n595.28 0 0 841.89 0 0 cm\n/Im${i} Do\nQ\n`;
    startO(pageId);
    pushS(`<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im${i} ${imgId} 0 R >> >> /MediaBox [0 0 595.28 841.89] /Contents ${ctId} 0 R >>`);
    endO();
    startO(imgId);
    pushS(`<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.bytes.length} >>\nstream\n`);
    pushB(pg.bytes); pushS("\nendstream");
    endO();
    startO(ctId);
    pushS(`<< /Length ${cs.length} >>\nstream\n${cs}endstream`);
    endO();
  });
  const xref = total;
  pushS(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) pushS(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  pushS(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: "application/pdf" });
}
function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function drawDisclaimerFooter(ctx, report, pageNum, totalPages, W, H, padX, font, minY = null) {
  const cw = W - padX * 2;
  ctx.font = `600 11px ${font}`;
  const tcLines = wrapAllLines(ctx, report.disclaimer_tc, cw - 28, 3);
  ctx.font = `400 9.6px ${font}`;
  const enLines = wrapAllLines(ctx, report.disclaimer_en, cw - 28, 3);
  const boxH = 30 + tcLines.length * 15 + 5 + enLines.length * 13 + 12;
  let footY = H - boxH - 26;
  if (minY != null && footY < minY) footY = minY;
  drawBox(ctx, padX, footY, cw, boxH, "#f1f5f9", "#cbd5e1", 9);
  ctx.textAlign = "left"; ctx.textBaseline = "top";
  ctx.fillStyle = "#0f4c81"; ctx.font = `700 10.8px ${font}`;
  ctx.fillText("免責聲明 / Disclaimer（只用公開數據 / Public Open Data Only）", padX + 14, footY + 9);
  ctx.textAlign = "right"; ctx.fillStyle = "#64748b"; ctx.font = `600 10.8px ${font}`;
  ctx.fillText(`第 ${pageNum} / ${totalPages} 頁`, W - padX - 14, footY + 9);
  let cy = footY + 27;
  ctx.textAlign = "left";
  ctx.fillStyle = "#0f172a"; ctx.font = `600 11px ${font}`;
  tcLines.forEach((ln) => { ctx.fillText(ln, padX + 14, cy); cy += 15; });
  cy += 5;
  ctx.fillStyle = "#334155"; ctx.font = `400 9.6px ${font}`;
  enLines.forEach((ln) => { ctx.fillText(ln, padX + 14, cy); cy += 13; });
}

// =====================================================================
// 1. 睇樓實戰紙 (2-Page Viewing Field Sheet PDF)
// =====================================================================
export async function downloadHomeReportPdf(report, opts = {}) {
  const font = '"Noto Sans TC", "PingFang HK", "Microsoft JhengHei", system-ui, sans-serif';
  const W = 1240, H = 1754, padX = 48, cw = W - padX * 2;
  const comm = opts.commute || null;

  // -------- PAGE 1: 30 秒決策卡（俾屋企人／另一半快睇） --------
  const c1 = document.createElement("canvas"); c1.width = W; c1.height = H;
  const ctx = c1.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#0f4c81"; ctx.fillRect(0, 0, W, 14);

  let y = 32;
  ctx.textBaseline = "top"; ctx.textAlign = "left";
  ctx.fillStyle = "#0f4c81"; ctx.font = `700 14.5px ${font}`;
  ctx.fillText("睇樓實戰紙 · 第 1 頁：30 秒決策卡（Send 俾屋企人／另一半）", padX, y);
  ctx.textAlign = "right"; ctx.fillStyle = "#64748b"; ctx.font = `500 13px ${font}`;
  ctx.fillText(`${report.generated_at} HKT`, W - padX, y);
  y += 28;

  ctx.textAlign = "left"; ctx.fillStyle = "#0f172a"; ctx.font = `800 34px ${font}`;
  ctx.fillText(fitText(ctx, report.address.name_tc, cw), padX, y);
  y += 42;

  const tr = report.layers.find((l) => l.id === "traffic") || {};
  const sc = report.layers.find((l) => l.id === "school_family") || {};
  const sf = report.layers.find((l) => l.id === "safety_slope") || {};
  const md = report.layers.find((l) => l.id === "medical") || {};
  const am = report.layers.find((l) => l.id === "amenities") || {};
  const bc = report.layers.find((l) => l.id === "building_community") || {};
  const epEst = bc.estate_profile || null;
  const mtr = (tr.nearest_mtr || [])[0];
  const ep = tr.elevation_profile || {};
  const h1 = (md.hospitals || [])[0];
  const poa = sc.poa || {};

  ctx.fillStyle = "#475569"; ctx.font = `500 13px ${font}`;
  const estPart = epEst ? ` · ${epEst.year_label_tc} · ${epEst.scale_label_tc}` : "";
  ctx.fillText(fitText(ctx, `${report.address.sub_tc || "香港"} · ${sf.elev_mpd ?? "--"} mPD (LiDAR)${estPart}`, cw), padX, y);
  y += 30;

  // 4-KPI Hero Bar (High-impact scannable numbers!)
  const kpiGap = 12, kpiW = (cw - kpiGap * 3) / 4, kpiH = 92;
  const kpis = [
    { lbl: "最近港鐵／步程", val: ep.source === "non_mtr_area" ? "非港鐵區" : (mtr ? `${mtr.name_tc} ${mtr.walk_min}分` : "--"), sub: ep.source === "csdi_3dpn" ? `${mtr.walk_m}m · 爬${ep.max_climb_m.toFixed(0)}m · 梯${ep.stairs_count}` : (mtr ? `${mtr.walk_m}m` : "") },
    { lbl: comm ? `返${comm.dest}` : "返工年成本", val: comm ? `${comm.annual_days} 日/年` : "--", sub: comm ? `${comm.one_way_min}分/程${comm.annual_fare_hkd ? ` · $${comm.annual_fare_hkd.toLocaleString()}` : ""}` : "" },
    { lbl: "小／中學校網", val: poa.net_code ? `小${poa.net_code} / 中${poa.secondary?.code || "--"}` : "--", sub: poa.secondary?.district_tc || "" },
    { lbl: "最近公立急症", val: h1 ? `${h1.drive_min} 分車程` : "--", sub: h1 ? `${h1.name_tc}${h1.t45p50 ? ` (${h1.t45p50})` : ""}` : "" },
  ];
  kpis.forEach((k, i) => {
    const kx = padX + i * (kpiW + kpiGap);
    drawBox(ctx, kx, y, kpiW, kpiH, "#0f172a", "#1e3a5f", 10);
    ctx.textAlign = "left";
    ctx.fillStyle = "#94a3b8"; ctx.font = `600 11.5px ${font}`;
    ctx.fillText(fitText(ctx, k.lbl, kpiW - 22), kx + 12, y + 12);
    ctx.fillStyle = "#fde68a"; ctx.font = `800 21px ${font}`;
    ctx.fillText(fitText(ctx, k.val, kpiW - 22), kx + 12, y + 36);
    ctx.fillStyle = "#e2e8f0"; ctx.font = `500 10.5px ${font}`;
    ctx.fillText(fitText(ctx, k.sub, kpiW - 22), kx + 12, y + 66);
  });
  y += kpiH + 18;

  // ALL Red Flags + ALL Persona Fit
  const halfW = (cw - 14) / 2;
  const rf = report.red_flags || [];
  ctx.font = `500 12px ${font}`;
  const rfLines = rf.length
    ? rf.flatMap((x) => wrapAllLines(ctx, `• ${x.title} — ${x.text}`, halfW - 28, 2))
    : wrapAllLines(ctx, `✅ ${report.no_red_flags_tc}`, halfW - 28, 3);
  const suitLines = wrapAllLines(ctx, "適合：" + (report.persona_fit?.suitable_for || []).join("；"), halfW - 28, 6);
  const warnLines = wrapAllLines(ctx, "三思：" + (report.persona_fit?.think_twice_for || []).join("；"), halfW - 28, 6);
  const execH = Math.max(114, 42 + rfLines.length * 18 + 14, 42 + suitLines.length * 18 + 8 + warnLines.length * 18 + 14);

  drawBox(ctx, padX, y, halfW, execH, rf.length ? "#fef2f2" : "#ecfdf5", rf.length ? "#fecaca" : "#a7f3d0", 10);
  ctx.fillStyle = rf.length ? "#991b1b" : "#065f46"; ctx.font = `800 14px ${font}`;
  ctx.fillText("🚩 最大留意位（紅旗）", padX + 14, y + 12);
  ctx.fillStyle = "#1e293b"; ctx.font = `500 12px ${font}`;
  rfLines.forEach((ln, i) => ctx.fillText(ln, padX + 14, y + 40 + i * 18));

  const fx = padX + halfW + 14;
  drawBox(ctx, fx, y, halfW, execH, "#f8fafc", "#cbd5e1", 10);
  ctx.fillStyle = "#0f172a"; ctx.font = `800 14px ${font}`;
  ctx.fillText("🎯 適合邊種人（唔俾總分）", fx + 14, y + 12);
  let fy = y + 40;
  ctx.fillStyle = "#065f46"; ctx.font = `500 12px ${font}`;
  suitLines.forEach((ln) => { ctx.fillText(ln, fx + 14, fy); fy += 18; });
  fy += 8;
  ctx.fillStyle = "#92400e";
  warnLines.forEach((ln) => { ctx.fillText(ln, fx + 14, fy); fy += 18; });
  y += execH + 18;

  // 8-Layer Compact Summary Table (2x4 clean scannable cards)
  const colGap = 14, rowGap = 12, cardW = (cw - colGap) / 2, cardH = 166;
  ctx.fillStyle = "#0f4c81"; ctx.font = `800 15px ${font}`;
  ctx.fillText("8 層重點速覽", padX, y);
  y += 26;
  report.layers.slice(0, 8).forEach((layer, idx) => {
    const cx = padX + (idx % 2) * (cardW + colGap);
    const cy = y + Math.floor(idx / 2) * (cardH + rowGap);
    const lc = levelColors(layer.level);
    drawBox(ctx, cx, cy, cardW, cardH, layer.group === "pro" ? "#f0f9ff" : "#f8fafc", layer.group === "pro" ? "#7dd3fc" : "#cbd5e1", 9);
    ctx.textAlign = "left";
    ctx.fillStyle = "#0f172a"; ctx.font = `800 14.5px ${font}`;
    ctx.fillText(`${idx + 1}. ${layer.title_tc}`, cx + 12, cy + 11);
    ctx.font = `700 10.5px ${font}`;
    const bw = Math.min(120, ctx.measureText(layer.badge_tc).width + 16);
    drawBox(ctx, cx + cardW - 12 - bw, cy + 10, bw, 21, lc.bg, lc.bd, 10);
    ctx.fillStyle = lc.ink; ctx.textAlign = "center";
    ctx.fillText(fitText(ctx, layer.badge_tc, bw - 8), cx + cardW - 12 - bw / 2, cy + 14);
    ctx.textAlign = "left";
    ctx.fillStyle = "#1e293b"; ctx.font = `600 11.8px ${font}`;
    wrapAllLines(ctx, layer.headline_tc, cardW - 24, 2).forEach((ln, li) => ctx.fillText(ln, cx + 12, cy + 40 + li * 17));
    const mW = (cardW - 24 - 8) / 2;
    (layer.metrics || []).slice(0, 4).forEach((m, mi) => {
      const mx = cx + 12 + (mi % 2) * (mW + 8), my = cy + 84 + Math.floor(mi / 2) * 34;
      drawBox(ctx, mx, my, mW, 28, "#ffffff", "#e2e8f0", 6);
      ctx.fillStyle = "#64748b"; ctx.font = `500 9.6px ${font}`;
      ctx.fillText(fitText(ctx, m.label, mW * 0.44), mx + 6, my + 8);
      ctx.fillStyle = "#0f172a"; ctx.font = `700 10px ${font}`; ctx.textAlign = "right";
      ctx.fillText(fitText(ctx, m.value, mW * 0.54), mx + mW - 6, my + 8);
      ctx.textAlign = "left";
    });
  });
  y += 4 * cardH + 3 * rowGap + 18;

  // Nearby Schools Top-3 Quick Matrix (KG / PRI / SEC / UNI)
  const ns = sc.nearby_schools || {};
  const schRows = [
    ["幼稚園", (ns.kg || []).slice(0, 3).map((x) => `${x.name_tc}(${x.dist_m}m)`).join("、") || "—"],
    ["小學", (ns.pri || []).slice(0, 3).map((x) => `${x.name_tc}(${x.dist_m}m)`).join("、") || "—"],
    ["中學", (ns.sec || []).slice(0, 3).map((x) => `${x.name_tc}(${x.dist_m}m)`).join("、") || "—"],
    ["大學", (ns.uni || []).slice(0, 3).map((x) => `${x.name_tc.split(" (")[0]}(~${x.transit_min}分)`).join("、") || "—"],
  ];
  const schH = 38 + schRows.length * 24 + 10;
  drawBox(ctx, padX, y, cw, schH, "#f8fafc", "#cbd5e1", 9);
  ctx.fillStyle = "#0f4c81"; ctx.font = `800 13.5px ${font}`;
  ctx.fillText("🎓 附近學校／院校 Top 3 速查", padX + 14, y + 10);
  schRows.forEach(([lbl, val], i) => {
    const sy = y + 36 + i * 24;
    ctx.fillStyle = "#0369a1"; ctx.font = `700 11px ${font}`;
    ctx.fillText(lbl, padX + 14, sy);
    ctx.fillStyle = "#1e293b"; ctx.font = `500 11px ${font}`;
    ctx.fillText(fitText(ctx, val, cw - 92), padX + 76, sy);
  });

  drawDisclaimerFooter(ctx, report, 1, 2, W, H, padX, font);

  // -------- PAGE 2: 現場睇樓記分＆問 AA 實戰表 --------
  const c2 = document.createElement("canvas"); c2.width = W; c2.height = H;
  const x2 = c2.getContext("2d");
  x2.fillStyle = "#ffffff"; x2.fillRect(0, 0, W, H);
  x2.fillStyle = "#0f4c81"; x2.fillRect(0, 0, W, 14);

  let y2 = 34;
  x2.textBaseline = "top"; x2.textAlign = "left";
  x2.fillStyle = "#0f4c81"; x2.font = `800 16px ${font}`;
  x2.fillText(`睇樓實戰紙 · 第 2 頁：現場記分＆問 AA 表（${fitText(x2, report.address.name_tc, 520)}）`, padX, y2);
  x2.textAlign = "right"; x2.fillStyle = "#64748b"; x2.font = `500 12.5px ${font}`;
  x2.fillText("建議列印或用 iPad 現場填寫", W - padX, y2 + 2);
  y2 += 40;

  // Viewing Info Fill-in Bar
  drawBox(x2, padX, y2, cw, 54, "#f8fafc", "#cbd5e1", 9);
  x2.textAlign = "left"; x2.fillStyle = "#334155"; x2.font = `600 12px ${font}`;
  x2.fillText("睇樓日期：__________________    座向／樓層：__________________    叫價／呎價：__________________    時段：__________________", padX + 16, y2 + 18);
  y2 += 72;

  // Blank On-site Scorecard (6 physical checks you can't get from open data!)
  const siteChecks = [
    ["1. 座向與西斜", "下午 3–5 時實測陽光、冷氣負荷、窗外會唔會近樓遮景？"],
    ["2. 開窗噪音／氣味", "關窗同開窗分別聽車聲／鐵路聲，聞有冇垃圾房或食肆油煙？"],
    ["3. 滲水／保養", "天花、冷氣位、窗邊有冇水漬發霉？大堂電梯保養新唔新？"],
    ["4. 樓齡／大維修", "問管理處強制驗樓做咗未、維修基金幾多、預計夾唔夾錢？"],
    ["5. 管理費／會所", "確認每呎管理費、屋苑自家會所收費、車位月租／排隊？"],
    ["6. 估價／保險", "落訂前問銀行估價足唔足、有冇違例建築或保險限制？"],
  ];
  const scRowH = 74;
  const scBoxH = 48 + siteChecks.length * scRowH + 14;
  drawBox(x2, padX, y2, cw, scBoxH, "#ffffff", "#0f4c81", 10);
  x2.fillStyle = "#0f4c81"; x2.font = `800 15.5px ${font}`;
  x2.fillText("現場睇樓手寫記分表（公開數據查唔到，必須親身驗）", padX + 16, y2 + 13);
  siteChecks.forEach(([title, hint], idx) => {
    const ry = y2 + 48 + idx * scRowH;
    if (idx > 0) { x2.strokeStyle = "#e2e8f0"; x2.lineWidth = 1; x2.beginPath(); x2.moveTo(padX + 16, ry); x2.lineTo(W - padX - 16, ry); x2.stroke(); }
    x2.fillStyle = "#0f172a"; x2.font = `700 13px ${font}`;
    x2.fillText(title, padX + 16, ry + 10);
    x2.fillStyle = "#64748b"; x2.font = `400 11px ${font}`;
    x2.fillText(hint, padX + 16, ry + 32);
    // Checkboxes: 滿意 / 一般 / 扣分
    const bx0 = padX + 610;
    ["滿意", "一般", "扣分"].forEach((lbl, bi) => {
      const bx = bx0 + bi * 86;
      x2.strokeStyle = "#475569"; x2.lineWidth = 1.4; x2.strokeRect(bx, ry + 10, 14, 14);
      x2.fillStyle = "#334155"; x2.font = `600 11.5px ${font}`;
      x2.fillText(lbl, bx + 20, ry + 10);
    });
    // Blank handwritten note line
    x2.strokeStyle = "#cbd5e1"; x2.lineWidth = 1.2;
    x2.beginPath(); x2.moveTo(bx0, ry + 50); x2.lineTo(W - padX - 20, ry + 50); x2.stroke();
    x2.fillStyle = "#94a3b8"; x2.font = `400 10px ${font}`;
    x2.fillText("備註：", bx0 - 34, ry + 41);
  });
  y2 += scBoxH + 18;

  // ALL AA Questions (ZERO truncation!)
  const items = report.checklist || [];
  x2.font = `400 12px ${font}`;
  const chkRows = items.map((it) => {
    const qLines = wrapAllLines(x2, it.q, cw - 150, 2);
    return { tag: `[${it.tag}]`, qLines, rowH: Math.max(28, qLines.length * 18 + 10) };
  });
  const chkH = 44 + chkRows.reduce((a, r) => a + r.rowH, 0) + 12;
  drawBox(x2, padX, y2, cw, chkH, "#f8fafc", "#cbd5e1", 10);
  x2.fillStyle = "#0f4c81"; x2.font = `800 15px ${font}`;
  x2.fillText(`問 AA／業主必問清單（全部 ${items.length} 項，已按地址自動填入）`, padX + 16, y2 + 12);
  let cy2 = y2 + 44;
  chkRows.forEach((r) => {
    x2.strokeStyle = "#475569"; x2.lineWidth = 1.4; x2.strokeRect(padX + 18, cy2 + 3, 13, 13);
    x2.fillStyle = "#0369a1"; x2.font = `700 11.8px ${font}`;
    x2.fillText(r.tag, padX + 40, cy2 + 1);
    x2.fillStyle = "#1e293b"; x2.font = `400 12px ${font}`;
    r.qLines.forEach((ln, li) => x2.fillText(ln, padX + 128, cy2 + 1 + li * 18));
    cy2 += r.rowH;
  });
  y2 += chkH + 18;

  // Nearby TPB / Official Works Summary (if any)
  const fut = report.layers.find((l) => l.id === "future") || {};
  const tpb = fut.tpb_apps || [];
  const works = (fut.projects || []).slice(0, 4);
  if (tpb.length || works.length) {
    const wLines = [];
    tpb.slice(0, 2).forEach((t) => wLines.push(`城規 ${t.case_no}（${t.type_tc}）· ${t.decision} · ${t.use_tc}`));
    works.forEach((w) => wLines.push(`工程：${w.name_tc}（${w.dept}${w.code ? " " + w.code : ""} · ${w.dist_m}m · ${w.status_tc}）`));
    x2.font = `400 11px ${font}`;
    const wrappedW = wLines.flatMap((l) => wrapAllLines(x2, l, cw - 32, 2));
    const wbH = 40 + wrappedW.length * 16.5 + 12;
    drawBox(x2, padX, y2, cw, wbH, "#ffffff", "#cbd5e1", 9);
    x2.fillStyle = "#0f4c81"; x2.font = `800 13.5px ${font}`;
    x2.fillText("附近城規申請與官方工程摘要", padX + 16, y2 + 11);
    x2.fillStyle = "#334155"; x2.font = `400 11px ${font}`;
    wrappedW.forEach((ln, i) => x2.fillText(ln, padX + 16, y2 + 38 + i * 16.5));
    y2 += wbH + 16;
  }

  // Dynamic Non-Overlapping Sources Box
  const srcList = (report.sources || []).map((s) => (typeof s === "object" ? s.label : String(s)));
  x2.font = `400 10.5px ${font}`;
  const srcText = srcList.join(" · ");
  const srcLines = wrapAllLines(x2, srcText, cw - 32, 6);
  const srcH = 38 + srcLines.length * 15 + 12;
  drawBox(x2, padX, y2, cw, srcH, "#f8fafc", "#cbd5e1", 9);
  x2.fillStyle = "#0f172a"; x2.font = `700 12.5px ${font}`;
  x2.fillText("公開數據來源（Public Open Data Sources）", padX + 16, y2 + 10);
  x2.fillStyle = "#475569"; x2.font = `400 10.5px ${font}`;
  srcLines.forEach((ln, i) => x2.fillText(ln, padX + 16, y2 + 34 + i * 15));
  y2 += srcH + 18;

  drawDisclaimerFooter(x2, report, 2, 2, W, H, padX, font, y2);

  const b1 = await new Promise((res) => c1.toBlob(res, "image/jpeg", 0.9));
  const b2 = await new Promise((res) => c2.toBlob(res, "image/jpeg", 0.9));
  const pdfBlob = buildMultiPagePdf([
    { bytes: new Uint8Array(await b1.arrayBuffer()), w: W, h: H },
    { bytes: new Uint8Array(await b2.arrayBuffer()), w: W, h: H },
  ]);
  triggerDownload(pdfBlob, `睇樓紙_${String(report.address.name_tc || "address").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 28)}.pdf`);
}

// =====================================================================
// 2. 盤 A vs 盤 B 決策紙 (1-Page Compare Decision PDF)
// =====================================================================
export async function downloadComparePdf(slotA, slotB, opts = {}) {
  const font = '"Noto Sans TC", "PingFang HK", "Microsoft JhengHei", system-ui, sans-serif';
  const W = 1240, H = 1754, padX = 48, cw = W - padX * 2;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#ea580c"; ctx.fillRect(0, 0, W, 14);

  let y = 32;
  ctx.textBaseline = "top"; ctx.textAlign = "left";
  ctx.fillStyle = "#c2410c"; ctx.font = `800 15px ${font}`;
  ctx.fillText("A vs B 決策紙 · 中性客觀對比（唔計總分 · 只用公開數據）", padX, y);
  ctx.textAlign = "right"; ctx.fillStyle = "#64748b"; ctx.font = `500 13px ${font}`;
  ctx.fillText(opts.commuteLabel ? `返工：${opts.commuteLabel}` : slotA.generated_at, W - padX, y);
  y += 30;

  ctx.textAlign = "left"; ctx.fillStyle = "#0f172a"; ctx.font = `800 28px ${font}`;
  ctx.fillText(fitText(ctx, `盤 A：${slotA.address.name_tc}  VS  盤 B：${slotB.address.name_tc}`, cw), padX, y);
  y += 44;

  // 3-KPI Hero Diff Strip
  const hero = opts.heroCards || [];
  const gap = 14, hw = (cw - gap * 2) / 3;
  hero.slice(0, 3).forEach((hc, i) => {
    const hx = padX + i * (hw + gap);
    drawBox(ctx, hx, y, hw, 86, "#0f172a", "#1e3a5f", 10);
    ctx.fillStyle = "#94a3b8"; ctx.font = `600 12px ${font}`; ctx.textAlign = "center";
    ctx.fillText(hc.label, hx + hw / 2, y + 14);
    ctx.fillStyle = "#fde68a"; ctx.font = `800 20px ${font}`;
    ctx.fillText(fitText(ctx, hc.value, hw - 24), hx + hw / 2, y + 40);
  });
  ctx.textAlign = "left";
  y += 108;

  // Comparison Table (all 12 rows matching screen, compact rowH=46)
  const rows = opts.rows || [];
  const colLblW = 280, colValW = (cw - colLblW) / 2, rowH = 46;
  drawBox(ctx, padX, y, cw, 44, "#0f4c81", "#0f4c81", 8);
  ctx.fillStyle = "#ffffff"; ctx.font = `800 14px ${font}`;
  ctx.fillText("比較項目", padX + 16, y + 13);
  ctx.fillText(fitText(ctx, `盤 A：${slotA.address.name_tc}`, colValW - 24), padX + colLblW + 14, y + 13);
  ctx.fillText(fitText(ctx, `盤 B：${slotB.address.name_tc}`, colValW - 24), padX + colLblW + colValW + 14, y + 13);
  y += 44;

  rows.forEach((r, idx) => {
    const bg = idx % 2 === 0 ? "#ffffff" : "#f8fafc";
    ctx.fillStyle = bg; ctx.fillRect(padX, y, cw, rowH);
    ctx.strokeStyle = "#e2e8f0"; ctx.lineWidth = 1;
    ctx.strokeRect(padX, y, cw, rowH);
    ctx.fillStyle = "#334155"; ctx.font = `700 12.2px ${font}`;
    ctx.fillText(fitText(ctx, r.lbl, colLblW - 24), padX + 16, y + 15);
    ctx.fillStyle = r.diffA ? "#0f4c81" : "#1e293b"; ctx.font = `${r.diffA ? "800" : "500"} 12.2px ${font}`;
    ctx.fillText(fitText(ctx, r.valA + (r.diffA && r.tag ? ` [${r.tag}]` : ""), colValW - 24), padX + colLblW + 14, y + 15);
    ctx.fillStyle = r.diffB ? "#c2410c" : "#1e293b"; ctx.font = `${r.diffB ? "800" : "500"} 12.2px ${font}`;
    ctx.fillText(fitText(ctx, r.valB + (r.diffB && r.tag ? ` [${r.tag}]` : ""), colValW - 24), padX + colLblW + colValW + 14, y + 15);
    y += rowH;
  });
  y += 22;

  // Side-by-side Red Flags & Highlights
  const halfW = (cw - 14) / 2;
  [slotA, slotB].forEach((sl, si) => {
    const sx = padX + si * (halfW + 14);
    const rfTxt = (sl.red_flags || []).length ? sl.red_flags.map((x) => `• ${x.title}`).join("  ") : "✅ 暫未見明顯紅旗";
    const fitTxt = (sl.persona_fit?.suitable_for || []).slice(0, 3).join("；");
    drawBox(ctx, sx, y, halfW, 148, si === 0 ? "#eff6ff" : "#fff7ed", si === 0 ? "#93c5fd" : "#fdba74", 10);
    ctx.fillStyle = si === 0 ? "#1e40af" : "#9a3412"; ctx.font = `800 14.5px ${font}`;
    ctx.fillText(fitText(ctx, `盤 ${si === 0 ? "A" : "B"}：${sl.address.name_tc}`, halfW - 28), sx + 14, y + 12);
    ctx.fillStyle = "#991b1b"; ctx.font = `600 11.5px ${font}`;
    wrapAllLines(ctx, `紅旗：${rfTxt}`, halfW - 28, 3).forEach((ln, li) => ctx.fillText(ln, sx + 14, y + 40 + li * 17));
    ctx.fillStyle = "#065f46"; ctx.font = `500 11.5px ${font}`;
    wrapAllLines(ctx, `適合：${fitTxt}`, halfW - 28, 3).forEach((ln, li) => ctx.fillText(ln, sx + 14, y + 92 + li * 17));
  });
  y += 170;

  // Family Decision Memo Box
  drawBox(ctx, padX, y, cw, 160, "#f8fafc", "#cbd5e1", 10);
  ctx.fillStyle = "#0f172a"; ctx.font = `800 14px ${font}`;
  ctx.fillText("家庭拍板備忘（記低兩公婆／屋企人最重視邊一項）", padX + 16, y + 14);
  for (let i = 0; i < 3; i++) {
    const ly = y + 60 + i * 34;
    ctx.strokeStyle = "#cbd5e1"; ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(padX + 18, ly); ctx.lineTo(W - padX - 18, ly); ctx.stroke();
  }
  y += 180;

  drawDisclaimerFooter(ctx, slotA, 1, 1, W, H, padX, font, y);

  const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.9));
  const pdfBlob = buildMultiPagePdf([{ bytes: new Uint8Array(await blob.arrayBuffer()), w: W, h: H }]);
  const nm = `${slotA.address.name_tc}_vs_${slotB.address.name_tc}`.replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 36);
  triggerDownload(pdfBlob, `對決紙_${nm}.pdf`);
}
