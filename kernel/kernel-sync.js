/**
 * @fileoverview Implements the `kernel-sync` cartridge to manage offline
 * IndexedDB outbox flushing and URL hash payload ingestion for the application
 * kernel. It periodically and on-demand drains queued SQL write batches from
 * the `outbox` object store into `db.batch()` when a `phoneId` session is
 * active, keeping `state.outboxCount` synchronized, emitting `db:changed`
 * events, and surfacing status notifications via toast. As side effects, it
 * decodes and strips `rpc_res` and deflate-compressed `join` hash fragments via
 * `history.replaceState` to dispatch `bounce:*` or `share:join` events, and
 * registers `hashchange`, `online`, event-bus, and 15-second interval listeners
 * cleaned up by `dispose()`.
 */
export default ({ db, state: s, emit, on, toast }) => {
  const idb = (fn, rw) => new Promise((res, rej) => {
    const q = indexedDB.open(`${s.appId?.val || "zero-cloud-pocket"}-k`, 1);
    q.onupgradeneeded = () => q.result.createObjectStore("outbox", { keyPath: "id" });
    q.onerror = () => rej(q.error);
    q.onsuccess = () => {
      const tx = q.result.transaction("outbox", rw ? "readwrite" : "readonly"), r = fn(tx.objectStore("outbox"));
      tx.oncomplete = () => res(r?.result); tx.onerror = () => rej(tx.error);
    };
  });
  const b64 = (v) => Uint8Array.from(atob(v.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
  const unzip = (b) => new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).json();
  const clean = () => history.replaceState(null, "", location.pathname + location.search);

  let busy = 0;
  const sync = async () => { s.outboxCount.val = await idb((o) => o.count()).catch(() => 0); };
  const drain = async () => {
    if (busy || !s.phoneId?.val) return sync();
    busy = 1;
    try {
      const rows = await idb((o) => o.getAll()).catch(() => []);
      if (rows.length) {
        await db.batch(rows.map(({ sql, params }) => ({ sql, params })));
        await idb((o) => rows.forEach((i) => o.delete(i.id)), 1);
        emit("db:changed", { tag: "*", flushed: rows.length });
        toast?.(`Flushed ${rows.length} write(s)`, "Synced", { variant: "success" });
      }
      s.outboxCount.val = 0;
    } catch (e) { toast?.(e.message, "Sync Deferred", { variant: "warning" }); }
    finally { busy = 0; }
  };

  const onHash = async () => {
    const h = location.hash, r = h.match(/rpc_res=([^&]+)/)?.[1], j = h.match(/join=([^&]+)/)?.[1];
    if (r) try {
      const { id, res, err } = await new Response(b64(r)).json();
      clean(); emit(`bounce:${id}`, { res, err });
      if (!err) toast?.("Vault updated", "Synced", { variant: "success" });
    } catch {}
    else if (j) try {
      const join = await unzip(b64(j));
      clean(); s.pendingJoin.val = join; emit("share:join", join);
    } catch {}
  };

  const onNet = () => { emit("mesh:reconnect"); drain(); };
  const evs = [["hashchange", onHash], ["online", onNet]];
  evs.forEach((e) => addEventListener(...e));
  const timer = setInterval(() => (s.phoneId?.val ? drain() : sync()), 15000);
  const offs = [on("outbox:flush", drain), on("db:changed", sync)];
  sync(); onHash();

  return {
    id: "kernel-sync",
    action: { label: "Sync Outbox", icon: "↻", run: onNet },
    dispose: () => { clearInterval(timer); offs.forEach((f) => f()); evs.forEach((e) => removeEventListener(...e)); }
  };
};
