/**
 * Pure Client-Side 1-Page A4 PDF 1.4 Generator (v3 — Features A–L)
 * Renders Red Flags, Persona Fit, Commute Annual Cost, 8 Layers (2x4 grid),
 * Ten-Years reflection, Buyer Checklist, and Verbatim TC/EN Disclaimers cleanly on 1 A4 page.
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
function wrapLines(ctx, text, maxW, maxLines = 2) {
  const raw = String(text || "").replace(/\s+/g, " ").trim();
  if (!raw) return [];
  const lines = []; let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i], nxt = cur + ch;
    if (ctx.measureText(nxt).width > maxW && cur.length > 0) {
      lines.push(cur.trim()); cur = ch === " " ? "" : ch;
      if (lines.length === maxLines - 1) { const r = (cur + raw.slice(i + 1)).trim(); if (r) lines.push(fitText(ctx, r, maxW)); return lines; }
    } else cur = nxt;
  }
  if (cur.trim()) lines.push(cur.trim());
  return lines;
}
function drawBox(ctx, x, y, w, h, fill, stroke, r = 9) {
  roundRect(ctx, x, y, w, h, r);
  if (fill) { ctx.fillStyle = fill; ctx.fill(); }
  if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1.3; ctx.stroke(); }
}
function levelColors(lv) {
  if (lv === "good" || lv === "low") return { bg: "#ecfdf5", ink: "#065f46", bd: "#a7f3d0" };
  if (lv === "poor" || lv === "high") return { bg: "#fef2f2", ink: "#991b1b", bd: "#fecaca" };
  return { bg: "#fffbeb", ink: "#92400e", bd: "#fde68a" };
}
function buildPdfFromJpeg(jpegBytes, imgW, imgH) {
  const enc = new TextEncoder(), chunks = [], offsets = [0]; let total = 0;
  const pushB = (b) => { chunks.push(b); total += b.length; };
  const pushS = (s) => pushB(enc.encode(s));
  const startO = (n) => { offsets[n] = total; pushS(`${n} 0 obj\n`); };
  const endO = () => pushS("\nendobj\n");
  pushS("%PDF-1.4\n"); pushB(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));
  startO(1); pushS("<< /Type /Catalog /Pages 2 0 R >>"); endO();
  startO(2); pushS("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"); endO();
  startO(3); pushS("<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Im0 4 0 R >> >> /MediaBox [0 0 595.28 841.89] /Contents 5 0 R >>"); endO();
  startO(4); pushS(`<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`); pushB(jpegBytes); pushS("\nendstream"); endO();
  const cs = "q\n595.28 0 0 841.89 0 0 cm\n/Im0 Do\nQ\n";
  startO(5); pushS(`<< /Length ${cs.length} >>\nstream\n${cs}endstream`); endO();
  const xref = total;
  pushS(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let i = 1; i < offsets.length; i++) pushS(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  pushS(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: "application/pdf" });
}

export async function downloadHomeReportPdf(report) {
  const font = '"Noto Sans TC", "PingFang HK", "Microsoft JhengHei", system-ui, sans-serif';
  const W = 1240, H = 1754, padX = 48, cw = W - padX * 2;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#0f4c81"; ctx.fillRect(0, 0, W, 12);

  let y = 32;
  ctx.textBaseline = "top"; ctx.textAlign = "left";
  ctx.fillStyle = "#0f4c81"; ctx.font = `700 15.5px ${font}`;
  ctx.fillText("最宜居的地址 · 香港買樓盲點掃描器（只用公開數據 / Public Open Data Only）", padX, y);
  ctx.textAlign = "right"; ctx.fillStyle = "#64748b"; ctx.font = `500 13.5px ${font}`;
  ctx.fillText(`生成日期：${report.generated_at} HKT`, W - padX, y + 1);

  y += 24; ctx.textAlign = "left";
  ctx.fillStyle = "#0f172a"; ctx.font = `800 32px ${font}`;
  ctx.fillText(fitText(ctx, report.address.name_tc, cw), padX, y);
  y += 40;

  const sf = report.layers.find((l) => l.id === "safety_flood");
  const tr = report.layers.find((l) => l.id === "traffic");
  const am = report.layers.find((l) => l.id === "amenities");
  const ep = tr?.elevation_profile || {};
  const rec = am?.recreation_livability || {};
  const walkStr = ep.source === "csdi_3dpn" ? `3D步行 ${ep.walk_m}m (有蓋${ep.covered_pct}% · 梯${ep.stairs_count})` : (ep.source === "non_mtr_area" ? "非港鐵步行區" : "");
  const recStr = rec.rec_500m != null ? `500m康樂 ${rec.rec_500m}處` : "";
  const cen = ((tr && tr.commute_annual) || []).find((x) => x.dest_code === "CEN");
  const cenStr = cen ? `返中環 ≈ ${cen.annual_hours}h/年 (${cen.annual_days}日${cen.annual_fare_hkd ? ` · $${cen.annual_fare_hkd.toLocaleString()}` : ""})` : "";
  ctx.fillStyle = "#475569"; ctx.font = `500 13px ${font}`;
  ctx.fillText(fitText(ctx, [report.address.sub_tc || "香港", `地勢約 ${sf?.elev_mpd ?? "--"} mPD`, walkStr, recStr, cenStr].filter(Boolean).join(" · "), cw), padX, y);
  y += 28;

  // Red Flags + Persona Fit Executive Strip
  const rf = report.red_flags || [];
  const halfW = (cw - 14) / 2;
  drawBox(ctx, padX, y, halfW, 92, rf.length ? "#fef2f2" : "#ecfdf5", rf.length ? "#fecaca" : "#a7f3d0", 10);
  ctx.fillStyle = rf.length ? "#991b1b" : "#065f46"; ctx.font = `700 13.5px ${font}`;
  ctx.fillText("🚩 紅旗一覽", padX + 14, y + 10);
  ctx.fillStyle = "#1e293b"; ctx.font = `400 11.5px ${font}`;
  const rfTxt = rf.length ? rf.slice(0, 3).map((x) => `• ${x.title}`).join("  ") : `✅ ${report.no_red_flags_tc}`;
  wrapLines(ctx, rfTxt, halfW - 28, 3).forEach((ln, i) => ctx.fillText(ln, padX + 14, y + 32 + i * 18));

  const fx = padX + halfW + 14;
  drawBox(ctx, fx, y, halfW, 92, "#f8fafc", "#cbd5e1", 10);
  ctx.fillStyle = "#0f172a"; ctx.font = `700 13.5px ${font}`;
  ctx.fillText("🎯 適合邊種人（唔俾總分）", fx + 14, y + 10);
  ctx.fillStyle = "#065f46"; ctx.font = `500 11.2px ${font}`;
  ctx.fillText(fitText(ctx, "適合：" + ((report.persona_fit?.suitable_for || []).slice(0, 2).join("、")), halfW - 28), fx + 14, y + 34);
  ctx.fillStyle = "#92400e";
  ctx.fillText(fitText(ctx, "三思：" + ((report.persona_fit?.think_twice_for || []).slice(0, 2).join("、")), halfW - 28), fx + 14, y + 58);
  y += 108;

  // 8 Layer Cards (2 columns x 4 rows)
  const colGap = 14, rowGap = 12;
  const cardW = (cw - colGap) / 2, cardH = 200;
  report.layers.slice(0, 8).forEach((layer, idx) => {
    const cx = padX + (idx % 2) * (cardW + colGap);
    const cy = y + Math.floor(idx / 2) * (cardH + rowGap);
    const isPro = layer.group === "pro";
    const lc = levelColors(layer.level);
    drawBox(ctx, cx, cy, cardW, cardH, isPro ? "#f0f9ff" : "#f8fafc", isPro ? "#7dd3fc" : "#cbd5e1", 10);

    ctx.textAlign = "left";
    ctx.fillStyle = isPro ? "#0369a1" : "#0f172a"; ctx.font = `700 15.5px ${font}`;
    ctx.fillText(fitText(ctx, `${idx + 1}. ${layer.title_tc}`, cardW - 140), cx + 14, cy + 12);

    ctx.font = `700 11px ${font}`;
    const bw = Math.min(118, ctx.measureText(layer.badge_tc).width + 16);
    const bx = cx + cardW - 14 - bw;
    drawBox(ctx, bx, cy + 11, bw, 22, lc.bg, lc.bd, 11);
    ctx.fillStyle = lc.ink; ctx.textAlign = "center";
    ctx.fillText(fitText(ctx, layer.badge_tc, bw - 8), bx + bw / 2, cy + 15);

    ctx.textAlign = "left";
    ctx.fillStyle = "#0f172a"; ctx.font = `600 12px ${font}`;
    wrapLines(ctx, layer.headline_tc, cardW - 28, 2).forEach((ln, li) => ctx.fillText(ln, cx + 14, cy + 40 + li * 17));
    ctx.fillStyle = "#475569"; ctx.font = `400 10.8px ${font}`;
    wrapLines(ctx, layer.explanation_tc, cardW - 28, 3).forEach((ln, li) => ctx.fillText(ln, cx + 14, cy + 78 + li * 15.5));

    const mW = (cardW - 28 - 8) / 2;
    (layer.metrics || []).slice(0, 4).forEach((m, mi) => {
      const mx = cx + 14 + (mi % 2) * (mW + 8);
      const my = cy + 132 + Math.floor(mi / 2) * 28;
      ctx.fillStyle = "#64748b"; ctx.font = `500 10px ${font}`;
      ctx.fillText(fitText(ctx, `${m.label}:`, mW * 0.5), mx, my + 4);
      ctx.fillStyle = "#0f172a"; ctx.font = `700 10.5px ${font}`; ctx.textAlign = "right";
      ctx.fillText(fitText(ctx, m.value, mW * 0.54), mx + mW, my + 4);
      ctx.textAlign = "left";
    });
  });

  y += 4 * cardH + 3 * rowGap + 14;

  // Ten Years Reflection Banner
  drawBox(ctx, padX, y, cw, 62, "#fffbeb", "#fcd34d", 9);
  ctx.fillStyle = "#92400e"; ctx.font = `700 12.5px ${font}`;
  ctx.fillText(`⏳ ${report.ten_years_prompt?.title_tc || "十年後嘅你"}`, padX + 14, y + 8);
  ctx.fillStyle = "#451a03"; ctx.font = `400 11.2px ${font}`;
  wrapLines(ctx, report.ten_years_prompt?.text_tc || "", cw - 28, 2).forEach((ln, i) => ctx.fillText(ln, padX + 14, y + 27 + i * 16));
  y += 74;

  // Checklist (up to 6 items)
  const items = (report.checklist || []).slice(0, 6);
  const chkH = 40 + items.length * 29;
  drawBox(ctx, padX, y, cw, chkH, "#ffffff", "#cbd5e1", 9);
  ctx.fillStyle = "#0f4c81"; ctx.font = `700 14.5px ${font}`;
  ctx.fillText("買家睇樓檢查清單（建議現場向 AA ／管理處／銀行確認）", padX + 14, y + 11);
  items.forEach((it, i) => {
    const iy = y + 36 + i * 29;
    ctx.strokeStyle = "#64748b"; ctx.lineWidth = 1.4; ctx.strokeRect(padX + 16, iy + 2, 12, 12);
    ctx.fillStyle = "#0369a1"; ctx.font = `700 11.2px ${font}`;
    ctx.fillText(`[${it.tag}]`, padX + 36, iy + 1);
    const tw = ctx.measureText(`[${it.tag}]`).width;
    ctx.fillStyle = "#1e293b"; ctx.font = `400 11.2px ${font}`;
    ctx.fillText(fitText(ctx, it.q, cw - 60 - tw), padX + 42 + tw, iy + 1);
  });

  // Footer: Verbatim TC + EN Disclaimers
  const footY = H - 176;
  drawBox(ctx, padX, footY, cw, 152, "#f1f5f9", "#cbd5e1", 9);
  ctx.fillStyle = "#0f4c81"; ctx.font = `700 11.5px ${font}`;
  ctx.fillText("免責聲明 / Disclaimer（只用公開數據 / Public Open Data Only）", padX + 14, footY + 10);
  ctx.fillStyle = "#0f172a"; ctx.font = `600 11.8px ${font}`;
  wrapLines(ctx, report.disclaimer_tc, cw - 28, 2).forEach((ln, li) => ctx.fillText(ln, padX + 14, footY + 29 + li * 16));
  ctx.fillStyle = "#334155"; ctx.font = `400 10.5px ${font}`;
  wrapLines(ctx, report.disclaimer_en, cw - 28, 2).forEach((ln, li) => ctx.fillText(ln, padX + 14, footY + 64 + li * 14));
  ctx.fillStyle = "#64748b"; ctx.font = `400 9.5px ${font}`;
  wrapLines(ctx, "公開數據來源：" + (report.sources || []).join(" · "), cw - 28, 3).forEach((ln, li) => ctx.fillText(ln, padX + 14, footY + 98 + li * 13));

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  const pdfBlob = buildPdfFromJpeg(new Uint8Array(await blob.arrayBuffer()), W, H);
  const url = URL.createObjectURL(pdfBlob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `HK_Address_Report_${String(report.address.name_tc || "address").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 32)}.pdf`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
