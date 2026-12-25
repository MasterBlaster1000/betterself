/**
 * @fileoverview Displays the 19-exercise movement library alongside live substitution mappings computed from available equipment and injury constraints. Initializes and seeds the SQLite kineEx table on startup while reading kineCfg and reacting to db:changed events. Functions as an air-gapped data and view cartridge decoupled from the planner via SQLite, releasing listeners in dispose().
 */
export default (ctx) => {
  const { van, tags, navigate, db, on } = ctx;
  const { section, article, table, tr, th, td, small, strong } = tags;
  const cl = [], card = "background:var(--bg);border:1px solid var(--bd);border-radius:10px;padding:.75rem;margin:.5rem 0";
  const P = ["squat,quad", "hinge,post", "push,chest", "pull,back", "core,core", "cond,cardio", "mob,hip"];
  const M = { b: "bb", d: "db", n: "none", r: "bar", a: "band", k: "knee", h: "hip", e: "elbow", s: "spine", p: "shoulder", w: "wrist", c: "back" };
  const RAW = "sq,Back Squat,0,b,6,s,k,95,165,k|gsq,Goblet Squat,0,d,5.5,s,k,95,165,k|bsq,BW Squat,0,n,5,s,k,100,165,k|glt,Glute Bridge,0,n,3.8,s,h,155,175,|dl,Deadlift,1,b,6,s,h,100,170,c|rdl,DB RDL,1,d,5.5,s,h,110,170,c|hng,Hip Hinge,1,n,4,s,h,115,170,|bp,Bench Press,2,b,5.5,f,e,85,165,p|ohp,DB Press,2,d,5,f,e,90,170,p|pu,Push-Up,2,n,6,s,e,90,165,w|row,Bent Row,3,d,5.5,s,e,80,160,c|plu,Pull-Up,3,r,6.5,f,e,75,165,p|brw,Band Row,3,a,4.5,s,e,85,160,|ytw,Floor YTW,3,n,3.5,f,s,160,180,|plk,Plank,4,n,3.8,s,s,165,180,w|dbg,Dead Bug,4,n,3.5,s,h,90,170,|brp,Burpee,5,n,8.5,s,k,100,165,k|jj,Jumping Jacks,5,n,8,f,e,45,160,|mob,World Stretch,6,n,3,s,h,100,170,";
  const EX = RAW.split("|").map((r) => { const [id, name, p, eq, met, pl, j, rMin, rMax, lm] = r.split(","), [pat, mus] = P[p].split(","); return { id, name, pat, mus, eq: M[eq], met: +met, plane: pl === "f" ? "frontal" : "sagittal", joint: M[j], rMin: +rMin, rMax: +rMax, lim: M[lm] || "" }; });
  const cfg = van.state({ eq: ["none", "db"], lim: [] });
  const init = async () => {
    await db.batch(["CREATE TABLE IF NOT EXISTS kineCfg(id TEXT PRIMARY KEY,val TEXT)", "CREATE TABLE IF NOT EXISTS kineEx(id TEXT PRIMARY KEY,name TEXT,pat TEXT,mus TEXT,eq TEXT,met REAL,plane TEXT,joint TEXT,rMin INTEGER,rMax INTEGER,lim TEXT)"], "kine").catch(() => {});
    for (const x of EX) await db.run("INSERT OR IGNORE INTO kineEx VALUES(?,?,?,?,?,?,?,?,?,?,?)", [x.id, x.name, x.pat, x.mus, x.eq, x.met, x.plane, x.joint, x.rMin, x.rMax, x.lim], "kine").catch(() => {});
  };
  const load = async () => { const r = await db.query("SELECT val FROM kineCfg WHERE id='main'").catch(() => []); if (r?.[0]?.val) cfg.val = { ...cfg.val, ...JSON.parse(r[0].val) }; };
  const sub = (x, eq, lm) => (eq.has(x.eq) && !lm.has(x.lim) ? "Direct" : (EX.find((y) => y.pat === x.pat && eq.has(y.eq) && !lm.has(y.lim)) || EX[2]).name);
  init().then(load); cl.push(on("db:changed", load));
  const view = () => section(() => {
    const eq = new Set(["none", ...(cfg.val.eq || [])]), lm = new Set(cfg.val.lim || []);
    return article({ style: card }, strong("Exercise Library & Substitution Graph"),
      table(tr(th("Exercise"), th("Pattern"), th("Equip"), th("MET"), th("Status")), ...EX.map((x) => tr(td(x.name), td(x.pat), td(x.eq), td(x.met), td(small(sub(x, eq, lm)))))));
  });
  const dispose = () => cl.splice(0).forEach((f) => { try { f(); } catch {} });
  return { id: "kine-catalog", dispose };
};
