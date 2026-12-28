// Stand-in for the claude.ai artifact runtime: window.claude.use('db' | 'user'), backed by mockserver.py.
// window.__MOCK = { uid, write, owner, signedOut, noRoom } is set by an earlier init script.
// room: presence-only stand-in (lobby + named rooms) polled from the server; each page is one peer.
(() => {
  const M = window.__MOCK || {};
  if (M.none) return;
  const base = location.origin;
  const meta = { fromCache: false, hasPendingWrites: false };
  const snap = (id, exists, data) => {
    const body = data ? Object.freeze(JSON.parse(JSON.stringify(data))) : undefined;
    return { id, exists, data: () => body, metadata: meta };
  };
  const q = p => encodeURIComponent(p);
  function docRef(path) {
    const id = path.split('/').pop();
    return {
      id, path,
      async get() { const r = await (await fetch(base + '/__db/doc?path=' + q(path))).json(); return snap(id, r.exists, r.data); },
      async set(data) {
        const r = await fetch(base + '/__db/doc?path=' + q(path) + '&uid=' + q(M.uid || ''), { method: 'POST', body: JSON.stringify(data) });
        if (!r.ok) throw await r.json();
        window.__writes = (window.__writes || 0) + 1;
      },
      async update(data) { const cur = await this.get(); if (!cur.exists) throw { code: 'invalid_argument', message: 'missing' }; return this.set(Object.assign({}, cur.data(), data)); },
      async delete() { return this.set({}); },
      onSnapshot(next) {
        let stop = false, last = '';
        const tick = async () => {
          if (stop) return;
          try { const s = await this.get(); const k = JSON.stringify([s.exists, s.data()]); if (k !== last) { last = k; next(s); } } catch (e) { /* keep polling */ }
          setTimeout(tick, 300);
        };
        tick();
        return () => { stop = true; };
      },
      collection(sub) { return collRef(path + '/' + sub); }
    };
  }
  function query(path, filters) {
    return {
      where(f, op, v) { return Object.assign(query(path, filters.concat([[f, op, v]])), { path }); },
      orderBy() { return this; },
      limit() { return this; },
      async get() {
        const rows = await (await fetch(base + '/__db/list?path=' + q(path))).json();
        const docs = rows.filter(r => filters.every(([f, op, v]) => op === '==' ? r.data[f] === v : true)).map(r => snap(r.id, true, r.data));
        return { docs, size: docs.length, empty: !docs.length, docChanges: () => [], metadata: meta };
      },
      onSnapshot(next) {
        let stop = false, last = '';
        const tick = async () => {
          if (stop) return;
          try { const s = await this.get(); const k = JSON.stringify(s.docs.map(d => [d.id, d.data()])); if (k !== last) { last = k; next(s); } } catch (e) { /* keep polling */ }
          setTimeout(tick, 300);
        };
        tick();
        return () => { stop = true; };
      }
    };
  }
  function collRef(path) {
    return Object.assign(query(path, []), { path, doc: id => docRef(path + '/' + (id || Math.random().toString(36).slice(2))), add: async d => { const r = docRef(path + '/' + Math.random().toString(36).slice(2)); await r.set(d); return r; } });
  }
  const db = Object.freeze({ doc: docRef, collection: collRef });
  const user = Object.freeze({
    id: async () => M.uid || null,
    me: async () => ({ id: M.uid }),
    isOwner: async () => !!M.owner,
    canEdit: async () => !!M.owner,
    can: async n => (n === 'data.write' ? !!M.write : null),
    profiles: async () => ({})
  });
  const PEER = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  const err = (code, message) => Object.assign(new Error(message || code), { code });
  const rooms = new Map();
  window.__roomLog = [];
  function makeRoom(name) {
    let pres = {}, snap = Object.freeze([]), left = false, first = true;
    const cache = new Map(), listeners = new Set();
    const url = (path) => base + '/__room/' + path + '?room=' + q(name) + '&peer=' + q(PEER) + '&uid=' + q(M.uid || '');
    const push = () => fetch(url('presence'), { method: 'POST', body: JSON.stringify(pres) }).catch(() => {});
    async function poll() {
      if (left) return;
      try {
        const rows = await (await fetch(url('peers'))).json();
        if (left) return;
        const next = rows.map(r => {
          const k = JSON.stringify(r.presence), old = cache.get(r.peer);
          if (old && old.k === k) return old.p;
          const p = Object.freeze({ peer: r.peer, by: r.uid, isMe: !!M.uid && r.uid === M.uid, sameTab: r.peer === PEER, kind: 'viewer', guest: false,
            presence: Object.freeze(JSON.parse(k)), updatedAt: Date.now() });
          cache.set(r.peer, { k, p }); return p;
        });
        const prev = new Map(snap.map(p => [p.peer, p]));
        const joined = next.filter(p => !prev.has(p.peer));
        const gone = snap.filter(p => !next.some(n => n.peer === p.peer));
        const updated = next.filter(p => prev.has(p.peer) && prev.get(p.peer) !== p);
        if (first || joined.length || gone.length || updated.length) {
          first = false; snap = Object.freeze(next); gone.forEach(p => cache.delete(p.peer));
          const ch = Object.freeze({ peers: snap, joined, left: gone, updated });
          listeners.forEach(fn => { try { fn(ch); } catch (e) { setTimeout(() => { throw e; }); } });
        }
      } catch (e) { /* keep polling */ }
      setTimeout(poll, 150);
    }
    const api = {
      name,
      presence(patch) {
        if (left) return Promise.reject(err('invalid_argument', 'left'));
        const merged = Object.assign({}, pres);
        for (const [k, v] of Object.entries(patch || {})) { if (v === null) delete merged[k]; else merged[k] = v; }
        if (new TextEncoder().encode(JSON.stringify(merged)).length > 4096) return Promise.reject(err('invalid_argument', 'presence over 4 KiB'));
        pres = merged; window.__roomLog.push([name, JSON.stringify(patch)]); push(); return Promise.resolve();
      },
      peers: () => snap,
      onPeers(fn) { listeners.add(fn); if (!first) Promise.resolve().then(() => fn({ peers: snap, joined: snap, left: [], updated: [] })); return () => listeners.delete(fn); },
      onConnection(fn) { setTimeout(() => fn(true), 30); return () => {}; },
      connected: () => true,
      emit: () => Promise.reject(err('not_permitted', 'topics are admin-only')),
      on: () => () => {},
      async leave() { left = true; listeners.clear(); rooms.delete(name); await fetch(url('leave'), { method: 'POST', body: '{}' }).catch(() => {}); }
    };
    push().then(poll);
    return api;
  }
  const lobby = () => rooms.get('') || (rooms.set('', makeRoom('__lobby')), rooms.get(''));
  const roomNs = () => {
    const l = lobby();
    return Object.freeze(Object.assign({}, l, {
      leave: undefined,
      async join(n) {
        if (!/^[a-z0-9][a-z0-9_.-]{0,47}$/.test(n)) throw err('invalid_argument', 'room name');
        if (M.noJoin) throw err('not_permitted', 'named rooms off');
        if (!rooms.has(n)) rooms.set(n, makeRoom(n));
        await new Promise(r => setTimeout(r, 40));
        return rooms.get(n);
      },
      sendToClaudeSession: () => Promise.reject(err('claude_unavailable')),
      canSendToClaudeSession: async () => 'no_session'
    }));
  };
  let ns = null;
  window.claude = Object.freeze({
    use: name => new Promise(res => setTimeout(() => res(M.signedOut ? null : name === 'db' ? db : name === 'user' ? user
      : name === 'room' ? (M.noRoom ? null : (ns || (ns = roomNs()))) : null), 60))
  });
})();
