/**
 * @fileoverview Manages a bucket-filterable community PB ledger that signs opted-in verified records with SHA-256 digests and supports author retractions.
 * Publishes cardio:pb and cardio:pb-retract mesh events, reacts to cardio:pb-new and mesh:event, and stores ledger rows in SQLite cardio_pb_ledger.
 * Operates as an air-gapped, zero-import cartridge that unsubscribes all event listeners in dispose().
 */
export default ({ van, tags, toast, db, mesh, state, on }) => {
  const { article, div, select, option, table, thead, tbody, tr, th, td, button, b, small } = tags, unsubs = [];
  const fm = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, "0")}`;
  const rows = van.state([]), filt = van.state("ALL");
  const me = () => state?.phoneId?.val || "local";
  const init = () => db.run("CREATE TABLE IF NOT EXISTS cardio_pb_ledger(id TEXT PRIMARY KEY,bucket TEXT,sec REAL,pace REAL,author TEXT,sig TEXT,retracted INTEGER,ts INTEGER)", [], "cardio:init");
  const load = async () => { rows.val = (await db.query("SELECT * FROM cardio_pb_ledger WHERE retracted=0 ORDER BY sec ASC LIMIT 50")) || []; };
  const sign = async (str) => {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
  };
  const publishSigned = async (x) => {
    if (!state?.cardioProf?.val?.pbOptIn || !x?.verified) return;
    const id = crypto.randomUUID(), author = me(), sig = await sign(`${author}|${x.bucket}|${x.sec}|${x.sid || ""}`), ts = Date.now();
    await mesh.publish({ id, scope: "community:pb", kind: "cardio:pb", author, ref: x.sid || "", prev_hash: "", payload: JSON.stringify({ bucket: x.bucket, sec: x.sec, pace: x.pace, verified: 1 }), ts, sig });
    await db.run("INSERT OR IGNORE INTO cardio_pb_ledger VALUES(?,?,?,?,?,?,?,?)", [id, x.bucket, x.sec, x.pace, author, sig, 0, ts], "cardio:pb-ledger");
    await load();
  };
  const retract = async (r) => {
    await mesh.publish({ id: crypto.randomUUID(), scope: "community:pb", kind: "cardio:pb-retract", author: me(), ref: r.id, prev_hash: "", payload: JSON.stringify({ id: r.id }), ts: Date.now(), sig: await sign(`retract|${me()}|${r.id}`) });
    await db.run("UPDATE cardio_pb_ledger SET retracted=1 WHERE id=?", [r.id], "cardio:pb-ledger");
    toast(`Retracted ${r.bucket} PB`, "Verify"); await load();
  };
  const view = () => article({ style: "display:grid;gap:.45rem" },
    div({ style: "display:flex;gap:.45rem;align-items:center;flex-wrap:wrap" },
      b("Verified PB Ledger"),
      select({ onchange: e => { filt.val = e.target.value; } }, ...["ALL", "1K", "5K", "10K", "HM", "M"].map(k => option({ value: k }, k)))),
    () => {
      const list = rows.val.filter(r => filt.val === "ALL" || r.bucket === filt.val);
      return list.length ? table(thead(tr(th("Bucket"), th("Time"), th("Author"), th("Sig"), th(""))),
        tbody(...list.map(r => tr(td(r.bucket), td(fm(r.sec)), td(r.author.slice(0, 10)), td(r.sig ? "Signed" : "Unsigned"),
          td(r.author === me() ? button({ type: "button", onclick: () => retract(r) }, "Retract") : ""))))) : small("No verified community PBs for this filter.");
    });
  unsubs.push(
    on("cardio:pb-new", x => publishSigned(x)),
    on("mesh:event", async ev => {
      if (ev?.kind === "cardio:pb") try { const p = JSON.parse(ev.payload); await db.run("INSERT OR IGNORE INTO cardio_pb_ledger VALUES(?,?,?,?,?,?,?,?)", [ev.id, p.bucket, +p.sec || 0, +p.pace || 0, ev.author || "peer", ev.sig || "", 0, ev.ts || Date.now()], "cardio:pb-ledger"); await load(); } catch {}
      if (ev?.kind === "cardio:pb-retract" && ev.ref) { await db.run("UPDATE cardio_pb_ledger SET retracted=1 WHERE id=?", [ev.ref], "cardio:pb-ledger"); await load(); }
    }),
    on("db:changed", d => { if (d?.tag === "cardio:pb-ledger") load(); })
  );
  init().then(load);
  return { id: "cardio-pb-verify", dispose() { unsubs.splice(0).forEach(u => u?.()); } };
};
