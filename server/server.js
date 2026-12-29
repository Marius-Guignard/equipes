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
// ou un fichier turn.json à côté de server.js : {"urls":["turn:...","turns:..."],"username":"...","credential":"..."}
try {
  const t = JSON.parse(fs.readFileSync(path.join(__dirname, 'turn.json'), 'utf8'));
  if (t && t.urls && t.urls.length) ICE_SERVERS.push({ urls: [].concat(t.urls), username: t.username || '', credential: t.credential || '' });
} catch (e) { /* pas de relais configuré */ }
const FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');

// Fichiers envoyés (moins de 4 Go chacun), gardés sur le disque du serveur
const MAX_FILE = 4 * 1024 ** 3 - 1;
const FILES_DIR = process.env.FILES_DIR || path.join(path.dirname(FILE), 'fichiers');
fs.mkdirSync(FILES_DIR, { recursive: true });
for (const n of fs.readdirSync(FILES_DIR)) if (n.endsWith('.part')) fs.unlink(path.join(FILES_DIR, n), () => {});

const ADMIN = String(process.env.ADMIN || 'marius').trim().toLowerCase();   // compte qui reçoit les demandes de création
let db = { users: {}, messages: [], calls: [], files: {}, demandes: {}, acces: [] };
try {
  const d = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  db.users = d.users || {}; db.messages = d.messages || []; db.calls = d.calls || []; db.files = d.files || {}; db.demandes = d.demandes || {}; db.acces = d.acces || [];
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


// ---- Demandes de création de compte (depuis le site Marius-APPS) ----
const DAY = 86400000;
const demandeIp = new Map();
function postMsg(from, to, text, card) {
  const msg = { id: rid(), from, to, text, file: null, ts: Date.now() };
  if (card) msg.card = card;
  db.messages.push(msg);
  const a = db.users[from], b = db.users[to];
  if (a && !a.contacts.includes(to)) a.contacts.push(to);
  let nouveau = false;
  if (b && !b.contacts.includes(from)) { b.contacts.push(from); nouveau = true; }
  save();
  if (nouveau) { const cv = contactView(to, from); if (cv) { cv.unread = 0; sendTo(to, { type: 'contact', contact: cv }); } }
  sendTo(to, { type: 'msg', m: msg }); sendTo(from, { type: 'msg', m: card ? Object.assign({}, msg, { card: undefined }) : msg });
  return msg;
}
function cardOfN(dm) { return { id: dm.id + 'n', kind: 'mdpnew', ref: dm.id, st: dm.st === 'fait' ? 'fait' : 'ouvert' }; }
function cardOf(dm) { if (dm.kind === 'mdp') return { id: dm.id, kind: 'mdp', nom: dm.nom, prenom: dm.prenom, st: dm.st }; return { id: dm.id, nom: dm.nom, prenom: dm.prenom, tel: dm.tel, adresse: dm.adresse, email: dm.email, pays: dm.pays, equipes: dm.equipes, choix: dm.choix || '', st: dm.st }; }
function syncCard(dm) {
  const msg = db.messages.find(x => x.id === dm.mid); if (!msg) return;
  msg.card = cardOf(dm); save(); sendTo(ADMIN, { type: 'cardupd', id: dm.id, card: msg.card });
  if (dm.kind === 'mdp' && dm.mid2) { const m2 = db.messages.find(x => x.id === dm.mid2); if (m2) { m2.card = cardOfN(dm); save(); sendTo(dm.user, { type: 'cardupd', id: dm.id + 'n', card: m2.card }); } }
}
function cardAction(id, act) {
  const dm = db.demandes[id];
  if (!dm || dm.st !== 'attente') return sendTo(ADMIN, { type: 'error', msg: 'Demande déjà traitée.' });
  if (dm.kind === 'mdp') {
    const u2 = db.users[dm.user];
    if (act === 'accepter') {
      dm.st = 'acceptee'; dm.exp = Date.now() + DAY; save();
      if (u2) { const mm = postMsg(ADMIN, dm.user, '✅ Ta demande est acceptée. Choisis ton nouveau mot de passe.', cardOfN(dm)); dm.mid2 = mm.id; save(); }
      return syncCard(dm);
    }
    if (act === 'refuser') { dm.st = 'refusee'; save(); if (u2) postMsg(ADMIN, dm.user, '❌ Ton changement de mot de passe a été refusé.'); return syncCard(dm); }
    return;
  }
  if (act === 'accepter') { dm.choix = dm.choix === 'accepter' ? '' : 'accepter'; save(); return syncCard(dm); }
  if (act === 'refuser') { dm.choix = 'refuser'; commande('refuser', id); return syncCard(dm); }
  if (act === 'creer') {
    if (dm.choix !== 'accepter') return sendTo(ADMIN, { type: 'error', msg: 'Clique d\'abord sur Accepter.' });
    commande('accepter', id); dm.st = 'creee'; save(); return syncCard(dm);
  }
}
function demande(ws, m, ip) {
  const clean = (v, n) => String(v || '').trim().slice(0, n);
  const d = { nom: clean(m.nom, 60), prenom: clean(m.prenom, 60), tel: clean(m.tel, 30), adresse: clean(m.adresse, 160), email: clean(m.email, 120).toLowerCase(), pays: clean(m.pays, 60), equipes: !!m.equipes };
  const pw = String(m.pw || ''), siteHash = /^[a-f0-9]{64}$/.test(String(m.siteHash || '')) ? String(m.siteHash) : '';
  const non = msg => send(ws, { type: 'error', msg });
  const h = demandeIp.get(ip) || [];
  const recents = h.filter(t => Date.now() - t < 3600000);
  if (recents.length >= 3) return non('Trop de demandes, réessaie plus tard.');
  if (!d.nom || !d.prenom) return non('Remplis le nom et le prénom.');
  if (d.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email)) return non('Adresse e-mail invalide.');
  if (pw.length < 6 || pw.length > 100) return non('Mot de passe : 6 caractères minimum.');
  if (Object.values(db.demandes).filter(x => x.st === 'attente').length >= 50) return non('Trop de demandes en attente.');
  recents.push(Date.now()); demandeIp.set(ip, recents);
  let pre = d.prenom, n = 1;
  while (db.users[K(pre)]) pre = d.prenom + ' ' + d.nom.charAt(0).toUpperCase() + (n > 1 ? n : '') + '.', n++;
  const id = rid().slice(0, 8), salt = rid(), token = rid();
  const u = { pre, nom: d.nom, age: 0, ville: d.pays || '-', em: d.email || '-', salt, hash: hashPw(pw, salt), contacts: [], read: {}, tokens: [sha(token)], created: Date.now(), essai: true, viaSite: true, demande: id, exp: Date.now() + 7 * DAY };
  db.users[K(pre)] = u;
  db.demandes[id] = { id, ...d, user: K(pre), siteHash, st: 'attente', ts: Date.now() };
  save();
  attach(ws, u, token);
  send(ws, { type: 'demande_ok', id, admin: !!db.users[ADMIN] });
  const texte = 'Demande de création de compte pour le site Marius-APPS\nNom : ' + d.nom + '\nPrénom : ' + d.prenom + '\nAdresse : ' + (d.adresse || '(non donné)') + '\nE-mail : ' + (d.email || '(non donné)') + '\nTél : ' + (d.tel || '(non donné)') + '\nPays : ' + (d.pays || '(non donné)') + '\nCompte Équipes : ' + (d.equipes ? 'oui' : 'non');
  db.demandes[id].choix = '';
  if (db.users[ADMIN]) { const mm = postMsg(K(pre), ADMIN, texte, cardOf(db.demandes[id])); db.demandes[id].mid = mm.id; save(); }
}
function commande(cmd, id) {
  const dm = db.demandes[Object.keys(db.demandes).find(x => x.startsWith(id) && db.demandes[x].kind !== 'mdp') || ''];
  if (!dm || dm.st !== 'attente') return sendTo(ADMIN, { type: 'error', msg: 'Demande introuvable ou déjà traitée.' });
  const g = db.users[dm.user];
  if (cmd === 'refuser') {
    dm.st = 'refusee';
    if (g && g.essai) { postMsg(ADMIN, dm.user, '❌ Ta demande a été refusée.'); g.exp = Date.now() + 3600000; }
  } else {
    dm.st = 'acceptee';
    if (dm.siteHash) { db.acces = db.acces.filter(a => a.hash !== dm.siteHash); db.acces.push({ nom: dm.prenom + ' ' + dm.nom, prenom: dm.prenom, hash: dm.siteHash }); }
    if (g && g.essai) {
      if (dm.equipes) { delete g.essai; delete g.exp; delete g.demande; postMsg(ADMIN, dm.user, '✅ Ta demande est acceptée : ton compte Équipes est maintenant définitif. Connecte-toi avec le prénom « ' + g.pre + ' » et ton mot de passe.'); }
      else { g.exp = Date.now() + DAY; postMsg(ADMIN, dm.user, '✅ Ta demande est acceptée : tu peux maintenant entrer sur Marius-APPS avec ton mot de passe.'); }
    }
    sendTo(dm.user, { type: 'demande_acceptee', equipes: dm.equipes });
  }
  save(); syncCard(dm);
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
    case 'demande': return demande(ws, m, ip);
    case 'cxlogin': {   // Cubix : connexion par prénom seulement (accès limité à Cubix : pas de messages Équipes)
      if (blocked(ip)) return send(ws, { type: 'error', msg: 'Trop d’essais, réessaie dans une minute.' });
      const u = db.users[K(m.pre)];
      if (!u) { addFail(ip); return send(ws, { type: 'error', msg: 'Compte non existant.' }); }
      const k = K(u.pre); ws.k = k; ws.cxOnly = true;
      if (!online.has(k)) online.set(k, new Set());
      online.get(k).add(ws);
      return send(ws, { type: 'init', ice: ICE_SERVERS, me: { pre: u.pre }, contacts: [], calls: [] });
    }
    case 'login': {
      if (blocked(ip)) return send(ws, { type: 'error', msg: 'Trop d’essais, réessaie dans une minute.' });
      const u = db.users[K(m.pre)];
      if (!u) { addFail(ip); return send(ws, { type: 'error', msg: 'Compte non existant.' }); }
      if (!same(u.hash, hashPw(m.pw || '', u.salt))) { addFail(ip); return send(ws, { type: 'error', msg: 'Mot de passe incorrect.' }); }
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
  if (ws.cxOnly && !['cx', 'cxhere', 'cxwho'].includes(m.type)) return;   // session Cubix : rien d'autre

  switch (m.type) {
    case 'logout': {
      const h = sha(String(m.token || ''));
      u.tokens = (u.tokens || []).filter(t => t !== h); save();
      break;
    }
    case 'chpw': {
      if (blocked(ip)) return send(ws, { type: 'error', msg: 'Trop d’essais, réessaie dans une minute.' });
      if (u.essai) return send(ws, { type: 'error', msg: 'Pas de changement de mot de passe pendant l’essai.' });
      if (!same(u.hash, hashPw(String(m.old || ''), u.salt))) { addFail(ip); return send(ws, { type: 'error', msg: 'Mot de passe actuel incorrect.' }); }
      for (const o of Object.values(db.demandes)) if (o.kind === 'mdp' && o.user === k && (o.st === 'attente' || o.st === 'acceptee')) { o.st = 'annulee'; syncCard(o); }
      const id = rid().slice(0, 8);
      const dm = { id, kind: 'mdp', user: k, nom: u.nom, prenom: u.pre, st: 'attente', ts: Date.now() };
      db.demandes[id] = dm;
      if (k === ADMIN || !db.users[ADMIN]) { dm.st = 'acceptee'; dm.exp = Date.now() + 3600000; save(); return send(ws, { type: 'chpw_open', ref: id }); }
      const mm = postMsg(k, ADMIN, 'Demande de changement de mot de passe\nCompte : ' + u.pre + ' ' + u.nom + '\nMot de passe actuel : ********', cardOf(dm));
      dm.mid = mm.id; save();
      send(ws, { type: 'chpw_ok' });
      break;
    }
    case 'chpw2': {
      const dm = db.demandes[String(m.ref || '')], pw = String(m.pw || '');
      if (!dm || dm.kind !== 'mdp' || dm.user !== k || dm.st !== 'acceptee' || Date.now() > (dm.exp || 0)) return send(ws, { type: 'error', msg: 'Demande expirée ou déjà utilisée.' });
      if (pw.length < 6 || pw.length > 100) return send(ws, { type: 'error', msg: 'Nouveau mot de passe : 6 caractères minimum.' });
      u.salt = rid(); u.hash = hashPw(pw, u.salt); dm.st = 'fait'; save();
      send(ws, { type: 'chpw_ok', direct: true });
      syncCard(dm);
      break;
    }
    case 'add_contact': {
      if (u.essai) return send(ws, { type: 'error', msg: 'Pas de contacts pendant l’essai.' });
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
    case 'dl': {
      const f = db.files[String(m.id || '')];
      if (!f || !f.to || (f.owner !== k && f.to !== k)) return send(ws, { type: 'error', msg: 'Fichier introuvable.' });
      const ticket = rid();
      tickets.set(ticket, { id: String(m.id), exp: Date.now() + 10 * 60000 });
      return send(ws, { type: 'dl', id: String(m.id), ticket });
    }
    case 'msg': {
      const to = K(m.to), t = db.users[to];
      if (!t) return send(ws, { type: 'error', msg: 'Destinataire inconnu.' });
      if (u.essai && to !== ADMIN) return send(ws, { type: 'error', msg: 'Pendant l’essai, tu peux seulement écrire à l’administrateur.' });
      if (u.essai && m.file) return send(ws, { type: 'error', msg: 'Pas de fichier pendant l’essai.' });
      const text = String(m.text || '').slice(0, 4000);
      let file = null;
      if (m.file) {
        const f = db.files[String(m.file.id || '')];
        if (!f || f.owner !== k || f.to) return send(ws, { type: 'error', msg: 'Fichier introuvable : réessaie l’envoi.' });
        f.to = to;
        file = { id: String(m.file.id), name: f.name, size: f.size };
      }
      if (!text && !file) return;
      const msg = { id: rid(), from: k, to, text, file, ts: Date.now() };
      db.messages.push(msg);
      if (db.messages.length > 20000) {
        for (const o of db.messages.splice(0, db.messages.length - 20000)) if (o.file && o.file.id) dropFile(o.file.id);
      }
      let newForTarget = false;
      if (!u.contacts.includes(to)) { u.contacts.push(to); }
      if (!t.contacts.includes(k)) { t.contacts.push(k); newForTarget = true; }
      save();
      if (newForTarget) { const cv = contactView(to, k); cv.unread = 0; sendTo(to, { type: 'contact', contact: cv }); }
      sendTo(to, { type: 'msg', m: msg });
      sendTo(k, { type: 'msg', m: msg });
      if (k === ADMIN) { const c = /^\/(accepter|refuser)\s+([a-f0-9]{4,32})\s*$/i.exec(text.trim()); if (c) commande(c[1].toLowerCase(), c[2].toLowerCase()); }
      break;
    }
    case 'card': { if (k === ADMIN) cardAction(String(m.id || ''), String(m.act || '')); break; }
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
    case 'cxhere': { ws.cubix = true; break; }   // ce socket joue à Cubix
    case 'cxwho': {   // tous les comptes existants, avec leur état (Cubix / en ligne / hors ligne)
      const list = [];
      for (const ok in db.users) {
        if (ok === k) continue;
        let c = false; const set = online.get(ok); if (set) for (const w of set) if (w.cubix) c = true;
        list.push({ k: ok, pre: db.users[ok].pre, st: c ? 'cubix' : (set && set.size ? 'ligne' : 'hors') });
      }
      return send(ws, { type: 'cxlist', list });
    }
    case 'cx': {   // Cubix : simple relais entre joueurs connectés (invitation, positions, blocs, voix)
      const to = K(m.to);
      if (!to || to === k || !db.users[to]) return send(ws, { type: 'cx', from: to, data: { t: 'noaccount' } });
      if (!online.has(to)) return send(ws, { type: 'cx', from: to, data: { t: 'offline' } });
      return sendTo(to, { type: 'cx', from: k, name: u.pre, data: m.data });
    }
    case 'rtc': {
      const to = K(m.to), tu = db.users[to], d = m.data || {};
      if (!tu || to === k) return;
      if (u.essai && to !== ADMIN) return;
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

const tickets = new Map();   // billet de téléchargement -> { id, exp }
const upCount = new Map();  // envois en cours par personne

function dropFile(id) {
  delete db.files[id];
  fs.unlink(path.join(FILES_DIR, id), () => {});
}
function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'x-user, x-token, x-name, content-type');
}
function jr(res, code, o) {
  if (res.headersSent) return;
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'connection': code >= 400 ? 'close' : 'keep-alive' });
  res.end(JSON.stringify(o));
}
function authHttp(req) {
  let pre = ''; try { pre = decodeURIComponent(String(req.headers['x-user'] || '')); } catch (e) { }
  const u = db.users[K(pre)];
  if (!u || !(u.tokens || []).includes(sha(String(req.headers['x-token'] || '')))) return null;
  return K(u.pre);
}
function enoughSpace(size, cb) {
  fs.statfs(FILES_DIR, (err, st) => cb(err || st.bavail * st.bsize >= size + 1024 ** 3));
}
function handleCheck(req, res, url) {
  const k = authHttp(req); if (!k) return jr(res, 401, { error: 'Connexion requise.' });
  const size = +url.searchParams.get('size');
  if (!(size > 0)) return jr(res, 400, { error: 'Fichier vide.' });
  if (size > MAX_FILE) return jr(res, 413, { error: 'Fichier trop gros (moins de 4 Go).' });
  enoughSpace(size, ok => ok === true ? jr(res, 200, { ok: true }) : jr(res, 507, { error: 'Plus assez de place sur le serveur.' }));
}
function handleUpload(req, res) {
  const k = authHttp(req); if (!k) { req.resume(); return jr(res, 401, { error: 'Connexion requise.' }); }
  const size = +req.headers['content-length'];
  if (!(size > 0)) { req.resume(); return jr(res, 411, { error: 'Fichier vide ou taille inconnue.' }); }
  if (size > MAX_FILE) { req.resume(); return jr(res, 413, { error: 'Fichier trop gros (moins de 4 Go).' }); }
  if ((upCount.get(k) || 0) >= 3) { req.resume(); return jr(res, 429, { error: 'Trop d’envois en même temps.' }); }
  let name = 'fichier'; try { name = decodeURIComponent(String(req.headers['x-name'] || 'fichier')); } catch (e) { }
  name = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || 'fichier';
  enoughSpace(size, ok => {
    if (ok !== true) { req.resume(); return jr(res, 507, { error: 'Plus assez de place sur le serveur.' }); }
    const id = rid(), tmp = path.join(FILES_DIR, id + '.part'), out = fs.createWriteStream(tmp);
    upCount.set(k, (upCount.get(k) || 0) + 1);
    let got = 0, over = false, ended = false;
    const release = () => { if (ended) return; ended = true; upCount.set(k, Math.max(0, (upCount.get(k) || 1) - 1)); };
    const fail = (code, msg) => { release(); out.destroy(); fs.unlink(tmp, () => { }); jr(res, code, { error: msg }); };
    req.on('data', c => { got += c.length; if (got > size && !over) { over = true; req.unpipe(out); fail(413, 'Fichier trop gros.'); } });
    req.on('close', () => { if (!req.complete) fail(400, 'Envoi interrompu.'); });
    req.on('error', () => fail(400, 'Envoi interrompu.'));
    out.on('error', () => fail(500, 'Erreur d’écriture sur le serveur.'));
    out.on('finish', () => {
      if (over || ended) return;
      if (got !== size) return fail(400, 'Envoi incomplet.');
      fs.rename(tmp, path.join(FILES_DIR, id), err => {
        if (err) return fail(500, 'Erreur d’écriture sur le serveur.');
        release();
        db.files[id] = { owner: k, name, size, ts: Date.now(), to: null }; save();
        jr(res, 200, { id, name, size });
      });
    });
    req.pipe(out);
  });
}
function handleDownload(req, res, id, url) {
  const tk = tickets.get(url.searchParams.get('ticket') || '');
  if (!tk || tk.id !== id || tk.exp < Date.now()) return jr(res, 403, { error: 'Lien expiré : relance le téléchargement.' });
  const f = db.files[id]; if (!f) return jr(res, 404, { error: 'Fichier introuvable.' });
  const p = path.join(FILES_DIR, id);
  fs.stat(p, (err, st) => {
    if (err) return jr(res, 404, { error: 'Fichier introuvable.' });
    let start = 0, end = st.size - 1, code = 200;
    const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (r && (r[1] || r[2])) {
      if (r[1] === '') { start = Math.max(0, st.size - +r[2]); } else { start = +r[1]; if (r[2]) end = Math.min(end, +r[2]); }
      if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': 'bytes */' + st.size }); return res.end(); }
      code = 206;
    }
    const h = {
      'content-type': 'application/octet-stream', 'content-length': end - start + 1, 'accept-ranges': 'bytes',
      'content-disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(f.name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)),
    };
    if (code === 206) h['content-range'] = `bytes ${start}-${end}/${st.size}`;
    res.writeHead(code, h);
    fs.createReadStream(p, { start, end }).on('error', () => res.destroy()).pipe(res);
  });
}

// ---------- Adresse du serveur (page d'accueil + publication) ----------
const ADR_FILE = path.join(path.dirname(FILE), 'adresse.json');
function lanAddrs() {
  const out = [], ifs = require('os').networkInterfaces();
  for (const n in ifs) for (const i of ifs[n]) if (i.family === 'IPv4' && !i.internal) out.push('ws://' + i.address + ':' + PORT);
  const rank = a => /\/\/192\.168\./.test(a) ? 0 : /\/\/(10|172\.(1[6-9]|2\d|3[01]))\./.test(a) ? 1 : /\/\/100\./.test(a) ? 3 : 2;   // réseau local d'abord, Tailscale (100.x) en dernier
  return out.sort((a, b) => rank(a) - rank(b));
}
function adrGet() {
  try { const a = JSON.parse(fs.readFileSync(ADR_FILE, 'utf8').replace(/^\uFEFF/, '')); if (a && a.ws) return Object.assign(a, { alts: lanAddrs() }); } catch (e) {}
  const l = lanAddrs(); return { ws: l[0] || ('ws://localhost:' + PORT), auto: true, t: 0, alts: l };
}
function adrSet(w, auto) { const a = { ws: w, t: Date.now() }; if (auto) a.auto = true; fs.writeFileSync(ADR_FILE, JSON.stringify(a)); return a; }
function localReq(req) { const a = String(req.socket.remoteAddress || ''); return /^(::1|127\.|::ffff:127\.|::ffff:192\.168\.|::ffff:10\.|192\.168\.|10\.|::ffff:172\.(1[6-9]|2\d|3[01])\.|172\.(1[6-9]|2\d|3[01])\.|100\.)/.test(a); }
function esc(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function adrPage(req) {
  const a = adrGet(), lan = lanAddrs();
  const host = String(req.headers.host || '');
  const secure = String(req.headers['x-forwarded-proto'] || '') === 'https';
  const guess = secure ? 'wss://' + host : a.ws;
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Serveur Équipes</title>' +
  '<style>body{font:16px system-ui;background:#14213d;color:#fff;max-width:640px;margin:40px auto;padding:0 16px}h1{margin:0 0 4px}' +
  '.box{background:#1f3159;border-radius:12px;padding:16px;margin:16px 0}.big{font:700 22px monospace;word-break:break-all;color:#7fe0a0}' +
  'input{width:100%;box-sizing:border-box;padding:10px;border-radius:8px;border:0;font:16px monospace;margin:8px 0}' +
  'button{background:#3b82f6;color:#fff;border:0;border-radius:8px;padding:12px 18px;font:600 16px system-ui;cursor:pointer}small{opacity:.75}</style>' +
  '<h1>Serveur Équipes en marche ✅</h1><small>Cubix, Équipes et les sites lisent cette adresse tout seuls.</small>' +
  '<div class="box">Adresse publiée :<div class="big" id="cur">' + esc(a.ws) + '</div><small id="when">' + (a.t ? 'Publiée le ' + new Date(a.t).toLocaleString('fr-FR') : 'Détectée automatiquement (réseau local)') + '</small></div>' +
  '<div class="box"><b>Publier l’adresse</b><br><small>Mets l’adresse que les autres doivent utiliser (ex. wss://mon-pc.ts.net pour Internet).' + (lan.length ? ' Réseau local : ' + esc(lan.join(' · ')) : '') + '</small>' +
  '<input id="w" value="' + esc(guess) + '"><button onclick="pub()">📡 Publier l’adresse</button> <small id="msg"></small></div>' +
  '<script>async function pub(){const w=document.getElementById("w").value.trim();const r=await fetch("/adresse",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ws:w})});const j=await r.json();' +
  'document.getElementById("msg").textContent=r.ok?"Publiée ✔":(j.msg||"Erreur");if(r.ok){document.getElementById("cur").textContent=j.ws;document.getElementById("when").textContent="Publiée à l’instant"}}</script>';
}

const server = http.createServer((req, res) => {
  cors(res);
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  let url; try { url = new URL(req.url, 'http://x'); } catch (e) { return jr(res, 400, {}); }
  if (req.method === 'PUT' && url.pathname === '/upload') return handleUpload(req, res);
  if (req.method === 'GET' && url.pathname === '/check') return handleCheck(req, res, url);
  if (req.method === 'GET' && url.pathname === '/acces') return jr(res, 200, { users: db.acces });
  const m = /^\/file\/([a-f0-9]{32})$/.exec(url.pathname);
  if (req.method === 'GET' && m) return handleDownload(req, res, m[1], url);
  if (req.method === 'GET' && url.pathname === '/adresse') return jr(res, 200, adrGet());
  if (req.method === 'POST' && url.pathname === '/adresse') {
    if (!localReq(req)) return jr(res, 403, { msg: 'Publication réservée au réseau local.' });
    let b = ''; req.on('data', d => { b += d; if (b.length > 2000) req.destroy(); });
    return req.on('end', () => {
      let w = ''; try { w = String(JSON.parse(b).ws || '').trim(); } catch (e) {}
      if (!/^wss?:\/\/[^\s\/]+(:\d+)?\/?$/i.test(w)) return jr(res, 400, { msg: 'Adresse invalide (ws://… ou wss://…).' });
      jr(res, 200, adrSet(w.replace(/\/$/, '')));
    });
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  res.end(adrPage(req));
});
server.requestTimeout = 0;   // les gros envois peuvent durer longtemps
server.timeout = 0;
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
      if (!ws.cxOnly) broadcast({ type: 'presence', pre: k, online: false });
      for (const [pk, e] of [...active]) {
        if (e.from === k || e.to === k) { finishCall(e, e.from === k ? 'cancelled' : 'missed'); sendTo(e.from === k ? e.to : e.from, { type: 'rtc', from: k, data: { t: 'end' } }); }
      }
    } }
  });
});

setInterval(() => {
  const now = Date.now();
  for (const [k, u] of Object.entries(db.users)) if (u.essai && u.exp && u.exp < now) {
    delete db.users[k]; const set = online.get(k); if (set) for (const w of set) w.close();
    for (const x of Object.values(db.users)) x.contacts = (x.contacts || []).filter(c => c !== k);
    save();
  }
  for (const [t, v] of tickets) if (v.exp < now) tickets.delete(t);
  let ch = false;
  for (const [id, f] of Object.entries(db.files)) if (!f.to && f.ts < now - 3600000) { dropFile(id); ch = true; }   // envoyés mais jamais joints à un message
  if (ch) save();
}, 600000);

setInterval(() => {
  for (const ws of wss.clients) { if (!ws.isAlive) { ws.terminate(); continue; } ws.isAlive = false; ws.ping(); }
}, 30000);

function adrBanner() {
  const a = adrGet();
  console.log('\n==================================================');
  console.log('  SERVEUR ÉQUIPES — port ' + PORT);
  console.log('  Adresse publiée : ' + a.ws + (a.t ? '' : '  (détectée automatiquement)'));
  const l = lanAddrs(); if (l.length) console.log('  Réseau local    : ' + l.join('  '));
  console.log('  Cubix, Équipes et les sites la lisent tout seuls.');
  console.log('  Touches :  1 = publier l\'adresse affichée');
  console.log('             2 = publier une autre adresse (ex. wss://mon-pc.ts.net)');
  console.log('==================================================\n');
}
server.listen(PORT, () => {
  console.log('Serveur Équipes prêt sur le port ' + PORT);
  { let old = null; try { old = JSON.parse(fs.readFileSync(ADR_FILE, 'utf8').replace(/^\uFEFF/, '')); } catch (e) {}
    if (!old || old.auto || /\/\/100\./.test(old.ws || '')) { try { adrSet(lanAddrs()[0] || ('ws://localhost:' + PORT), true); } catch (e) {} } }   // publication automatique au démarrage (réseau local en priorité)
  adrBanner();
  if (!process.stdin.isTTY) return;
  const rl = require('readline').createInterface({ input: process.stdin });
  let mode = '';
  rl.on('line', ln => {
    const t = ln.trim();
    if (mode === 'saisie') {
      mode = '';
      if (!/^wss?:\/\/[^\s\/]+(:\d+)?\/?$/i.test(t)) { console.log('Adresse invalide (ws://… ou wss://…).'); return; }
      adrSet(t.replace(/\/$/, '')); console.log('✔ Adresse publiée : ' + t); return adrBanner();
    }
    if (t === '1') { const a = adrSet(adrGet().ws); console.log('✔ Adresse publiée : ' + a.ws); adrBanner(); }
    else if (t === '2') { mode = 'saisie'; console.log('Tape l\'adresse puis Entrée :'); }
  });
});
