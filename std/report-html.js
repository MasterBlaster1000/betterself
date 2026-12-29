/**
 * @fileoverview std/report-html.js — Standalone 30–90d clinician summary HTML/print serializer.
 * Responsibility: Render escaped, print-ready clinical reports with telemetry, nutrition, energy balance, and milestones.
 * Side effects: None (pure string generator).
 * Architectural context: Pure std/ module loaded on demand by cart/vault.js for .html export or print iframe.
 * Dependencies: None (zero external/std imports).
 */
const esc = v => String(v ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const n = (v, d = 1) => (v != null && Number.isFinite(+v)) ? (+v).toFixed(d) : '—';
const pct = v => (v != null && Number.isFinite(+v)) ? `${Math.round(+v)}%` : '—';

const kvRow = (k, v) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`;

export const buildReportHtml = (r = {}) => {
  const days = Math.min(90, Math.max(30, +(r.days || 30)));
  const nu = r.nutrition || {}, en = r.energy || {}, sp = nu.macroSplit || {};
  const sess = (r.sessions || []).slice(0, 20), miles = (r.milestones || []).slice(0, 12);
  const macroStr = sp.p != null ? `P ${pct(sp.p)} / C ${pct(sp.c)} / F ${pct(sp.f)}` : '—';
  const budStr = nu.budgetSpent != null ? `${esc(nu.currency || 'USD')} ${n(nu.budgetSpent, 0)} / ${n(nu.budgetCap, 0)}` : '—';

  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Clinician Summary (${days}d)</title><style>
body{font:13px/1.45 system-ui,sans-serif;color:#111;margin:20px;max-width:860px}
h1{font-size:18px;margin:0 0 4px}h2{font-size:14px;margin:14px 0 6px;border-bottom:1px solid #ddd;padding-bottom:3px}
.meta{color:#555;font-size:12px;margin-bottom:12px}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.card{border:1px solid #ddd;border-radius:6px;padding:10px}table{width:100%;border-collapse:collapse;font-size:12px}
th,td{text-align:left;padding:4px 6px;border-bottom:1px solid #eee}th{color:#444;font-weight:600}
@media print{body{margin:0}.card{break-inside:avoid}}
</style></head><body>
<h1>Read-Only Clinician Summary (${days} Days)</h1>
<div class="meta">Subject: ${esc(r.subject || 'Anonymous')} · Generated: ${esc(r.generated || '')} · Scope: Local Offline Snapshot</div>
<div class="grid">
<section class="card"><h2>Physiology &amp; Training</h2><table>
${kvRow('HRV Baseline (ms)', `${n(r.hrv?.mean)} (${r.hrv?.metric || 'rmssd'})`)}
${kvRow('Resting HR (14d med)', `${n(r.rhr, 0)} bpm`)}
${kvRow('Readiness / 3-Tier Load', `${esc(r.readiness?.tier || '—')} · ${n(r.load?.ratio, 2)}`)}
${kvRow('7d Median Weight', `${n(en.bodyMed7Kg)} kg`)}
${kvRow('Sessions Logged', `${(r.sessions || []).length} (${n(r.totalMin, 0)} min)`)}
</table></section>
<section class="card"><h2>Nutrition &amp; Energy Balance</h2><table>
${kvRow('Mean Daily Intake', `${n(nu.meanKcal, 0)} kcal`)}
${kvRow('Adaptive TDEE / Balance', `${n(en.tdeeKcal, 0)} kcal (${en.balanceKcal > 0 ? '+' : ''}${n(en.balanceKcal, 0)})`)}
${kvRow('Protein Intake', `${n(nu.proteinGKg, 2)} g/kg`)}
${kvRow('Macro Split', macroStr)}
${kvRow('Vision-Confirmed Meals', `${nu.visionCount ?? 0}`)}
${kvRow('Meal Plan Adherence', pct(nu.planAdherencePct))}
${kvRow('Budget / Cal Banking', `${budStr} · ${nu.calBankKcal > 0 ? '+' : ''}${n(nu.calBankKcal, 0)} kcal`)}
</table></section></div>
<section class="card" style="margin-top:12px"><h2>Upcoming Race &amp; Taper Milestones</h2><table>
<tr><th>Date</th><th>Kind</th><th>Title</th><th>Duration / Notes</th></tr>
${miles.length ? miles.map(m => `<tr><td>${esc(m.day)}</td><td>${esc(m.kind)}</td><td>${esc(m.title)}</td><td>${esc(m.note || (m.dur_m ? m.dur_m + 'm' : '—'))}</td></tr>`).join('') : '<tr><td colspan="4">None scheduled</td></tr>'}
</table></section>
<section class="card" style="margin-top:12px"><h2>Recent Sessions (Latest ${sess.length})</h2><table>
<tr><th>Date</th><th>Kind</th><th>Duration</th><th>Load / sRPE</th></tr>
${sess.length ? sess.map(s => `<tr><td>${esc(s.day)}</td><td>${esc(s.kind)}</td><td>${n(s.durMin, 0)}m</td><td>${esc(s.srpe ?? s.trimp ?? '—')}</td></tr>`).join('') : '<tr><td colspan="4">No sessions</td></tr>'}
</table></section></body></html>`;
};
