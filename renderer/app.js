'use strict';
/* ====== utilitaires ====== */
const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const K = s => String(s || '').trim().toLowerCase();
const COL = ['#3b6fd8', '#ff3b30', '#c9a227', '#2f8f6b', '#8a6fd6', '#d9534f', '#3b9dd8', '#e08a1e', '#2aa198', '#b05bd8'];
const colorOf = k => COL[[...K(k)].reduce((a, c) => a + c.charCodeAt(0), 0) % COL.length];
const ini = c => ((c.pre || '?')[0] + ((c.nom || c.pre || '')[c.nom ? 0 : 1] || '')).toUpperCase();
const full = c => c.pre + (c.nom ? ' ' + c.nom : '');
const hm = ts => new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const av = c => `<div class="av" style="background:${colorOf(c.pre)}">${esc(ini(c))}</div>`;
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } },
  del: k => { try { localStorage.removeItem(k); } catch (e) { } }
};
let toastT = null;
function toast(m) { const t = $('#toast'); t.textContent = m; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => t.style.display = 'none', 3500); }

/* ====== état ====== */
let me = null, meKey = null, token = null, ws = null, loggedIn = false;
const contacts = new Map();   // clé -> {pre,nom,ville,online,unread,last}
let calls = [], chats = {}, cur = null, view = 'home', globalMute = false;

/* ====== réseau ====== */
const CFG = window.EQUIPES_CONFIG || {};
function serverUrl() { return CFG.server || $('#srvurl').value.trim() || 'ws://localhost:8080'; }
function tx(o) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); }
function connect() {
  return new Promise((res, rej) => {
    let url = serverUrl();
    if (!/^wss?:\/\//.test(url)) url = 'ws://' + url;
    let w;
    try { w = new WebSocket(url); } catch (e) { return rej(new Error('Adresse du serveur invalide.')); }
    const to = setTimeout(() => { try { w.close(); } catch (e) { } rej(new Error('Serveur injoignable.')); }, 7000);
    w.onopen = () => { clearTimeout(to); ws = w; LS.set('server', url); res(); };
    w.onerror = () => { clearTimeout(to); rej(new Error('Serveur injoignable.')); };
    w.onmessage = e => { try { onMsg(JSON.parse(e.data)); } catch (x) { console.error(x); } };
    w.onclose = () => { if (ws === w) { ws = null; onClosed(); } };
  });
}
let reconT = null;
function onClosed() {
  if (!loggedIn) return;
  toast('Connexion perdue… reconnexion');
  clearTimeout(reconT);
  reconT = setTimeout(async function retry() {
    try { await connect(); tx({ type: 'resume', pre: me.pre, token }); }
    catch (e) { reconT = setTimeout(retry, 3000); }
  }, 2000);
}
function aerr(m) { const e = $('#aerr'); e.textContent = m || ''; e.style.display = m ? 'block' : 'none'; }

function onMsg(m) {
  switch (m.type) {
    case 'error': if ($('#auth').classList.contains('on')) aerr(m.msg); else toast(m.msg); break;
    case 'resume_failed': LS.del('token'); loggedIn = false; token = null; $('#auth').classList.add('on'); break;
    case 'init': {
      if (m.ice && m.ice.length) ICE.iceServers = m.ice;
      token = m.token; me = m.me; meKey = K(me.pre);
      LS.set('token', token); LS.set('pre', me.pre);
      try { if (window.AndroidBridge) AndroidBridge.save(serverUrl(), me.pre, token); } catch (e) { }
      contacts.clear(); m.contacts.forEach(c => contacts.set(K(c.pre), c));
      calls = m.calls; chats = {}; loggedIn = true; aerr('');
      $('#auth').classList.remove('on');
      if (view == 'conv' && cur && contacts.has(cur)) tx({ type: 'history', with: cur });
      show(view == 'auth' ? 'home' : view);
      if (window.__inv) { const i = window.__inv; window.__inv = null; if (Date.now() - i.ts < 40000) onRtc(i.from, { t: 'invite', kind: i.kind }, i.name); }
      break;
    }
    case 'contact': { const c = m.contact; const old = contacts.get(K(c.pre)); contacts.set(K(c.pre), Object.assign(old || {}, c)); render(); break; }
    case 'contact_removed': contacts.delete(K(m.pre)); if (cur == K(m.pre)) { cur = null; } show(view); break;
    case 'presence': { const c = contacts.get(K(m.pre)); if (c) { c.online = m.online; render(); if (cur == K(m.pre)) head(); } break; }
    case 'chpw_ok': toast(m.direct ? 'Mot de passe changé.' : 'Demande envoyée à l’administrateur.'); break;
    case 'chpw_open': nouveauMdp(m.ref); break;
    case 'cardupd': { for (const k in chats) chats[k].forEach(x => { if (x.card && x.card.id == m.id) x.card = m.card; }); draw(); break; }
    case 'history': chats[m.with] = m.msgs; if (cur == m.with) draw(); break;
    case 'dl': {
      const a = document.createElement('a');
      a.href = httpBase() + '/file/' + m.id + '?ticket=' + m.ticket; a.download = '';
      document.body.appendChild(a); a.click(); a.remove(); toast('Téléchargement lancé.');
      break;
    }
    case 'msg': {
      const x = m.m, other = x.from == meKey ? x.to : x.from;
      if (chats[other]) chats[other].push(x);
      const c = contacts.get(other);
      if (c) c.last = { text: x.text || (x.file ? '📎 ' + x.file.name : ''), ts: x.ts };
      if (x.from != meKey) {
        if (view == 'conv' && cur == other) { tx({ type: 'read', with: other }); }
        else { if (c) c.unread = (c.unread || 0) + 1; }
        ringMsg();
      }
      if (cur == other) draw();
      render();
      break;
    }
    case 'call_log': calls.push(m.call); if (view == 'calls' || view == 'video') render(); break;
    case 'rtc': onRtc(m.from, m.data, m.name); break;
  }
}

/* ====== affichage ====== */
let setSub = '';
function show(v) {
  view = v;
  if (v != 'set') setSub = '';
  $('#bg').src = v == 'set' && setSub == 'ring' ? 'parametres.jpg' : 'accueil.jpg';
  $('#spanel').style.display = v == 'set' && setSub != 'ring' ? 'block' : 'none';
  $('#cvpanel').style.display = v == 'conv' ? 'block' : 'none';
  $('#chat').style.display = v == 'conv' && cur ? 'flex' : 'none';
  $('#cpanel').style.display = v == 'contacts' ? 'block' : 'none';
  $('#hpanel').style.display = v == 'calls' || v == 'video' ? 'block' : 'none';
  $('#setui').style.display = v == 'set' && setSub == 'ring' ? 'block' : 'none';
  $('#q').value = ''; $('#res').style.display = 'none';
  $('#q').placeholder = v == 'calls' || v == 'video' ? 'chercher un appel…' : v == 'conv' || v == 'set' ? 'chercher une discussion…' : 'chercher un contact…';
  if (v == 'conv' && cur) head();
  render();
}
function filtered() {
  const q = K($('#q').value);
  return [...contacts.values()].filter(c => K(full(c)).includes(q));
}
function render() {
  if (!loggedIn) return;
  const tot = [...contacts.values()].reduce((a, c) => a + (c.unread || 0), 0);
  const b = $('#badge'); b.style.display = tot ? 'grid' : 'none'; b.textContent = tot;
  if (view == 'conv') renderConv();
  else if (view == 'contacts') renderContacts();
  else if (view == 'calls' || view == 'video') renderHist();
  else if (view == 'set') { if (setSub == 'ring') refreshTones(); else renderSet(); }
}
function renderConv() {
  const L = filtered().sort((a, b) => ((b.last || {}).ts || 0) - ((a.last || {}).ts || 0) || full(a).localeCompare(full(b)));
  $('#cvlist').innerHTML = L.map(c => `<button class="cvr ${K(c.pre) == cur ? 'on' : ''}" data-k="${esc(K(c.pre))}">${av(c)}<b>${esc(full(c))}</b>${c.unread ? `<span class="nb">${c.unread}</span>` : ''}</button>`).join('') || '<p>Aucune discussion. Ajoute un contact !</p>';
  $('#cvlist').querySelectorAll('.cvr').forEach(b => b.onclick = () => openChat(b.dataset.k));
}
function head() {
  const c = contacts.get(cur); if (!c) return;
  $('#cav').outerHTML = `<div class="av" id="cav" style="background:${colorOf(c.pre)}">${esc(ini(c))}</div>`;
  $('#cn').textContent = full(c);
  $('#cs').textContent = c.online ? 'en ligne' : 'hors ligne';
}
function openChat(k) {
  if (!contacts.has(k)) return;
  cur = k; const c = contacts.get(k); c.unread = 0;
  view = 'conv';
  if (!chats[k]) tx({ type: 'history', with: k }); else tx({ type: 'read', with: k });
  show('conv'); draw();
}
function fsize(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' Ko' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' Mo' : (n / 1073741824).toFixed(2) + ' Go'; }
function draw() {
  const M = chats[cur] || [];
  $('#msgs').innerHTML = M.map(m => {
    const mine = m.from == meKey;
    const f = !m.file ? '' : m.file.id
      ? `<div><a href="#" class="dl" data-id="${esc(m.file.id)}">📎 ${esc(m.file.name)} (${fsize(m.file.size)})</a></div>`
      : `<div><a href="${m.file.data}" download="${esc(m.file.name)}">📎 ${esc(m.file.name)} (${fsize(m.file.size)})</a></div>`;
    if (m.card && !mine && m.card.kind == 'mdpnew') {
      const c = m.card;
      return `<div class="m dcard ${c.st == 'fait' ? 'done' : ''}"><div class="ct">Ta demande est acceptée : choisis ton nouveau mot de passe</div>${c.st == 'fait' ? '<div class="cs">✔ Mot de passe changé</div>' : `<div class="cb"><div class="cf"><input type="password" class="npw" id="np1-${esc(c.ref)}" placeholder="Nouveau mot de passe (6 caractères min.)" autocomplete="new-password"><input type="password" class="npw" id="np2-${esc(c.ref)}" placeholder="Confirmer le mot de passe" autocomplete="new-password"></div><div class="cx"><button class="cbtn" data-ref="${esc(c.ref)}" data-a="mdpnew">Valider</button></div></div><div class="cs" id="ne-${esc(c.ref)}" style="color:#d8143c"></div>`}<small>${hm(m.ts)}</small></div>`;
    }
    if (m.card && !mine && m.card.kind == 'mdp') {
      const c = m.card, fin = c.st !== 'attente';
      return `<div class="m dcard ${(c.st == 'acceptee' || c.st == 'fait') ? 'done' : c.st == 'refusee' ? 'ref' : ''}"><div class="ct">Demande de changement de mot de passe</div><div class="cb"><div class="cf"><div class="cl"><span>Compte :</span> <b>${esc(c.prenom + ' ' + c.nom)}</b></div><div class="cl"><span>Mot de passe actuel :</span> <b>********</b></div></div><div class="cx"><button class="cbtn" data-id="${esc(c.id)}" data-a="accepter" ${fin ? 'disabled' : ''}>Accepter</button><button class="cbtn" data-id="${esc(c.id)}" data-a="refuser" ${fin ? 'disabled' : ''}>Refuser</button></div></div>${(c.st == 'acceptee' || c.st == 'fait') ? '<div class="cs">✔ Changement accepté</div>' : c.st == 'refusee' ? '<div class="cs">✖ Changement refusé</div>' : c.st == 'annulee' ? '<div class="cs">Remplacée par une nouvelle demande</div>' : ''}<small>${hm(m.ts)}</small></div>`;
    }
    if (m.card && !mine) {
      const c = m.card, fin = c.st !== 'attente', ok = c.choix === 'accepter';
      const ligne = (l, v) => `<div class="cl"><span>${l} :</span> <b>${esc(v || '—')}</b></div>`;
      return `<div class="m dcard ${c.st == 'creee' ? 'done' : c.st == 'refusee' ? 'ref' : ''}"><div class="ct">Demande de création de compte pour le site Marius-APPS</div><div class="cb"><div class="cf">${ligne('Nom', c.nom)}${ligne('Prénom', c.prenom)}${ligne('Adresse', c.adresse)}${ligne('E-mail', c.email)}${ligne('Tél', c.tel)}${ligne('Pays', c.pays)}${ligne('Compte Équipes', c.equipes ? 'oui' : 'non')}</div><div class="cx"><button class="cbtn ${ok ? 'on' : ''}" data-id="${esc(c.id)}" data-a="accepter" ${fin ? 'disabled' : ''}>Accepter</button><button class="cbtn ${c.choix == 'refuser' ? 'no' : ''}" data-id="${esc(c.id)}" data-a="refuser" ${fin ? 'disabled' : ''}>Refuser</button><button class="cbtn" data-id="${esc(c.id)}" data-a="creer" ${fin || !ok ? 'disabled' : ''}>Créer</button></div></div>${c.st == 'creee' ? '<div class="cs">✔ Compte créé</div>' : c.st == 'refusee' ? '<div class="cs">✖ Demande refusée</div>' : ''}<small>${hm(m.ts)}</small></div>`;
    }
    return `<div class="m ${mine ? 'me' : ''}">${esc(m.text)}${f}<small>${hm(m.ts)}</small></div>`;
  }).join('');
  $('#msgs').querySelectorAll('input.npw').forEach(oeilDyn);
  $('#msgs').scrollTop = 1e9;
}
function renderContacts() {
  const L = filtered().sort((a, b) => full(a).localeCompare(full(b)));
  $('#clist').innerHTML = L.map(c => `<div class="cr">${av(c)}<b>${esc(full(c))}<small><span class="dot ${c.online ? '' : 'off'}"></span>${c.online ? 'en ligne' : 'hors ligne'}${c.ville ? ' · ' + esc(c.ville) : ''}</small></b><span class="cbtns">
   <button data-x="c" data-k="${esc(K(c.pre))}" title="Appeler"><img src="ic-phone.png" alt="Appeler"></button>
   <button data-x="v" data-k="${esc(K(c.pre))}" title="Appel vidéo"><img src="ic-video.png" alt="Vidéo"></button>
   <button data-x="m" data-k="${esc(K(c.pre))}" title="Message"><img src="ic-chat.png" alt="Message"></button>
   <button data-x="d" data-k="${esc(K(c.pre))}" title="Supprimer"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/></svg></button></span></div>`).join('') || '<p>Aucun contact. Clique sur « Ajouter un contact » et tape son prénom.</p>';
  $('#clist').querySelectorAll('button').forEach(b => b.onclick = () => {
    const k = b.dataset.k, x = b.dataset.x;
    if (x == 'm') openChat(k); else if (x == 'c') startCall(k, 'audio'); else if (x == 'v') startCall(k, 'video'); else delContact(k);
  });
}
function renderHist() {
  const kind = view == 'video' ? 'video' : 'audio', q = K($('#q').value);
  $('#htitle').textContent = kind == 'video' ? 'Historique des Appels Vidéos' : 'Historique des Appels';
  const L = calls.filter(c => c.kind == kind).slice().reverse().map(c => {
    const out = c.from == meKey, ok = out ? c.to : c.from, nm = out ? c.toName : c.fromName;
    return { c, out, ok, nm };
  }).filter(x => K(x.nm).includes(q));
  const lab = { ok: 'Accepté', refused: 'Refusé', cancelled: 'Annulé', missed: 'Sans réponse' };
  $('#hlist').innerHTML = L.map(x => {
    const st = x.out ? lab[x.c.st] : (x.c.st == 'cancelled' || x.c.st == 'missed' ? 'Manqué' : lab[x.c.st]);
    const ct = contacts.get(x.ok) || { pre: x.nm, nom: '' };
    return `<button class="hr" data-k="${esc(x.ok)}" title="Rappeler · ${hm(x.c.ts)}">${av(ct)}<span><b>${esc(full(ct))}</b><em class="${x.c.st == 'ok' ? 'g' : 'r'}">${x.out ? 'Appel Sortant' : 'Appel Entrant'} - ${st}</em></span></button>`;
  }).join('') || '<p>Aucun appel.</p>';
  $('#hlist').querySelectorAll('.hr').forEach(b => b.onclick = () => startCall(b.dataset.k, kind));
}

/* ====== dialogues ====== */
function dlg(t, body, ok, label) {
  $('#dt').textContent = t; $('#db').innerHTML = body;
  $('#dok').textContent = label || 'Fermer';
  $('#dok').onclick = () => { if (ok) ok(); $('#dlg').close(); };
  $('#dlg').showModal();
}
function addContact() {
  dlg('Ajouter un contact', '<label>Prénom du contact<input id="nc" autocomplete="off" placeholder="Son prénom de compte"></label>', () => {
    const v = $('#nc').value.trim(); if (v) tx({ type: 'add_contact', pre: v });
  }, 'Ajouter');
  setTimeout(() => $('#nc') && $('#nc').focus(), 50);
}
function delContact(k) {
  const c = contacts.get(k); if (!c) return;
  dlg('Supprimer le contact', `<p>Supprimer <b>${esc(full(c))}</b> de tes contacts ?</p><button type="button" class="dlgb" style="background:#777;margin-left:0" id="cx">Annuler</button>`, () => tx({ type: 'del_contact', pre: k }), 'Supprimer');
  $('#cx').onclick = () => $('#dlg').close();
}
function profil() {
  dlg('Mon profil', `<p><b>${esc(me.pre + ' ' + me.nom)}</b><br>${esc(me.age)} ans · ${esc(me.ville)}<br>${esc(me.em)}</p><button class="dlgb" style="background:#d8143c;margin-left:0" id="lo">Se déconnecter</button>`);
  $('#lo').onclick = () => { $('#dlg').close(); logout(); };
  const bp = document.createElement('button'); bp.type = 'button'; bp.className = 'dlgb'; bp.style.cssText = 'background:#6a3df0;margin-left:0;margin-right:8px'; bp.textContent = 'Changer le mot de passe';
  $('#lo').before(bp); bp.onclick = changerMdp;
}
function oeilDyn(inp) {
  const w = document.createElement('span'); w.className = 'pwbox'; inp.parentNode.insertBefore(w, inp); w.appendChild(inp);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'oeil'; b.textContent = '👁'; b.title = 'Afficher le mot de passe';
  b.addEventListener('click', e => { e.preventDefault(); const v = inp.type === 'password'; inp.type = v ? 'text' : 'password'; b.textContent = v ? '🙈' : '👁'; inp.focus(); });
  w.appendChild(b);
}
function changerMdp() {
  $('#dlg').close();
  dlg('Changer le mot de passe', '<p>Entre ton mot de passe actuel. L’administrateur devra accepter, puis tu pourras choisir ton nouveau mot de passe.</p><label>Mot de passe actuel<input type="password" id="pw0" autocomplete="current-password"></label><p id="pwe" style="color:#d8143c;min-height:1.2em"></p>', null, 'Envoyer');
  oeilDyn($('#pw0'));
  $('#dok').onclick = () => {
    const o = $('#pw0').value;
    if (!o) { $('#pwe').textContent = 'Entre ton mot de passe actuel.'; return; }
    tx({ type: 'chpw', old: o }); $('#dlg').close();
  };
}
function nouveauMdp(ref) {
  dlg('Nouveau mot de passe', '<label>Nouveau mot de passe (6 caractères minimum)<input type="password" id="pw1" autocomplete="new-password"></label><label>Confirmer<input type="password" id="pw2" autocomplete="new-password"></label><p id="pwe" style="color:#d8143c;min-height:1.2em"></p>', null, 'Valider');
  oeilDyn($('#pw1')); oeilDyn($('#pw2'));
  $('#dok').onclick = () => {
    const n = $('#pw1').value, c = $('#pw2').value, er = $('#pwe');
    if (n.length < 6) { er.textContent = '6 caractères minimum.'; return; }
    if (n !== c) { er.textContent = 'Les deux mots de passe sont différents.'; return; }
    tx({ type: 'chpw2', ref, pw: n }); $('#dlg').close();
  };
}
function logout() {
  tx({ type: 'logout', token });
  try { if (window.AndroidBridge) AndroidBridge.clear(); } catch (e) { }
  LS.del('token'); loggedIn = false; token = null; me = null; cur = null; chats = {}; contacts.clear(); calls = [];
  const w = ws; ws = null; try { w && w.close(); } catch (e) { }
  show('home'); $('#auth').classList.add('on');
}
function notifs() {
  const L = [...contacts.values()].filter(c => c.unread);
  dlg('Notifications', L.length ? L.map(c => `<div class="r" data-k="${esc(K(c.pre))}">${av(c)}${esc(full(c))} — ${c.unread} message${c.unread > 1 ? 's' : ''}</div>`).join('') : '<p>Rien de nouveau.</p>');
  $('#db').querySelectorAll('[data-k]').forEach(e => e.onclick = () => { $('#dlg').close(); openChat(e.dataset.k); });
}

/* ====== actions des icônes ====== */
const act = {
  calls: () => show('calls'), video: () => show('video'), contacts: () => show('contacts'), notifs, home: () => show('home'),
  conv: () => show('conv'), search: () => $('#q').focus(),
  mic: () => { globalMute = !globalMute; $('#micdot').style.display = globalMute ? 'block' : 'none'; toast(globalMute ? 'Micro coupé pour tes prochains appels' : 'Micro activé'); },
  me: profil, set: () => { setSub = ''; show('set'); }
};
document.querySelectorAll('[data-a]').forEach(b => b.onclick = () => { if (loggedIn) act[b.dataset.a](); });
$('#addc').onclick = addContact;

/* ====== recherche ====== */
$('#q').oninput = () => {
  if (view == 'conv' || view == 'contacts' || view == 'calls' || view == 'video') return render();
  const q = K($('#q').value), r = $('#res');
  if (!q) { r.style.display = 'none'; return; }
  const f = filtered();
  r.innerHTML = f.length ? f.map(c => `<div class="r" data-k="${esc(K(c.pre))}">${av(c)}${esc(full(c))}</div>`).join('') : '<div class="r">Aucun résultat</div>';
  r.style.display = 'block';
  r.querySelectorAll('[data-k]').forEach(e => e.onclick = () => openChat(e.dataset.k));
};

/* ====== messages, emojis, fichiers ====== */
$('#box').onsubmit = e => {
  e.preventDefault();
  const v = $('#inp').value.trim(); if (!v || !cur) return;
  tx({ type: 'msg', to: cur, text: v }); $('#inp').value = '';
};
const EM = ['😀', '😂', '😍', '😊', '😉', '😎', '🤔', '😢', '😮', '👍', '👏', '🙏', '🎉', '❤️', '🔥', '✅', '👋', '💪'];
$('#emo').innerHTML = EM.map(e => `<button type="button">${e}</button>`).join('');
$('#bemo').onclick = () => $('#emo').classList.toggle('on');
$('#emo').querySelectorAll('button').forEach(b => b.onclick = () => {
  const i = $('#inp'), s = i.selectionStart == null ? i.value.length : i.selectionStart, e2 = i.selectionEnd == null ? s : i.selectionEnd;
  i.value = i.value.slice(0, s) + b.textContent + i.value.slice(e2); i.focus();
  const c = s + b.textContent.length; i.setSelectionRange(c, c); $('#emo').classList.remove('on');
});
document.addEventListener('click', e => { if (!e.target.closest('#emo,#bemo')) $('#emo').classList.remove('on'); });
$('#batt').onclick = () => { if (cur) { $('#fatt').value = ''; $('#fatt').click(); } };
$('#fatt').onchange = e => { const f = e.target.files[0]; if (f && cur) sendFile(f, cur); };

/* ====== gros fichiers (moins de 4 Go) : envoyés vers le disque du serveur ====== */
function httpBase() { return (ws ? ws.url : serverUrl()).replace(/^ws/, 'http').replace(/\/+$/, ''); }
function upBox(txt, pct, onCancel) {
  let b = $('#upl');
  if (!txt) { if (b) b.remove(); return; }
  if (!b) { b = document.createElement('div'); b.id = 'upl'; b.innerHTML = '<span></span><i><u></u></i><button title="Annuler">✕</button>'; document.body.appendChild(b); }
  b.querySelector('span').textContent = txt; b.querySelector('u').style.width = pct + '%';
  b.querySelector('button').onclick = onCancel;
}
let uploading = false;
async function sendFile(f, k) {
  if (uploading) { toast('Un envoi est déjà en cours.'); return; }
  if (!f.size) { toast('Ce fichier est vide.'); return; }
  if (f.size >= 4 * 1024 ** 3) { toast('Fichier trop gros (moins de 4 Go).'); return; }
  const base = httpBase(), H = { 'x-user': encodeURIComponent(me.pre), 'x-token': token };
  try {
    const r = await fetch(base + '/check?size=' + f.size, { headers: H }), j = await r.json();
    if (!r.ok) { toast(j.error || 'Envoi impossible.'); return; }
  } catch (x) { toast('Serveur injoignable.'); return; }
  uploading = true;
  const xhr = new XMLHttpRequest(), t0 = Date.now();
  const end = msg => { uploading = false; upBox(null); if (msg) toast(msg); };
  xhr.open('PUT', base + '/upload');
  for (const h in H) xhr.setRequestHeader(h, H[h]);
  xhr.setRequestHeader('x-name', encodeURIComponent(f.name));
  xhr.upload.onprogress = ev => {
    const p = ev.total ? ev.loaded / ev.total * 100 : 0, sp = ev.loaded / Math.max(1, (Date.now() - t0) / 1000);
    upBox('Envoi de ' + f.name + ' — ' + Math.floor(p) + ' % (' + fsize(sp) + '/s)', p, () => xhr.abort());
  };
  upBox('Envoi de ' + f.name + ' — 0 %', 0, () => xhr.abort());
  xhr.onload = () => {
    let j = {}; try { j = JSON.parse(xhr.responseText); } catch (x) { }
    if (xhr.status !== 200 || !j.id) return end(j.error || 'Envoi refusé.');
    end(); tx({ type: 'msg', to: k, text: '', file: { id: j.id } });
  };
  xhr.onerror = () => end('Envoi interrompu.');
  xhr.onabort = () => end('Envoi annulé.');
  xhr.send(f);
}
$('#msgs').addEventListener('click', e => {
  const nb = e.target.closest('button.cbtn[data-a="mdpnew"]');
  if (nb) {
    const r = nb.dataset.ref, n = $('#np1-' + r).value, c = $('#np2-' + r).value, er = $('#ne-' + r);
    if (n.length < 6) { er.textContent = '6 caractères minimum.'; return; }
    if (n !== c) { er.textContent = 'Les deux mots de passe sont différents.'; return; }
    tx({ type: 'chpw2', ref: r, pw: n }); return;
  }
  const cb = e.target.closest('button.cbtn'); if (cb && !cb.disabled) { tx({ type: 'card', id: cb.dataset.id, act: cb.dataset.a }); return; }
  const a = e.target.closest('a.dl'); if (!a) return;
  e.preventDefault(); toast('Préparation du téléchargement…'); tx({ type: 'dl', id: a.dataset.id });
});

/* ====== sonneries ====== */
const MAX = { msg: 3, in: 15, out: 15 };
const tones = { msg: LS.get('tone-msg', null), in: LS.get('tone-in', null), out: LS.get('tone-out', null) };
const toneNames = { msg: LS.get('tn-msg', ''), in: LS.get('tn-in', ''), out: LS.get('tn-out', '') };
let aud = null, stopT = null, ringKind = null, actx = null, beepT = null;
function stopRing() {
  try { aud && aud.pause(); } catch (e) { }
  aud = null; clearTimeout(stopT); clearInterval(beepT); ringKind = null;
  if (view == 'set') refreshTones();
}
function beep(f1, f2) {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    [f1, f2].forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain();
      o.frequency.value = f; o.connect(g); g.connect(actx.destination);
      const t = actx.currentTime + i * 0.25; g.gain.setValueAtTime(0.15, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      o.start(t); o.stop(t + 0.24);
    });
  } catch (e) { }
}
function ring(k, max) {
  if (k == 'in' && LS.get('n-appel', '1') == '0') return;
  stopRing(); ringKind = k;
  if (tones[k]) {
    try { aud = new Audio(tones[k]); aud.loop = true; aud.play().catch(() => { }); } catch (e) { }
  } else { beep(660, 880); beepT = setInterval(() => beep(660, 880), 1600); }
  stopT = setTimeout(stopRing, max * 1000);
}
function ringMsg() {
  if (LS.get('n-msg', '1') == '0') return;
  if (tones.msg) { try { const a = new Audio(tones.msg); a.loop = true; a.play().catch(() => { }); setTimeout(() => { try { a.pause(); } catch (e) { } }, 3000); } catch (e) { } }
  else beep(880, 1100);
}
function refreshTones() {
  document.querySelectorAll('.tn').forEach(d => {
    const k = d.dataset.n;
    d.style.display = tones[k] ? 'flex' : 'none';
    d.innerHTML = tones[k] ? `✔ ${esc(toneNames[k] || 'MP3')} <button data-p="${k}" title="Écouter / arrêter">${aud && ringKind == k ? '■' : '▶'}</button><button data-x="${k}" title="Retirer">✕</button>` : '';
    const p = d.querySelector('[data-p]'), x = d.querySelector('[data-x]');
    if (p) p.onclick = () => { if (aud && ringKind == k) stopRing(); else { ring(k, MAX[k]); refreshTones(); } };
    if (x) x.onclick = () => { stopRing(); tones[k] = null; toneNames[k] = ''; LS.del('tone-' + k); LS.del('tn-' + k); refreshTones(); };
  });
}
let toneTarget = null;
document.querySelectorAll('#setui [data-t]').forEach(b => b.onclick = () => { toneTarget = b.dataset.t; $('#fi').value = ''; $('#fi').click(); });
$('#fi').onchange = e => {
  const f = e.target.files[0]; if (!f || !toneTarget) return;
  const k = toneTarget, r = new FileReader();
  r.onload = () => {
    tones[k] = r.result; toneNames[k] = f.name;
    if (!LS.set('tone-' + k, r.result)) toast('Sonnerie trop grosse pour être gardée après fermeture.');
    LS.set('tn-' + k, f.name);
    ring(k, MAX[k]); refreshTones();
  };
  r.readAsDataURL(f);
};

/* ====== appels audio / vidéo (WebRTC) ====== */
const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }] };
const R = { state: 'idle', peer: null, kind: 'audio', pc: null, local: null, pending: [], ringT: null, tick: null, t0: 0, muted: false, camOff: false };
async function getMedia(kind) {
  try { return await navigator.mediaDevices.getUserMedia({ audio: true, video: kind == 'video' }); }
  catch (e) {
    if (kind == 'video') { try { toast('Caméra introuvable : appel audio seulement.'); return await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (x) { } }
    return null;
  }
}
function callUI(name, kind) {
  const c = contacts.get(R.peer) || { pre: name, nom: '' };
  $('#ctitle').textContent = full(c) + (kind == 'video' ? ' — appel vidéo' : ' — appel audio'); $('#ctime').textContent = 'appel en cours…';
  $('#rav').style.background = colorOf(c.pre); $('#rav').textContent = ini(c); $('#rn').textContent = full(c);
  $('#lav').style.background = colorOf(me.pre); $('#lav').textContent = ini(me);
  $('#rt').classList.remove('v'); $('#lt').classList.toggle('v', !!(R.local && R.local.getVideoTracks().length));
  $('#lv').srcObject = R.local; $('#rv').srcObject = null; $('#ra').srcObject = null;
  stopMeters(); meter(R.local, $('#llvl'), '🎤');
  $('#bcam').style.display = kind == 'video' ? '' : 'none';
  $('#bmic').classList.toggle('x', R.muted); $('#bmic').textContent = R.muted ? '🔇 Coupé' : '🎤 Micro';
  $('#bcam').classList.remove('x'); $('#bcam').textContent = '📷 Caméra';
  $('#call').classList.add('on');
}
/* indicateur de niveau sonore : « 🎤 ▮▮▯▯▯ » */
const meters = [];
function meter(stream, el, icon) {
  try {
    if (!stream || !stream.getAudioTracks().length) { el.textContent = icon + ' aucun son'; el.className = 'lvl off'; return; }
    const ac = new (window.AudioContext || window.webkitAudioContext)(); ac.resume();
    const an = ac.createAnalyser(); an.fftSize = 512; ac.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(an);
    const buf = new Uint8Array(an.fftSize); let heard = false;
    const iv = setInterval(() => {
      an.getByteTimeDomainData(buf); let m = 0;
      for (const v of buf) m = Math.max(m, Math.abs(v - 128));
      const n = m < 3 ? 0 : Math.min(5, Math.ceil(m / 8)); if (n > 0) heard = true;
      el.textContent = icon + ' ' + '▮'.repeat(n) + '▯'.repeat(5 - n) + (heard ? '' : '  (silence)'); el.className = 'lvl' + (heard ? '' : ' off');
    }, 200);
    meters.push({ iv, ac });
  } catch (e) { }
}
function stopMeters() { while (meters.length) { const m = meters.pop(); clearInterval(m.iv); try { m.ac.close(); } catch (e) { } } $('#rlvl').textContent = ''; $('#llvl').textContent = ''; }
function makePC() {
  const pc = new RTCPeerConnection(ICE); R.pc = pc;
  if (R.local) R.local.getTracks().forEach(t => pc.addTrack(t, R.local));
  pc.onicecandidate = e => { if (e.candidate) tx({ type: 'rtc', to: R.peer, data: { t: 'ice', c: e.candidate } }); };
  pc.ontrack = e => {
    $('#rv').srcObject = e.streams[0];
    if (e.track.kind == 'audio') {
      $('#ra').srcObject = e.streams[0]; $('#ra').play().catch(() => { });
      if (!$('#rlvl').textContent) meter(e.streams[0], $('#rlvl'), '🔊');
    }
    if (e.track.kind == 'video') $('#rt').classList.add('v');
  };
  R.offerer = false;
  pc.onconnectionstatechange = () => {
    if (R.state != 'connected' || R.pc !== pc) return;
    const s = pc.connectionState;
    if (s == 'closed') { cleanup('Appel interrompu.'); return; }
    if (s == 'disconnected' || s == 'failed') {
      clearTimeout(R.rst); R.rst = setTimeout(relancerIce, s == 'failed' ? 0 : 2000);
      clearTimeout(R.dead); R.dead = setTimeout(() => { if (R.state == 'connected' && R.pc === pc && ['failed', 'disconnected'].includes(pc.connectionState)) cleanup('Appel interrompu.'); }, 25000);
    } else if (s == 'connected') { clearTimeout(R.dead); }
  };
}
/* changement de réseau (wifi <-> 4G) : on relance la connexion de l'appel sans le couper */
async function relancerIce() {
  if (R.state != 'connected' || !R.pc) return;
  if (R.offerer) {
    try { const o = await R.pc.createOffer({ iceRestart: true }); await R.pc.setLocalDescription(o); tx({ type: 'rtc', to: R.peer, data: { t: 'offer', sdp: R.pc.localDescription } }); } catch (e) { }
  } else tx({ type: 'rtc', to: R.peer, data: { t: 'restart' } });
}
function reseauChange() { [1500, 5000, 12000].forEach(ms => setTimeout(() => { if (R.state == 'connected' && R.pc && R.pc.connectionState != 'connected') relancerIce(); }, ms)); setTimeout(relancerIce, 800); }
window.addEventListener('online', reseauChange);
try { if (navigator.connection) navigator.connection.addEventListener('change', reseauChange); } catch (e) { }
async function startCall(k, kind) {
  if (!loggedIn || !k) return;
  if (R.state != 'idle') { toast('Tu es déjà en appel.'); return; }
  const c = contacts.get(k);
  R.state = 'calling'; R.peer = k; R.kind = kind; R.muted = globalMute; R.camOff = false; R.pending = [];
  R.local = await getMedia(kind);
  if (!R.local) { R.state = 'idle'; toast('Micro inaccessible : vérifie que ton micro est branché, activé et autorisé dans les paramètres de l’ordinateur.'); return; }
  R.local.getAudioTracks().forEach(t => t.enabled = !R.muted);
  callUI(c ? c.pre : k, kind);
  ring('out', 15);
  tx({ type: 'rtc', to: k, data: { t: 'invite', kind } });
  R.ringT = setTimeout(() => {
    if (R.state != 'calling') return;
    tx({ type: 'rtc', to: k, data: { t: 'cancel', timeout: true } });
    if (aRepondeur(contacts.get(k))) repondeur(c); else cleanup('Pas de réponse.');
  }, 15000);
}
/* répondeur : seulement pour les comptes Stephan, Sarah et Rosalie Guignard */
const sansAccent = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const REPONDEURS = { stephan: 'repondeur-stephan.mp3', stephane: 'repondeur-stephan.mp3', sarah: 'repondeur-sarah.mp3', rosalie: 'repondeur-rosalie.mp3' };
function fichierRepondeur(c) { return c && sansAccent(c.nom) == 'guignard' ? REPONDEURS[sansAccent(c.pre)] || null : null; }
function aRepondeur(c) { return !!fichierRepondeur(c) && LS.get('repondeur', '1') != '0'; }
function repondeur(c) {
  R.state = 'repondeur'; stopRing(); clearInterval(R.tick);
  $('#ctime').textContent = 'Répondeur de ' + full(c);
  try {
    aud = new Audio(fichierRepondeur(c)); aud.loop = false;
    aud.onended = () => { if (R.state == 'repondeur') cleanup('Répondeur terminé.'); };
    aud.play().catch(() => { });
  } catch (e) { }
}
function connected() {
  R.state = 'connected'; clearTimeout(R.ringT); stopRing();
  R.t0 = Date.now(); clearInterval(R.tick);
  const f = () => { const s = Math.floor((Date.now() - R.t0) / 1000); $('#ctime').textContent = String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0'); };
  f(); R.tick = setInterval(f, 1000);
}
function cleanup(msg) {
  clearTimeout(R.ringT); clearInterval(R.tick); stopRing();
  try { R.local && R.local.getTracks().forEach(t => t.stop()); } catch (e) { }
  try { R.pc && R.pc.close(); } catch (e) { }
  R.pc = null; R.local = null; R.state = 'idle'; R.pending = [];
  $('#call').classList.remove('on'); $('#inc').classList.remove('on');
  $('#rv').srcObject = null; $('#lv').srcObject = null; $('#ra').srcObject = null; stopMeters();
  if (msg) toast(msg);
}
function hangup() {
  if (R.state == 'calling') tx({ type: 'rtc', to: R.peer, data: { t: 'cancel' } });
  else if (R.state == 'connected') tx({ type: 'rtc', to: R.peer, data: { t: 'end' } });
  cleanup();
}
async function flush() { for (const c of R.pending) { try { await R.pc.addIceCandidate(c); } catch (e) { } } R.pending = []; }
async function onRtc(from, d, name) {
  if (d.t == 'invite') {
    if (R.state != 'idle') return tx({ type: 'rtc', to: from, data: { t: 'refuse' } });
    R.state = 'ringing'; R.peer = from; R.kind = d.kind; R.pending = [];
    const c = contacts.get(from) || { pre: name || from, nom: '' };
    $('#incav').style.background = colorOf(c.pre); $('#incav').textContent = ini(c);
    $('#inct').innerHTML = `<b>${esc(full(c))}</b><br>vous appelle (${d.kind == 'video' ? 'appel vidéo' : 'appel audio'})`;
    $('#inc').classList.add('on'); ring('in', 15);
    try { window.equipes && window.equipes.appelEntrant(); } catch (e) { }
    R.ringT = setTimeout(() => { if (R.state == 'ringing') cleanup(); }, 15000);
    return;
  }
  if (from != R.peer) return;
  switch (d.t) {
    case 'accept':
      if (R.state != 'calling') return;
      connected(); makePC(); R.offerer = true;
      { const o = await R.pc.createOffer(); await R.pc.setLocalDescription(o); tx({ type: 'rtc', to: from, data: { t: 'offer', sdp: R.pc.localDescription } }); }
      break;
    case 'offer':
      await R.pc.setRemoteDescription(d.sdp); await flush();
      { const a = await R.pc.createAnswer(); await R.pc.setLocalDescription(a); tx({ type: 'rtc', to: from, data: { t: 'answer', sdp: R.pc.localDescription } }); }
      break;
    case 'restart': if (R.offerer) relancerIce(); break;
    case 'answer': if (R.pc) { await R.pc.setRemoteDescription(d.sdp); await flush(); } break;
    case 'ice': if (R.pc && R.pc.remoteDescription) { try { await R.pc.addIceCandidate(d.c); } catch (e) { } } else R.pending.push(d.c); break;
    case 'refuse': cleanup('Appel refusé.'); break;
    case 'offline': if (R.state == 'calling' && aRepondeur(contacts.get(R.peer))) break; cleanup('Cette personne n’est pas connectée.'); break;
    case 'cancel': cleanup(); break;
    case 'end': cleanup('Appel terminé.'); break;
  }
}
$('#iyes').onclick = async () => {
  if (R.state != 'ringing') return;
  clearTimeout(R.ringT); stopRing(); $('#inc').classList.remove('on');
  R.muted = globalMute; R.camOff = false;
  R.local = await getMedia(R.kind);
  if (!R.local) { tx({ type: 'rtc', to: R.peer, data: { t: 'refuse' } }); cleanup('Micro inaccessible : vérifie que ton micro est branché, activé et autorisé dans les paramètres de l’ordinateur.'); return; }
  R.local.getAudioTracks().forEach(t => t.enabled = !R.muted);
  callUI(R.peer, R.kind); makePC(); connected();
  tx({ type: 'rtc', to: R.peer, data: { t: 'accept' } });
};
$('#ino').onclick = () => { if (R.state != 'ringing') return; tx({ type: 'rtc', to: R.peer, data: { t: 'refuse' } }); cleanup(); };
$('#bend').onclick = hangup;
$('#bmic').onclick = function () {
  R.muted = !R.muted; if (R.local) R.local.getAudioTracks().forEach(t => t.enabled = !R.muted);
  this.classList.toggle('x', R.muted); this.textContent = R.muted ? '🔇 Coupé' : '🎤 Micro';
};
$('#bcam').onclick = function () {
  R.camOff = !R.camOff; if (R.local) R.local.getVideoTracks().forEach(t => t.enabled = !R.camOff);
  this.classList.toggle('x', R.camOff); this.textContent = R.camOff ? '🚫 Désactivée' : '📷 Caméra';
  $('#lt').classList.toggle('v', !R.camOff && !!(R.local && R.local.getVideoTracks().length));
};
$('#cph').onclick = () => cur && startCall(cur, 'audio');
$('#cvi').onclick = () => cur && startCall(cur, 'video');

/* ====== connexion / création de compte ====== */
document.querySelectorAll('.atab').forEach(b => b.onclick = () => {
  document.querySelectorAll('.atab').forEach(x => x.classList.toggle('on', x == b));
  $('#f-login').style.display = b.dataset.t == 'login' ? 'block' : 'none';
  $('#f-signup').style.display = b.dataset.t == 'signup' ? 'block' : 'none'; aerr('');
});
async function authSend(msg) {
  aerr('');
  try { if (!ws || ws.readyState != 1) await connect(); } catch (e) { aerr(e.message); return; }
  tx(msg);
}
$('#f-login').onsubmit = e => {
  e.preventDefault();
  const pre = $('#lg_pre').value.trim(), pw = $('#lg_pw').value;
  if (!pre || !pw) return aerr('Renseigne ton prénom et ton mot de passe.');
  authSend({ type: 'login', pre, pw });
};
$('#f-signup').onsubmit = e => {
  e.preventDefault();
  const nom = $('#su_nom').value.trim(), pre = $('#su_pre').value.trim(), age = parseInt($('#su_age').value, 10), ville = $('#su_ville').value.trim(), em = $('#su_em').value.trim(), pw = $('#su_pw').value;
  if (!nom || !pre || !ville || !em || !pw) return aerr('Tous les champs sont obligatoires.');
  if (!(age >= 1 && age <= 120)) return aerr('Âge invalide.');
  authSend({ type: 'signup', nom, pre, age, ville, em, pw });
};

/* ====== démarrage ====== */
(async function start() {
  $('#srvurl').value = LS.get('server', 'ws://localhost:8080');
  if (CFG.server) { const sv = $('#srv'); if (sv) sv.style.display = 'none'; }
  const t = LS.get('token', null), pre = LS.get('pre', null);
  $('#auth').classList.add('on');
  if (t && pre) {
    try { await connect(); tx({ type: 'resume', pre, token: t }); } catch (e) { aerr(e.message + ' Vérifie l’adresse du serveur.'); }
  }
})();

// Bouton « œil » pour afficher / cacher le mot de passe (connexion et création de compte)
(function () {
  document.querySelectorAll('input[type=password]').forEach(inp => {
    const w = document.createElement('span'); w.className = 'pwbox';
    inp.parentNode.insertBefore(w, inp); w.appendChild(inp);
    const b = document.createElement('button'); b.type = 'button'; b.className = 'oeil'; b.textContent = '👁'; b.title = 'Afficher le mot de passe'; b.setAttribute('aria-label', 'Afficher ou cacher le mot de passe');
    b.addEventListener('click', e => { e.preventDefault(); const v = inp.type === 'password'; inp.type = v ? 'text' : 'password'; b.textContent = v ? '🙈' : '👁'; inp.focus(); });
    w.appendChild(b);
  });
})();

/* ====== paramètres : Sonneries, Répondeur, Fond, Compte, Notification ====== */
const FONDS = [['Violet · rose · turquoise', 'none'], ['Océan', 'hue-rotate(150deg)'], ['Coucher de soleil', 'hue-rotate(-40deg) saturate(1.2)'], ['Forêt', 'hue-rotate(80deg)'], ['Noir et blanc', 'grayscale(1)']];
function applyFond() { const i = +LS.get('fond', '0'); $('#bg').style.filter = (FONDS[i] || FONDS[0])[1]; }
function renderSet() {
  const B = $('#sbody'); const on = k => LS.get(k, '1') != '0';
  const tg = (k, l) => `<div class="sl"><span>${l}</span><button class="sbt ${on(k) ? '' : 'g'}" data-tg="${k}">${on(k) ? 'Activé' : 'Désactivé'}</button></div>`;
  let h = '';
  if (!setSub) {
    h = '<h2>Paramètres</h2>' + [['ring', '🔔', 'Sonneries'], ['rep', '📞', 'Répondeur'], ['bg', '🎨', 'Fond'], ['acc', '👤', 'Compte'], ['not', '🔕', 'Notification']]
      .map(x => `<button class="sr" data-s="${x[0]}"><span class="ic">${x[1]}</span><b style="font-weight:500">${x[2]}</b></button>`).join('');
  } else {
    h = '<button class="sbt g" data-s="" style="margin-bottom:1cqw">← Paramètres</button>';
    if (setSub == 'rep') h += '<h2>Répondeur</h2>' + tg('repondeur', 'Répondeur activé') + '<p>Quand personne ne répond, le répondeur de la personne appelée se lance.</p>';
    else if (setSub == 'bg') h += '<h2>Fond</h2>' + FONDS.map((f, i) => `<button class="sr" data-f="${i}"><span class="ic">${+LS.get('fond', '0') == i ? '✔' : ''}</span><b style="font-weight:500">${f[0]}</b></button>`).join('');
    else if (setSub == 'acc') h += '<h2>Compte</h2><p><b>' + esc(me.pre + ' ' + me.nom) + '</b></p><button class="sbt" id="sprof">Ouvrir mon profil</button>';
    else if (setSub == 'not') h += '<h2>Notification</h2>' + tg('n-msg', 'Son des messages') + tg('n-appel', 'Sonnerie des appels');
  }
  B.innerHTML = h;
  B.querySelectorAll('[data-s]').forEach(b => b.onclick = () => { setSub = b.dataset.s; show('set'); });
  B.querySelectorAll('[data-tg]').forEach(b => b.onclick = () => { LS.set(b.dataset.tg, on(b.dataset.tg) ? '0' : '1'); renderSet(); });
  B.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { LS.set('fond', b.dataset.f); applyFond(); renderSet(); });
  const sp = $('#sprof'); if (sp) sp.onclick = profil;
}
$('#sback').onclick = () => { setSub = ''; show('set'); };
applyFond();
