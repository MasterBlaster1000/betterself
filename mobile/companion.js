/**
 * @fileoverview Initializes a zero-cloud peer-to-peer companion that bridges an encrypted local SQLite database (`FastSQL`) and native Capacitor plugins over a password-protected Trystero room.
 * Exposes an allowlisted RPC handler enabling remote peers to execute database queries, mutations, batches, and restores alongside native device haptics, geolocation, local notifications, and barcode scanning.
 * Tracks database revisions in `localStorage`, broadcasts change events, and schedules debounced 30-second native snapshot exports (`snap.sqlite`) over P2P while returning a teardown callback to clear timers, leave the room, and close the database.
 */
import { joinRoom } from "trystero";
import { FastSQL } from "@capgo/capacitor-fast-sql";
import { Haptics } from "@capacitor/haptics";
import { Geolocation } from "@capacitor/geolocation";
import { LocalNotifications } from "@capacitor/local-notifications";
import { BarcodeScanner } from "@capacitor/barcode-scanner";

export async function startPocketCompanion({ roomId, pairingSecret, sqlCipherKey, readNativeBytes, writeNativeBytes }) {
  const db = await FastSQL.connect({ database: "pocket", encrypted: true, encryptionKey: sqlCipherKey });
  const room = joinRoom({ appId: "zero-cloud-pocket", password: pairingSecret }, roomId);
  const rpc = room.makeAction("rpc", { kind: "request" });
  const emitDbChange = room.makeAction("db:changed");
  const snapAction = room.makeAction("db:snapshot");

  let rev = Number(localStorage.getItem("db_rev") || 0), mirrorTimer;
  const scheduleMirror = (tag) => {
    rev += 1; localStorage.setItem("db_rev", String(rev));
    emitDbChange.send({ tag, rev, at: Date.now() });
    clearTimeout(mirrorTimer);
    mirrorTimer = setTimeout(async () => {
      await db.run("VACUUM INTO ?", ["snap.sqlite"]);
      snapAction.send(await readNativeBytes("snap.sqlite"), undefined, { rev });
    }, 30000);
  };

  const ALLOWLIST = {
    db: {
      query: ({ sql, params = [] }) => db.query(sql, params),
      run: async ({ sql, params = [], tag = "*" }) => { const r = await db.run(sql, params); scheduleMirror(tag); return r; },
      batch: async ({ statements, tag = "*" }) => { const r = await db.executeBatch(statements); scheduleMirror(tag); return r; },
      restore: async ({ bytes, rev: newRev }) => {
        await db.close(); await writeNativeBytes("pocket.sqlite", bytes); await db.open();
        rev = newRev; localStorage.setItem("db_rev", String(rev));
        return { restoredRev: rev };
      }
    },
    haptics:     { impact: (a) => Haptics.impact(a), vibrate: (a) => Haptics.vibrate(a) },
    geolocation: { getCurrentPosition: (a) => Geolocation.getCurrentPosition(a) },
    notify:      { schedule: (a) => LocalNotifications.schedule(a) },
    qr:          { scan: (a) => BarcodeScanner.scan(a) }
  };

  rpc.onRequest(async ({ plugin, method, args }) => {
    const fn = ALLOWLIST[plugin]?.[method];
    if (!fn) throw new Error(`Blocked RPC: ${plugin}.${method}`);
    return await fn(args || {});
  });
  return () => { clearTimeout(mirrorTimer); room.leave(); db.close(); };
}
