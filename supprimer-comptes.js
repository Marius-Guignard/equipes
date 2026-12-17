// Supprime tous les comptes Équipes SAUF : ton compte administrateur et les comptes créés par le site (demandes acceptées).
const fs = require('fs'), path = require('path'), rl = require('readline');
const dir = __dirname;
const FILE = process.env.DATA_FILE || path.join(dir, 'server', 'data.json');
const FILES_DIR = process.env.FILES_DIR || path.join(path.dirname(FILE), 'fichiers');
const ADMIN = String(process.env.ADMIN || 'marius').trim().toLowerCase();
if (!fs.existsSync(FILE)) { console.log('Aucune donnée trouvée (' + FILE + '). Rien à supprimer.'); process.exit(0); }
const db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const users = db.users || {};
const garde = [], supprime = [];
for (const [k, u] of Object.entries(users)) {
  if (k === ADMIN) garde.push(u.pre + '  (administrateur)');
  else if (u.viaSite && !u.essai) garde.push(u.pre + '  (compte créé via le site)');
  else supprime.push(k);
}
console.log('\nComptes GARDÉS :'); garde.forEach(x => console.log('  + ' + x)); if (!garde.length) console.log('  (aucun)');
console.log('\nComptes SUPPRIMÉS :'); supprime.forEach(k => console.log('  - ' + users[k].pre)); if (!supprime.length) console.log('  (aucun)');
if (!supprime.length) process.exit(0);
const io = rl.createInterface({ input: process.stdin, output: process.stdout });
io.question('\nTape OUI pour supprimer ces ' + supprime.length + ' comptes (et leurs messages) : ', r => {
  io.close();
  if (r.trim().toUpperCase() !== 'OUI') { console.log('Annulé, rien n\'a été supprimé.'); return; }
  fs.copyFileSync(FILE, FILE.replace(/\.json$/, '') + '-sauvegarde-' + new Date().toISOString().slice(0, 10) + '.json');
  const set = new Set(supprime);
  for (const k of supprime) delete users[k];
  for (const u of Object.values(users)) { u.contacts = (u.contacts || []).filter(c => !set.has(c)); if (u.read) for (const k of Object.keys(u.read)) if (set.has(k)) delete u.read[k]; }
  db.messages = (db.messages || []).filter(m => !set.has(m.from) && !set.has(m.to));
  db.calls = (db.calls || []).filter(c => !set.has(c.from) && !set.has(c.to));
  for (const [id, f] of Object.entries(db.files || {})) if (set.has(f.owner) || (f.to && set.has(f.to))) { delete db.files[id]; try { fs.unlinkSync(path.join(FILES_DIR, id)); } catch (e) { } }
  fs.writeFileSync(FILE, JSON.stringify(db));
  console.log('\nFait : ' + supprime.length + ' comptes supprimés. Une sauvegarde a été gardée à côté de data.json.');
});
