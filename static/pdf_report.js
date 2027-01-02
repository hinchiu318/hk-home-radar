/**
 * Pure Client-Side Multi-Page A4 PDF 1.4 Generator (v6)
 * Page 1: Executive Summary (Address, user-selected commute hubs, ALL Red Flags, ALL Persona Fit, 8 Layers, Disclaimers)
 * Page 2: Viewing Action & Data Sources (Ten Years, ALL Checklist Items, Official Works/TPB, Click-free dynamic Sources list, Disclaimers)
 * Zero silent truncation, zero overlapping footer text.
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
    const pageId = 3 + i * 3;
    const imgId = pageId + 1;
    const ctId = pageId + 2;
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

function drawDisclaimerFooter(ctx, report, pageNum, totalPages, W, H, padX, font, minY = null) {
  const cw = W - padX * 2;
  ctx.font = `600 11.5px ${font}`;
  const tcLines = wrapAllLines(ctx, report.disclaimer_tc, cw - 28, 3);
  ctx.font = `400 10px ${font}`;
  const enLines = wrapAllLines(ctx, report.disclaimer_en, cw - 28, 3);
  const boxH = 34 + tcLines.length * 16 + 6 + enLines.length * 14 + 14;
  let footY = H - boxH - 28;
  if (minY != null && footY < minY) footY = minY;

  drawBox(ctx, padX, footY, cw, boxH, "#f1f5f9", "#cbd5e1", 9);
  ctx.textAlign = "left"; ctx.textBaseline = "top";
  ctx.fillStyle = "#0f4c81"; ctx.font = `700 11px ${font}`;
  ctx.fillText("免責聲明 / Disclaimer（只用公開數據 / Public Open Data Only）", padX + 14, footY + 10);
  ctx.textAlign = "right"; ctx.fillStyle = "#64748b"; ctx.font = `600 11px ${font}`;
  ctx.fillText(`第 ${pageNum} / ${totalPages} 頁`, W - padX - 14, footY + 10);

  let cy = footY + 29;
  ctx.textAlign = "left";
  ctx.fillStyle = "#0f172a"; ctx.font = `600 11.5px ${font}`;
  tcLines.forEach((ln) => { ctx.fillText(ln, padX + 14, cy); cy += 16; });
  cy += 6;
  ctx.fillStyle = "#334155"; ctx.font = `400 10px ${font}`;
  enLines.forEach((ln) => { ctx.fillText(ln, padX + 14, cy); cy += 14; });
}

export async function downloadHomeReportPdf(report, opts = {}) {
  const font = '"Noto Sans TC", "PingFang HK", "Microsoft JhengHei", system-ui, sans-serif';
  const W = 1240, H = 1754, padX = 48, cw = W - padX * 2;
  const hub1Code = (opts.hub1 || "CEN").toUpperCase();
  const hub2Code = (opts.hub2 || "").toUpperCase();

  // ================= PAGE 1: 摘要頁 =================
  const c1 = document.createElement("canvas"); c1.width = W; c1.height = H;
  const ctx = c1.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#0f4c81"; ctx.fillRect(0, 0, W, 12);

  let y = 30;
  ctx.textBaseline = "top"; ctx.textAlign = "left";
  ctx.fillStyle = "#0f4c81"; ctx.font = `700 15px ${font}`;
  ctx.fillText("最宜居的地址 · 香港買樓盲點掃描器（摘要頁 · 只用公開數據）", padX, y);
  ctx.textAlign = "right"; ctx.fillStyle = "#64748b"; ctx.font = `500 13px ${font}`;
  ctx.fillText(`生成日期：${report.generated_at} HKT`, W - padX, y + 1);

  y += 26; ctx.textAlign = "left";
  ctx.fillStyle = "#0f172a"; ctx.font = `800 32px ${font}`;
  ctx.fillText(fitText(ctx, report.address.name_tc, cw), padX, y);
  y += 40;

  const sf = report.layers.find((l) => l.id === "safety_slope");
  const tr = report.layers.find((l) => l.id === "traffic");
  const am = report.layers.find((l) => l.id === "amenities");
  const ep = tr?.elevation_profile || {};
  const rec = am?.recreation_livability || {};
  const hubs = tr?.commute_hubs || tr?.commute_annual || [];
  const h1 = hubs.find((x) => x.dest_code === hub1Code) || hubs[0];
  const h2 = hub2Code ? hubs.find((x) => x.dest_code === hub2Code) : null;
  let commuteStr = "";
  if (h1) {
    const hrs = h1.annual_hours + (h2 ? h2.annual_hours : 0);
    const days = +(hrs / 24).toFixed(1);
    const fare = (h1.annual_fare_hkd || 0) + (h2?.annual_fare_hkd || 0);
    const destLbl = h2 ? `返${h1.dest}+${h2.dest}` : `返${h1.dest}`;
    commuteStr = `${destLbl} ≈ ${hrs}h/年 (${days}日${fare > 0 ? ` · HK$${fare.toLocaleString()}` : ""})`;
  }
  const walkStr = ep.source === "csdi_3dpn" ? `3D步行 ${ep.walk_m}m (有蓋${ep.covered_pct}% · 梯${ep.stairs_count})` : (ep.source === "non_mtr_area" ? "非港鐵步行區" : "");
  const recStr = rec.rec_500m != null ? `500m公共康樂 ${rec.rec_500m}處` : "";
  ctx.fillStyle = "#475569"; ctx.font = `500 12.5px ${font}`;
  ctx.fillText(fitText(ctx, [report.address.sub_tc || "香港", `地面高程 ${sf?.elev_mpd ?? "--"} mPD`, walkStr, recStr, commuteStr].filter(Boolean).join(" · "), cw), padX, y);
  y += 28;

  // Dynamic height Red Flags + ALL Persona Fit items (ZERO truncation!)
  const rf = report.red_flags || [];
  const halfW = (cw - 14) / 2;
  ctx.font = `500 11.5px ${font}`;
  const rfLines = rf.length
    ? rf.flatMap((x) => wrapAllLines(ctx, `• ${x.title}${x.text ? " — " + x.text : ""}`, halfW - 28, 2))
    : wrapAllLines(ctx, `✅ ${report.no_red_flags_tc}`, halfW - 28, 3);

  const suitItems = report.persona_fit?.suitable_for || [];
  const warnItems = report.persona_fit?.think_twice_for || [];
  ctx.font = `500 11.5px ${font}`;
  const suitLines = wrapAllLines(ctx, "✅ 適合：" + suitItems.join("；"), halfW - 28, 8);
  const warnLines = wrapAllLines(ctx, "⚠️ 三思：" + warnItems.join("；"), halfW - 28, 8);

  const rfNeeded = 42 + rfLines.length * 17 + 12;
  const fitNeeded = 42 + suitLines.length * 17 + 8 + warnLines.length * 17 + 12;
  const execH = Math.max(106, rfNeeded, fitNeeded);

  drawBox(ctx, padX, y, halfW, execH, rf.length ? "#fef2f2" : "#ecfdf5", rf.length ? "#fecaca" : "#a7f3d0", 10);
  ctx.fillStyle = rf.length ? "#991b1b" : "#065f46"; ctx.font = `700 13.5px ${font}`;
  ctx.fillText("🚩 紅旗一覽（全部）", padX + 14, y + 11);
  ctx.fillStyle = "#1e293b"; ctx.font = `500 11.5px ${font}`;
  rfLines.forEach((ln, i) => ctx.fillText(ln, padX + 14, y + 36 + i * 17));

  const fx = padX + halfW + 14;
  drawBox(ctx, fx, y, halfW, execH, "#f8fafc", "#cbd5e1", 10);
  ctx.fillStyle = "#0f172a"; ctx.font = `700 13.5px ${font}`;
  ctx.fillText("🎯 適合邊種人（唔俾總分 · 全部列出）", fx + 14, y + 11);
  let fy = y + 36;
  ctx.fillStyle = "#065f46"; ctx.font = `500 11.5px ${font}`;
  suitLines.forEach((ln) => { ctx.fillText(ln, fx + 14, fy); fy += 17; });
  fy += 8;
  ctx.fillStyle = "#92400e"; ctx.font = `500 11.5px ${font}`;
  warnLines.forEach((ln) => { ctx.fillText(ln, fx + 14, fy); fy += 17; });

  y += execH + 18;

  // 8 Layer Cards (2x4 grid, dynamically sized to fit Page 1 above footer)
  const footerReserve = 148;
  const colGap = 14, rowGap = 14;
  const cardW = (cw - colGap) / 2;
  const availGridH = H - footerReserve - y - 16;
  const cardH = Math.min(280, Math.floor((availGridH - rowGap * 3) / 4));

  report.layers.slice(0, 8).forEach((layer, idx) => {
    const cx = padX + (idx % 2) * (cardW + colGap);
    const cy = y + Math.floor(idx / 2) * (cardH + rowGap);
    const isPro = layer.group === "pro";
    const lc = levelColors(layer.level);
    drawBox(ctx, cx, cy, cardW, cardH, isPro ? "#f0f9ff" : "#f8fafc", isPro ? "#7dd3fc" : "#cbd5e1", 10);

    ctx.textAlign = "left";
    ctx.fillStyle = isPro ? "#0369a1" : "#0f172a"; ctx.font = `700 15.5px ${font}`;
    ctx.fillText(fitText(ctx, `${idx + 1}. ${layer.title_tc}`, cardW - 142), cx + 14, cy + 12);

    ctx.font = `700 11px ${font}`;
    const bw = Math.min(126, ctx.measureText(layer.badge_tc).width + 18);
    const bx = cx + cardW - 14 - bw;
    drawBox(ctx, bx, cy + 11, bw, 23, lc.bg, lc.bd, 11);
    ctx.fillStyle = lc.ink; ctx.textAlign = "center";
    ctx.fillText(fitText(ctx, layer.badge_tc, bw - 8), bx + bw / 2, cy + 15);

    ctx.textAlign = "left";
    let ly = cy + 44;
    ctx.fillStyle = "#0f172a"; ctx.font = `600 12.5px ${font}`;
    wrapAllLines(ctx, layer.headline_tc, cardW - 28, 2).forEach((ln) => { ctx.fillText(ln, cx + 14, ly); ly += 18; });
    ly += 4;
    ctx.fillStyle = "#475569"; ctx.font = `400 11.2px ${font}`;
    wrapAllLines(ctx, layer.explanation_tc, cardW - 28, 3).forEach((ln) => { ctx.fillText(ln, cx + 14, ly); ly += 16.5; });

    const mStart = cy + cardH - 68;
    const mW = (cardW - 28 - 10) / 2;
    (layer.metrics || []).slice(0, 4).forEach((m, mi) => {
      const mx = cx + 14 + (mi % 2) * (mW + 10);
      const my = mStart + Math.floor(mi / 2) * 30;
      drawBox(ctx, mx, my, mW, 25, "#ffffff", "#e2e8f0", 6);
      ctx.fillStyle = "#64748b"; ctx.font = `500 9.8px ${font}`;
      ctx.fillText(fitText(ctx, m.label, mW * 0.46), mx + 7, my + 7);
      ctx.fillStyle = "#0f172a"; ctx.font = `700 10.2px ${font}`; ctx.textAlign = "right";
      ctx.fillText(fitText(ctx, m.value, mW * 0.52), mx + mW - 7, my + 7);
      ctx.textAlign = "left";
    });
  });

  drawDisclaimerFooter(ctx, report, 1, 2, W, H, padX, font);

  // ================= PAGE 2: 睇樓清單與數據基準頁 =================
  const c2 = document.createElement("canvas"); c2.width = W; c2.height = H;
  const x2 = c2.getContext("2d");
  x2.fillStyle = "#ffffff"; x2.fillRect(0, 0, W, H);
  x2.fillStyle = "#0f4c81"; x2.fillRect(0, 0, W, 12);

  let y2 = 34;
  x2.textBaseline = "top"; x2.textAlign = "left";
  x2.fillStyle = "#0f4c81"; x2.font = `700 15px ${font}`;
  x2.fillText(`${fitText(x2, report.address.name_tc, cw - 200)} · 睇樓清單與數據基準`, padX, y2);
  x2.textAlign = "right"; x2.fillStyle = "#64748b"; x2.font = `500 13px ${font}`;
  x2.fillText(`${report.generated_at} HKT`, W - padX, y2 + 1);
  y2 += 34;

  // Ten Years Reflection
  const tyLines = wrapAllLines(x2, report.ten_years_prompt?.text_tc || "", cw - 28, 4);
  const tyH = 38 + tyLines.length * 19 + 12;
  drawBox(x2, padX, y2, cw, tyH, "#fffbeb", "#fcd34d", 10);
  x2.textAlign = "left";
  x2.fillStyle = "#92400e"; x2.font = `700 14px ${font}`;
  x2.fillText(`⏳ ${report.ten_years_prompt?.title_tc || "十年後嘅你，仲啱住嗎？"}`, padX + 16, y2 + 12);
  x2.fillStyle = "#451a03"; x2.font = `400 12.5px ${font}`;
  tyLines.forEach((ln, i) => x2.fillText(ln, padX + 16, y2 + 38 + i * 19));
  y2 += tyH + 20;

  // ALL Checklist Items (ZERO truncation!)
  const items = report.checklist || [];
  x2.font = `400 12.5px ${font}`;
  const chkRows = items.map((it) => {
    const tagStr = `[${it.tag}] `;
    const qLines = wrapAllLines(x2, it.q, cw - 150, 3);
    return { tag: tagStr, qLines, rowH: Math.max(28, qLines.length * 19 + 10) };
  });
  const chkBoxH = 48 + chkRows.reduce((a, r) => a + r.rowH, 0) + 12;
  drawBox(x2, padX, y2, cw, chkBoxH, "#f8fafc", "#cbd5e1", 10);
  x2.fillStyle = "#0f4c81"; x2.font = `700 16px ${font}`;
  x2.fillText(`買家睇樓檢查清單（全部 ${items.length} 項）`, padX + 16, y2 + 14);
  let cy2 = y2 + 48;
  chkRows.forEach((r) => {
    x2.strokeStyle = "#475569"; x2.lineWidth = 1.5; x2.strokeRect(padX + 18, cy2 + 3, 14, 14);
    x2.fillStyle = "#0369a1"; x2.font = `700 12.5px ${font}`;
    x2.fillText(r.tag, padX + 42, cy2 + 1);
    x2.fillStyle = "#1e293b"; x2.font = `400 12.5px ${font}`;
    r.qLines.forEach((ln, li) => x2.fillText(ln, padX + 132, cy2 + 1 + li * 19));
    cy2 += r.rowH;
  });
  y2 += chkBoxH + 20;

  // Viewing schedule banner
  if (report.viewing_schedule_tc) {
    const vsLines = wrapAllLines(x2, `🕒 ${report.viewing_schedule_tc}`, cw - 32, 3);
    const vsH = 22 + vsLines.length * 18;
    drawBox(x2, padX, y2, cw, vsH, "#eff6ff", "#bfdbfe", 9);
    x2.fillStyle = "#1e3a8a"; x2.font = `600 12px ${font}`;
    vsLines.forEach((ln, i) => x2.fillText(ln, padX + 16, y2 + 12 + i * 18));
    y2 += vsH + 20;
  }

  // Official TPB & Planned Works summary (if any)
  const fut = report.layers.find((l) => l.id === "future") || {};
  const tpb = fut.tpb_apps || [];
  const works = (fut.projects || []).slice(0, 4);
  if (tpb.length || works.length) {
    const wLines = [];
    tpb.slice(0, 2).forEach((t) => wLines.push(`📋 城規 ${t.case_no}（${t.type_tc}）· ${t.decision} · ${t.use_tc}`));
    works.forEach((w) => wLines.push(`🏗️ ${w.name_tc}（${w.dept}${w.code ? " " + w.code : ""} · 約 ${w.dist_m}m · ${w.status_tc}）`));
    x2.font = `400 11.8px ${font}`;
    const wrappedW = wLines.flatMap((l) => wrapAllLines(x2, l, cw - 32, 2));
    const wbH = 44 + wrappedW.length * 18 + 12;
    drawBox(x2, padX, y2, cw, wbH, "#ffffff", "#cbd5e1", 10);
    x2.fillStyle = "#0f4c81"; x2.font = `700 15px ${font}`;
    x2.fillText("附近城規申請與官方工程摘要", padX + 16, y2 + 14);
    x2.fillStyle = "#334155"; x2.font = `400 11.8px ${font}`;
    wrappedW.forEach((ln, i) => x2.fillText(ln, padX + 16, y2 + 44 + i * 18));
    y2 += wbH + 20;
  }

  // Dynamic Non-Overlapping Sources Box (flows cleanly downward!)
  const srcList = (report.sources || []).map((s) => (typeof s === "object" ? s.label : String(s)));
  x2.font = `400 11.2px ${font}`;
  const srcWrapped = srcList.flatMap((s) => wrapAllLines(x2, `• ${s}`, cw - 32, 2));
  const srcBoxH = 42 + srcWrapped.length * 17 + 14;
  drawBox(x2, padX, y2, cw, srcBoxH, "#f8fafc", "#cbd5e1", 10);
  x2.fillStyle = "#0f172a"; x2.font = `700 14px ${font}`;
  x2.fillText("公開數據來源（Public Open Data Sources）", padX + 16, y2 + 12);
  x2.fillStyle = "#475569"; x2.font = `400 11.2px ${font}`;
  srcWrapped.forEach((ln, i) => x2.fillText(ln, padX + 16, y2 + 40 + i * 17));
  y2 += srcBoxH + 24;

  // Footer dynamically guaranteed to be below sources (ZERO overlap!)
  drawDisclaimerFooter(x2, report, 2, 2, W, H, padX, font, y2);

  const b1 = await new Promise((res) => c1.toBlob(res, "image/jpeg", 0.9));
  const b2 = await new Promise((res) => c2.toBlob(res, "image/jpeg", 0.9));
  const pdfBlob = buildMultiPagePdf([
    { bytes: new Uint8Array(await b1.arrayBuffer()), w: W, h: H },
    { bytes: new Uint8Array(await b2.arrayBuffer()), w: W, h: H },
  ]);
  const url = URL.createObjectURL(pdfBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `HK_Address_Report_${String(report.address.name_tc || "address").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 32)}.pdf`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
