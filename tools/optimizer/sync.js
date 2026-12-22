'use strict';
// History and searches cut short, shared between the optimizer computers
// (started with --share <site> and the same OPTIMIZER_KEY) through the
// site (server/routes/optimizer-bank.js, /api/optimizer/sync).
//
// Every few minutes (and when asked - Sync in History):
// - History: each record of this computer the site lacks (or has older)
//   goes up; each record of the site this one lacks comes down. The site
//   keeps every saved record and the newest 300.
// - Save / Unsave: the newer change wins, on every computer.
// - Delete (History's Delete): the record goes from the site and from
//   every computer at its next sync.
// - Library (Send to library): the record itself says it (library: true),
//   so the newer copy of a record wins, here and on the site.
// - Checkpoints (searches cut short): go up as they are written; another
//   computer lists one as resumable once it has not changed for 3 minutes
//   (its search is not running anywhere). Resuming or discarding one
//   removes it everywhere.

const fs = require('fs');
const path = require('path');

const QUIET_MS = 3 * 60 * 1000; // a checkpoint unchanged this long: its search is not running
const DOWN_PER_RUN = 40; // History records brought down in one run (the first sync can be big)

function createSync({ site, key, dir, node, nodeName, savedIds, setSavedLocal, isRunning, recentIds, log, libraryIds, onRecord }) {
  const MONTH_MS = 30 * 24 * 3600 * 1000;
  site = String(site || '').replace(/\/+$/, '');
  const on = !!(site && key);
  const STATE = path.join(dir, '_sync.json');
  let state = null;
  // (deleted: { id: when } - records deleted here, kept a month so the
  // site hears of each even if it could not be reached at the time)
  const readState = () => { if (!state) { try { state = JSON.parse(fs.readFileSync(STATE, 'utf8')) || {}; } catch (e) { state = {}; } state.savedAt = state.savedAt || {}; state.deleted = state.deleted || {}; } return state; };
  const writeState = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(state)); } catch (e) { /* next time */ } };
  let remoteCks = []; // [{ id, meta, node, updated }]
  let last = { at: null, ok: null, msg: on ? 'not yet' : 'off (start with --share <site> and OPTIMIZER_KEY)', up: 0, down: 0 };
  let busy = null;

  async function call(op, body) {
    const r = await fetch(`${site}/api/optimizer/sync/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-optimizer-key': key }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(60000) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(d.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
    return d;
  }
  const mtime = (f) => { try { return fs.statSync(f).mtimeMs; } catch (e) { return 0; } };
  const histFile = (id) => path.join(dir, id + '.json');
  const ckFile = (id) => path.join(dir, `_checkpoint-${id}.json`);

  async function runOnce() {
    const st = readState();
    const { rows } = await call('list');
    const remote = new Map(rows.map((r) => [`${r.kind}:${r.id}`, r]));
    let up = 0, down = 0;
    // Deleted: here -> the site (once), the site -> here.
    for (const [id, at] of Object.entries(st.deleted)) {
      if (Date.now() - (Date.parse(at) || 0) > MONTH_MS) { delete st.deleted[id]; continue; }
      const r = remote.get(`history:${id}`);
      // (no row there either: a stone is left, so a computer that still has it does not send it back)
      if (!r || !r.deleted) { await call('delete', { kind: 'history', id }); if (r) r.deleted = true; }
    }
    for (const r of rows) {
      if (r.kind !== 'history' || !r.deleted || !mtime(histFile(r.id))) continue;
      try { fs.unlinkSync(histFile(r.id)); } catch (e) { /* gone */ }
      if (savedIds().includes(r.id)) setSavedLocal(r.id, false);
      delete st.savedAt[r.id];
      if (onRecord) onRecord(r.id, null);
    }
    // History up: the records the page lists (newest 100 and the saved ones).
    const saved = savedIds();
    // (and the Library's records the site holds: one sent to the Library
    // or back is a newer copy to send up)
    const libs = libraryIds ? libraryIds().filter((id) => remote.has(`history:${id}`)) : [];
    const mine = [...new Set(recentIds().concat(saved, libs))];
    for (const id of mine) {
      const f = histFile(id), t = mtime(f);
      if (!t) continue;
      const r = remote.get(`history:${id}`);
      if (r && Date.parse(r.updated) + 2000 >= t) continue;
      let text, rec;
      try { text = fs.readFileSync(f, 'utf8'); rec = JSON.parse(text); } catch (e) { continue; }
      const sAt = st.savedAt[id];
      await call('put', { kind: 'history', id, data: text, node, updated: new Date(t).toISOString(),
        meta: { date: rec.date, mode: rec.mode, name: rec.name, headline: rec.headline, from: nodeName },
        saved: saved.includes(id), savedAt: sAt || (saved.includes(id) ? new Date(t).toISOString() : null) });
      up++;
    }
    // History down: what the other computers have (saved first, then the newest).
    const missing = rows.filter((r) => r.kind === 'history' && !r.deleted && !mtime(histFile(r.id)))
      .sort((a, b) => (b.saved - a.saved) || String(b.id).localeCompare(String(a.id))).slice(0, DOWN_PER_RUN);
    for (const r of missing) {
      try {
        const { data } = await call('get', { kind: 'history', id: r.id });
        JSON.parse(data);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(histFile(r.id), data);
        const t = (Date.parse(r.updated) || Date.now()) / 1000;
        fs.utimesSync(histFile(r.id), t, t);
        if (onRecord) onRecord(r.id, JSON.parse(data));
        down++;
      } catch (e) { if (e.status !== 404) throw e; }
    }
    // A record the site has newer than here (sent to the Library or back
    // on another computer): its copy comes down too.
    const newer = rows.filter((r) => { const t = r.kind === 'history' && !r.deleted ? mtime(histFile(r.id)) : 0; return t && (Date.parse(r.updated) || 0) > t + 2000; }).slice(0, DOWN_PER_RUN);
    for (const r of newer) {
      try {
        const { data } = await call('get', { kind: 'history', id: r.id });
        const rec = JSON.parse(data);
        fs.writeFileSync(histFile(r.id), data);
        const t = (Date.parse(r.updated) || Date.now()) / 1000;
        fs.utimesSync(histFile(r.id), t, t);
        if (onRecord) onRecord(r.id, rec);
        down++;
      } catch (e) { if (e.status !== 404) throw e; }
    }
    // Save / Unsave: the newer change wins.
    const savedNow = new Set(savedIds());
    for (const r of rows) {
      if (r.kind !== 'history' || r.deleted || !mtime(histFile(r.id))) continue;
      const lt = Date.parse(st.savedAt[r.id]) || 0, rt = Date.parse(r.savedAt) || 0;
      if (rt > lt) { if (savedNow.has(r.id) !== !!r.saved) setSavedLocal(r.id, !!r.saved); st.savedAt[r.id] = r.savedAt; }
      else if (lt > rt || (!rt && savedNow.has(r.id) !== !!r.saved)) {
        const at = st.savedAt[r.id] || new Date().toISOString();
        await call('flag', { kind: 'history', id: r.id, saved: savedNow.has(r.id), savedAt: at });
        st.savedAt[r.id] = at;
      }
    }
    // Checkpoints: this computer's go up; one removed elsewhere goes here too.
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => /^_checkpoint-[\w-]+\.json$/.test(f)); } catch (e) { /* none */ }
    for (const f of files) {
      const id = f.slice('_checkpoint-'.length, -5), t = mtime(path.join(dir, f));
      const r = remote.get(`checkpoint:${id}`);
      if (r && r.deleted) { if (!isRunning(id)) { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* gone */ } } continue; }
      if (r && Date.parse(r.updated) + 2000 >= t) continue;
      let text, c;
      try { text = fs.readFileSync(path.join(dir, f), 'utf8'); c = JSON.parse(text); } catch (e) { continue; }
      await call('put', { kind: 'checkpoint', id, data: text, node, updated: new Date(t).toISOString(),
        meta: { date: c.date, started: c.started, mode: c.mode, name: c.name, fights: c.fights, budget: c.budget, owner: c.owner || null, resumable: !!(c.cont || c.exact), opts: { mode: c.mode, opponent: c.opts && c.opts.opponent ? { name: c.opts.opponent.name, kits: (c.opts.opponent.kits || []).map(() => 0) } : null }, from: nodeName } });
      up++;
    }
    const local = new Set(files.map((f) => f.slice('_checkpoint-'.length, -5)));
    remoteCks = rows.filter((r) => r.kind === 'checkpoint' && !r.deleted && r.node !== node && !local.has(r.id) && Date.now() - (Date.parse(r.updated) || 0) > QUIET_MS)
      .map((r) => ({ id: r.id, meta: r.meta || {}, node: r.node, updated: r.updated }));
    writeState();
    return { up, down };
  }

  async function run() {
    if (!on) return last;
    if (busy) return busy;
    busy = runOnce().then((r) => { last = { at: new Date().toISOString(), ok: true, msg: `${r.up} sent, ${r.down} received`, up: r.up, down: r.down }; if ((r.up || r.down) && log) log(`Sync: ${last.msg}`); return last; },
      (e) => { last = { at: new Date().toISOString(), ok: false, msg: e.message, up: 0, down: 0 }; if (log) log(`Sync failed: ${e.message}`); return last; })
      .finally(() => { busy = null; });
    return busy;
  }
  return {
    on,
    run,
    status: () => Object.assign({ on, running: !!busy, site: on ? site : null, remoteCheckpoints: remoteCks.length }, last),
    remoteCheckpoints: () => remoteCks,
    // Save / Unsave here: remembered with its time (the newer change wins).
    savedChanged(id) {
      const st = readState(); st.savedAt[id] = new Date().toISOString(); writeState();
      if (on) call('flag', { kind: 'history', id, saved: savedIds().includes(id), savedAt: st.savedAt[id] }).catch(() => { /* next sync */ });
    },
    // A record deleted here: gone from the site too (now, or at the next
    // sync if it cannot be reached).
    historyDeleted(id) {
      const st = readState(); st.deleted[id] = new Date().toISOString(); delete st.savedAt[id]; writeState();
      if (on) call('delete', { kind: 'history', id }).catch(() => { /* next sync */ });
    },
    // A checkpoint of another computer, to resume here: brought down and
    // removed from the site (no one else resumes it too).
    async takeCheckpoint(id) {
      if (!on) return null;
      const { data } = await call('get', { kind: 'checkpoint', id });
      const c = JSON.parse(data);
      await call('delete', { kind: 'checkpoint', id });
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(ckFile(id), data);
      remoteCks = remoteCks.filter((x) => x.id !== id);
      return c;
    },
    // A checkpoint resumed, discarded or finished here: gone everywhere.
    dropped(id) {
      remoteCks = remoteCks.filter((x) => x.id !== id);
      if (on) call('delete', { kind: 'checkpoint', id }).catch(() => { /* next sync */ });
    },
  };
}

module.exports = { createSync };
