// Change le mot de passe d'un compte Équipes (par défaut Marius). Le serveur doit être éteint.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), rl = require('readline');
const FILE = process.env.DATA_FILE || path.join(__dirname, 'server', 'data.json');
if (!fs.existsSync(FILE)) { console.log('Aucune donnée trouvée : ' + FILE); process.exit(0); }
const db = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const io = rl.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(r => io.question(q, r));
(async () => {
  console.log('\nComptes : ' + Object.values(db.users).map(u => u.pre).join(', '));
  const pre = (await ask('Prénom du compte [Marius] : ')).trim() || 'Marius';
  const u = db.users[pre.toLowerCase()];
  if (!u) { console.log('Aucun compte avec ce prénom.'); io.close(); return; }
  const pw = (await ask('Nouveau mot de passe (6 caractères minimum) : ')).trim();
  if (pw.length < 6) { console.log('Trop court, rien n\'a changé.'); io.close(); return; }
  fs.copyFileSync(FILE, FILE.replace(/\.json$/, '') + '-avant-mot-de-passe.json');
  u.salt = crypto.randomBytes(16).toString('hex');
  u.hash = crypto.scryptSync(pw, u.salt, 32).toString('hex');
  u.tokens = [];
  fs.writeFileSync(FILE, JSON.stringify(db));
  console.log('\nFait : le mot de passe de ' + u.pre + ' est changé. Tu peux relancer le serveur.');
  io.close();
})();
