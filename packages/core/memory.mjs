import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

export class RecoveryStore {
  constructor(directory) {
    mkdirSync(directory, { recursive: true });
    this.db = new DatabaseSync(path.join(directory, 'incidents.sqlite'));
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS incidents_by_date ON incidents(created DESC);
      CREATE TABLE IF NOT EXISTS repairs (
        id TEXT PRIMARY KEY, operation TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS host_lock (id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER NOT NULL);
    `);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const owner = this.db.prepare('SELECT pid FROM host_lock WHERE id=1').get();
      if (owner) {
        let live = true;
        try { process.kill(owner.pid, 0); } catch (err) { live = err.code !== 'ESRCH'; }
        if (live) throw new Error('This data directory already has a running EDR host');
      }
      this.db.prepare('INSERT OR REPLACE INTO host_lock VALUES (1,?)').run(process.pid);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      this.db.close();
      throw err;
    }
  }
  get(id) { return this.#one('SELECT payload FROM incidents WHERE id=?', id); }
  byFingerprint(key) { return this.#one('SELECT payload FROM incidents WHERE fingerprint=?', key); }
  #one(sql, value) {
    const row = this.db.prepare(sql).get(value);
    return row ? JSON.parse(row.payload) : null;
  }
  save(row) {
    this.db.prepare('INSERT INTO incidents VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
      .run(row.id, row.fingerprint, row.createdAt, JSON.stringify(row));
  }
  all() { return this.db.prepare('SELECT payload FROM incidents ORDER BY created DESC, rowid DESC').all().map(r => JSON.parse(r.payload)); }
  remember(id, operation, record) {
    this.db.prepare('INSERT OR REPLACE INTO repairs VALUES (?,?,?)').run(id, operation, JSON.stringify(record));
  }
  recall(operation) {
    return this.db.prepare('SELECT payload FROM repairs WHERE operation=? ORDER BY rowid DESC LIMIT 3').all(operation).map(r => JSON.parse(r.payload));
  }
  close() {
    this.db.prepare('DELETE FROM host_lock WHERE id=1 AND pid=?').run(process.pid);
    this.db.close();
  }
}
