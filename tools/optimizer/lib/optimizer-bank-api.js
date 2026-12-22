// server/lib/optimizer-bank-api.js
//
// The item Bank's API, the same on the site (Postgres, one Bank per
// Discord account: server/routes/optimizer-bank.js) and in the optimizer
// on its own computer (a JSON file: fileStore below). Paths are relative
// to the Bank's root:
//   GET    /             -> { backpacks: [{ id, name, items, updated }] }
//   POST   /             { name, items? }  a new backpack
//   PATCH  /<id>         { name?, items? } rename / the whole list (an edit)
//   POST   /<id>/add     { items }         -> { added, dup, bad, backpack }
//   DELETE /<id>
// A store: list(owner), create(owner, name, items), update(owner, id,
// { name?, items? }) -> row | null, remove(owner, id) -> bool.

const fs = require('fs');
const path = require('path');
const B = require('./optimizer-bank-items');

async function handle(store, owner, method, sub, body) {
  body = body || {};
  const parts = String(sub || '/').split('/').filter(Boolean);
  if (!parts.length) {
    if (method === 'GET') return [200, { backpacks: await store.list(owner) }];
    if (method === 'POST') {
      const have = await store.list(owner);
      if (have.length >= B.MAX_BACKPACKS) return [400, { error: `At most ${B.MAX_BACKPACKS} backpacks.` }];
      const items = B.cleanList(body.items);
      return [200, { backpack: await store.create(owner, B.cleanName(body.name, `Backpack ${have.length + 1}`), items) }];
    }
    return [405, { error: 'Method not allowed.' }];
  }
  const id = String(parts[0]).replace(/[^\w-]/g, '').slice(0, 40);
  const find = async () => (await store.list(owner)).find((x) => String(x.id) === id) || null;
  if (parts.length === 1 && method === 'PATCH') {
    const ch = {};
    if (body.name != null) ch.name = B.cleanName(body.name);
    if (body.items != null) ch.items = B.cleanList(body.items);
    const row = await store.update(owner, id, ch);
    return row ? [200, { backpack: row }] : [404, { error: 'No such backpack.' }];
  }
  if (parts.length === 1 && method === 'DELETE') return (await store.remove(owner, id)) ? [200, { ok: true }] : [404, { error: 'No such backpack.' }];
  if (parts.length === 2 && parts[1] === 'add' && method === 'POST') {
    const bp = await find();
    if (!bp) return [404, { error: 'No such backpack.' }];
    const r = B.addUnique(bp.items || [], Array.isArray(body.items) ? body.items : []);
    const full = r.items.length >= B.MAX_ITEMS && r.added + r.dup + r.bad < (body.items || []).length;
    const row = r.added ? await store.update(owner, id, { items: r.items }) : bp;
    return [200, { added: r.added, dup: r.dup, bad: r.bad, full, backpack: row }];
  }
  return [404, { error: 'Not found.' }];
}

// The optimizer on its own computer: every owner in one file.
function fileStore(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch (e) { return {}; } };
  const write = (all) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const t = file + '.tmp'; fs.writeFileSync(t, JSON.stringify(all)); fs.renameSync(t, file); };
  const mine = (all, owner) => (all[owner] = all[owner] || []);
  return {
    async list(owner) { return mine(read(), owner); },
    async create(owner, name, items) {
      const all = read();
      const row = { id: 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, items, updated: new Date().toISOString() };
      mine(all, owner).push(row); write(all);
      return row;
    },
    async update(owner, id, ch) {
      const all = read();
      const row = mine(all, owner).find((x) => x.id === id);
      if (!row) return null;
      Object.assign(row, ch, { updated: new Date().toISOString() }); write(all);
      return row;
    },
    async remove(owner, id) {
      const all = read();
      const list = mine(all, owner), i = list.findIndex((x) => x.id === id);
      if (i < 0) return false;
      list.splice(i, 1); write(all);
      return true;
    },
  };
}

module.exports = { handle, fileStore };
