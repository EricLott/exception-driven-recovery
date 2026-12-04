import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';

function localUrl(input) {
  const url = new URL(input);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
      url.username || url.password || url.search || url.hash) throw new Error('Configure an explicit loopback HTTP address and port.');
  return url;
}

async function readiness(origin, timeoutMs) {
  try {
    const response = await fetch(new URL('/api/ready', origin), { redirect:'error', signal:AbortSignal.timeout(timeoutMs) });
    let payload = '', bytes = 0;
    for await (const chunk of response.body) {
      bytes += chunk.byteLength;
      if (bytes > 8192) throw new Error('Probe exceeded size limit.');
      payload += Buffer.from(chunk).toString('utf8');
    }
    const result = JSON.parse(payload);
    if (response.status === 200 && result.ok === true) return 'ready';
    if (result.checks?.activeRelease === false) return 'release_unverified';
    if (result.checks?.accepting === false) return 'draining';
    if (result.checks?.capacity === false) return 'queue_saturated';
    return 'unready';
  } catch { return 'unreachable'; }
}

/** Polls one loopback service. Persist the observed transition before attempting delivery. */
export function createReadinessMonitor({ source, receiver, directory, timeoutMs = 2000, retryMs = 2000 }) {
  const origin = localUrl(source), destination = localUrl(receiver);
  if (origin.pathname !== '/' || origin.origin === destination.origin || !directory) throw new Error('Set distinct source origin, receiver and monitor data directory.');
  for (const value of [timeoutMs,retryMs]) {
    if (!Number.isSafeInteger(value) || value < 50 || value > 60000) throw new Error('Invalid monitor timing.');
  }
  mkdirSync(directory, { recursive:true });
  const key = createHash('sha256').update(origin.origin+'\n'+destination.href).digest('hex').slice(0,24);
  const owner = new DatabaseSync(path.join(directory,key+'-owner.sqlite'));
  let db;
  try {
    owner.exec('BEGIN EXCLUSIVE');
    db = new DatabaseSync(path.join(directory,key+'.sqlite'));
    db.exec(`CREATE TABLE IF NOT EXISTS status (id INTEGER PRIMARY KEY, reason TEXT NOT NULL, deferred INTEGER DEFAULT 0);
      INSERT OR IGNORE INTO status(id,reason) VALUES(1,'ready');
      CREATE TABLE IF NOT EXISTS pending (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, payload TEXT NOT NULL,
        attempts INTEGER DEFAULT 0, retryAt INTEGER DEFAULT 0);`);
  } catch (error) { db?.close(); owner.close(); throw error; }
  const count = () => db.prepare('SELECT COUNT(*) AS n FROM pending').get().n;
  let busy = false, closed = false;
  async function tick() {
    if (busy || closed) throw new Error('Monitor tick unavailable.');
    busy = true;
    try {
      const reason = await readiness(origin, timeoutMs);
      const previous = db.prepare('SELECT reason FROM status WHERE id=1').get().reason;
      if (reason !== previous) {
        if (count() < 64) {
          const event = {id:randomUUID(),type:'edr.readiness',state:reason === 'ready' ? 'resolved' : 'firing',reason,at:Date.now()};
          db.exec('BEGIN IMMEDIATE');
          try {
            db.prepare('INSERT INTO pending(id,payload) VALUES(?,?)').run(event.id,JSON.stringify(event));
            db.prepare('UPDATE status SET reason=? WHERE id=1').run(reason);
            db.exec('COMMIT');
          } catch (error) { db.exec('ROLLBACK'); throw error; }
        } else db.exec('UPDATE status SET deferred=deferred+1 WHERE id=1');
      }
      const first = db.prepare('SELECT * FROM pending ORDER BY seq LIMIT 1').get();
      let delivery = 'idle';
      if (first && first.retryAt <= Date.now()) {
        let accepted = false;
        try {
          const ack = await fetch(destination, {method:'POST', redirect:'error', signal:AbortSignal.timeout(timeoutMs),
            headers:{'Content-Type':'application/json','Idempotency-Key':first.id}, body:first.payload});
          accepted = ack.ok;
          await ack.body?.cancel();
        } catch { /* keep the same id and payload for retry */ }
        if (accepted) {
          db.prepare('DELETE FROM pending WHERE seq=?').run(first.seq);
          delivery = 'acknowledged';
        } else {
          const wait = Math.min(60000, retryMs * 2 ** Math.min(first.attempts,8));
          db.prepare('UPDATE pending SET attempts=attempts+1,retryAt=? WHERE seq=?').run(Date.now()+wait,first.seq);
          delivery = 'retry';
        }
      }
      return { reason, delivery, pending:count(), deferredSamples:db.prepare('SELECT deferred FROM status WHERE id=1').get().deferred };
    } finally { busy=false; }
  }
  return { tick, close() {
    if (busy) throw new Error('Wait for the current observation before closing.');
    if (!closed) { closed=true; db.close(); owner.close(); }
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const monitor = createReadinessMonitor({source:process.env.EDR_MONITOR_SOURCE,receiver:process.env.EDR_ALERT_RECEIVER,
    directory:process.env.EDR_MONITOR_DATA ?? '.edr-monitor'});
  const stop = new AbortController();
  process.once('SIGINT',()=>stop.abort());
  process.once('SIGTERM',()=>stop.abort());
  try {
    while (!stop.signal.aborted) {
      const snapshot = await monitor.tick();
      if (snapshot.delivery !== 'idle') console.log(JSON.stringify(snapshot));
      await delay(2000,undefined,{signal:stop.signal}).catch(error=>{ if(error.name!=='AbortError') throw error; });
    }
  } finally { monitor.close(); }
}
