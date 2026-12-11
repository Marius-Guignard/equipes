'use strict';
// Serveur Équipes : comptes, contacts, messages, appels (signalisation WebRTC)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || 8080;
// Relais d'appels (TURN) facultatif : variables TURN_URLS (séparées par des virgules), TURN_USER, TURN_PASS
const ICE_SERVERS = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
if (process.env.TURN_URLS) ICE_SERVERS.push({ urls: process.env.TURN_URLS.split(',').map(x => x.trim()).filter(Boolean), username: process.env.TURN_USER || '', credential: process.env.TURN_PASS || '' });
const FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');

let db = { users: {}, messages: [], calls: [] };
try {
  const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  db.users = d.users || {}; db.messages = d.messages || []; db.calls = d.calls || [];
} catch (e) { /* premier lancement */ }

let saveTimer = null;
function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const tmp = FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), err => { if (!err) fs.rename(tmp, FILE, () => {}); });
  }, 400);
}

const K = s => String(s || '').trim().toLowerCase();
const rid = () => crypto.randomBytes(16).toString('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 32).toString('hex');
const same = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const online = new Map();   // clé -> Set de sockets
const active = new Map();   // appels en sonnerie : "a|b" -> entrée
const pairKey = (a, b) => [a, b].sort().join('|');

function send(ws, o) { if (ws.readyState === 1) ws.send(JSON.stringify(o)); }
function sendTo(k, o) { const s = online.get(k); if (s) for (const w of s) send(w, o); }
function broadcast(o) { for (const s of online.values()) for (const w of s) send(w, o); }

const pubOf = u => ({ pre: u.pre, nom: u.nom, ville: u.ville });
function lastMsg(a, b) {
  for (let i = db.messages.length - 1; i >= 0; i--) {
    const m = db.messages[i];
    if ((m.from === a && m.to === b) || (m.from === b && m.to === a))
      return { text: m.text || (m.file ? '📎 ' + m.file.name : ''), ts: m.ts };
  }
  return null;
}
function unread(me, o) {
  const r = ((db.users[me] || {}).read || {})[o] || 0;
  let n = 0;
  for (const m of db.messages) if (m.from === o && m.to === me && m.ts > r) n++;
  return n;
}
function contactView(me, c) {
  const o = db.users[c]; if (!o) return null;
  return { ...pubOf(o), online: online.has(c), unread: unread(me, c), last: lastMsg(me, c) };
}
const callView = c => ({ id: c.id, from: c.from, to: c.to, fromName: c.fromName, toName: c.toName, kind: c.kind, st: c.st, ts: c.ts });

function finishCall(entry, st) {
  entry.st = st;
  active.delete(pairKey(entry.from, entry.to));
  db.calls.push(entry);
  if (db.calls.length > 5000) db.calls.splice(0, db.calls.length - 5000);
  save();
  const v = { type: 'call_log', call: callView(entry) };
  sendTo(entry.from, v); sendTo(entry.to, v);
}

const fails = new Map();
const blocked = ip => { const f = fails.get(ip); return f && f.n >= 8 && Date.now() - f.t < 60000; };
function addFail(ip) {
  const f = fails.get(ip) || { n: 0, t: 0 };
  if (Date.now() - f.t > 60000) f.n = 0;
  f.n++; f.t = Date.now(); fails.set(ip, f);
}

function attach(ws, u, token) {
  const k = K(u.pre);
  ws.k = k;
  if (!online.has(k)) online.set(k, new Set());
  const first = online.get(k).size === 0;
  online.get(k).add(ws);
  const contacts = (u.contacts || []).map(c => contactView(k, c)).filter(Boolean);
  const calls = db.calls.filter(c => c.from === k || c.to === k).slice(-100).map(callView);
  send(ws, { type: 'init', ice: ICE_SERVERS, token, me: { pre: u.pre, nom: u.nom, age: u.age, ville: u.ville, em: u.em }, contacts, calls });
  if (first) broadcast({ type: 'presence', pre: k, online: true });
}

function handle(ws, m, ip) {
  switch (m.type) {
    case 'signup': {
      if (blocked(ip)) return send(ws, { type: 'error', msg: 'Trop d’essais, réessaie dans une minute.' });
      const nom = String(m.nom || '').trim().slice(0, 40), pre = String(m.pre || '').trim().slice(0, 40);
      const ville = String(m.ville || '').trim().slice(0, 60), em = String(m.em || '').trim().toLowerCase().slice(0, 120);
      const age = parseInt(m.age, 10), pw = String(m.pw || '');
      if (!nom || !pre || !ville || !em || !pw) return send(ws, { type: 'error', msg: 'Tous les champs sont obligatoires.' });
      if (!(age >= 1 && age <= 120)) return send(ws, { type: 'error', msg: 'Âge invalide.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) return send(ws, { type: 'error', msg: 'Adresse e-mail invalide.' });
      if (pw.length < 6 || pw.length > 100) return send(ws, { type: 'error', msg: 'Mot de passe : 6 caractères minimum.' });
      const k = K(pre);
      if (db.users[k]) return send(ws, { type: 'error', msg: 'Un compte existe déjà avec ce prénom.' });
      const salt = rid();
      const token = rid();
      const u = { pre, nom, age, ville, em, salt, hash: hashPw(pw, salt), contacts: [], read: {}, tokens: [sha(token)], created: Date.now() };
      db.users[k] = u; save();
      return attach(ws, u, token);
    }
    case 'login': {
      if (blocked(ip)) return send(ws, { type: 'error', msg: 'Trop d’essais, réessaie dans une minute.' });
      const u = db.users[K(m.pre)];
      if (!u || !same(u.hash, hashPw(m.pw || '', u.salt))) { addFail(ip); return send(ws, { type: 'error', msg: 'Prénom ou mot de passe incorrect.' }); }
      const token = rid();
      u.tokens = (u.tokens || []).concat(sha(token)).slice(-5); save();
      return attach(ws, u, token);
    }
    case 'resume': {
      const u = db.users[K(m.pre)];
      if (!u || !(u.tokens || []).includes(sha(String(m.token || '')))) return send(ws, { type: 'resume_failed' });
      return attach(ws, u, m.token);
    }
  }

  const k = ws.k;
  if (!k) return;
  const u = db.users[k];
  if (!u) return;

  switch (m.type) {
    case 'logout': {
      const h = sha(String(m.token || ''));
      u.tokens = (u.tokens || []).filter(t => t !== h); save();
      break;
    }
    case 'add_contact': {
      const c = K(m.pre);
      if (!db.users[c]) return send(ws, { type: 'error', msg: 'Aucun utilisateur avec ce prénom.' });
      if (c === k) return send(ws, { type: 'error', msg: 'C’est ton propre compte !' });
      if (!u.contacts.includes(c)) { u.contacts.push(c); save(); }
      sendTo(k, { type: 'contact', contact: contactView(k, c) });
      break;
    }
    case 'del_contact': {
      const c = K(m.pre);
      u.contacts = u.contacts.filter(x => x !== c); save();
      sendTo(k, { type: 'contact_removed', pre: c });
      break;
    }
    case 'msg': {
      const to = K(m.to), t = db.users[to];
      if (!t) return send(ws, { type: 'error', msg: 'Destinataire inconnu.' });
      const text = String(m.text || '').slice(0, 4000);
      let file = null;
      if (m.file && typeof m.file.data === 'string') {
        if (m.file.data.length > 2.2e6) return send(ws, { type: 'error', msg: 'Fichier trop gros (1,5 Mo maximum).' });
        file = { name: String(m.file.name || 'fichier').slice(0, 120), size: +m.file.size || 0, data: m.file.data };
      }
      if (!text && !file) return;
      const msg = { id: rid(), from: k, to, text, file, ts: Date.now() };
      db.messages.push(msg);
      if (db.messages.length > 20000) db.messages.splice(0, db.messages.length - 20000);
      let newForTarget = false;
      if (!u.contacts.includes(to)) { u.contacts.push(to); }
      if (!t.contacts.includes(k)) { t.contacts.push(k); newForTarget = true; }
      save();
      if (newForTarget) { const cv = contactView(to, k); cv.unread = 0; sendTo(to, { type: 'contact', contact: cv }); }
      sendTo(to, { type: 'msg', m: msg });
      sendTo(k, { type: 'msg', m: msg });
      break;
    }
    case 'history': {
      const c = K(m.with);
      const msgs = db.messages.filter(x => (x.from === k && x.to === c) || (x.from === c && x.to === k)).slice(-200);
      u.read = u.read || {}; u.read[c] = Date.now(); save();
      send(ws, { type: 'history', with: c, msgs });
      break;
    }
    case 'read': {
      u.read = u.read || {}; u.read[K(m.with)] = Date.now(); save();
      break;
    }
    case 'rtc': {
      const to = K(m.to), tu = db.users[to], d = m.data || {};
      if (!tu || to === k) return;
      const pk = pairKey(k, to);
      if (d.t === 'invite') {
        const entry = { id: rid(), from: k, to, fromName: u.pre, toName: tu.pre, kind: d.kind === 'video' ? 'video' : 'audio', ts: Date.now(), st: 'ringing' };
        if (!online.has(to)) { finishCall(entry, 'missed'); return send(ws, { type: 'rtc', from: to, data: { t: 'offline' } }); }
        active.set(pk, entry);
        return sendTo(to, { type: 'rtc', from: k, name: u.pre, data: d });
      }
      const entry = active.get(pk);
      if (entry) {
        if (d.t === 'accept') finishCall(entry, 'ok');
        else if (d.t === 'refuse') finishCall(entry, 'refused');
        else if (d.t === 'cancel') finishCall(entry, d.timeout ? 'missed' : 'cancelled');
      }
      sendTo(to, { type: 'rtc', from: k, name: u.pre, data: d });
      break;
    }
  }
}

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('Serveur Équipes en marche.');
});
const wss = new WebSocketServer({ server, maxPayload: 4 * 1024 * 1024 });

wss.on('connection', (ws, req) => {
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  ws.on('message', raw => {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    try { handle(ws, m, ip); } catch (e) { console.error(e); }
  });
  ws.on('close', () => {
    const k = ws.k; if (!k) return;
    const set = online.get(k);
    if (set) { set.delete(ws); if (!set.size) {
      online.delete(k);
      broadcast({ type: 'presence', pre: k, online: false });
      for (const [pk, e] of [...active]) {
        if (e.from === k || e.to === k) { finishCall(e, e.from === k ? 'cancelled' : 'missed'); sendTo(e.from === k ? e.to : e.from, { type: 'rtc', from: k, data: { t: 'end' } }); }
      }
    } }
  });
});

setInterval(() => {
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 30000);

server.listen(PORT, () => console.log('Serveur Équipes prêt sur le port ' + PORT));
