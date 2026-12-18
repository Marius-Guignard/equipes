'use strict';
// Publie une nouvelle version d'Équipes sur GitHub.
// 1) envoie le code, 2) crée la version (v1.0.1…), 3) GitHub fabrique alors tout seul les installateurs
//    Windows et Linux et les met dans la page « Releases ». Les applis installées les récupèrent d'elles-mêmes.
const fs = require('fs'), path = require('path'), readline = require('readline');

const OWNER = 'Marius-Guignard', REPO = 'equipes', BRANCH = 'main';
const API = process.env.EQUIPES_API || 'https://api.github.com';
const ROOT = __dirname;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', 'profil2', 'fichiers', '_to_delete']);
const SKIP_FILES = new Set(['data.json', 'data.json.tmp', 'Thumbs.db', '.DS_Store']);

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = q => new Promise(r => rl.question(q, a => r(a.trim())));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stop = msg => { console.log('\n' + msg + '\n'); process.exit(1); };

let token = '';
for (const n of ['token-github.txt', 'token-github.txt.txt']) {   // Windows cache les extensions : on accepte aussi le double .txt
  try { token = fs.readFileSync(path.join(ROOT, n), 'utf8').trim(); if (token) break; } catch (e) { }
}
if (!token) stop('Il manque le fichier token-github.txt (ton « jeton » GitHub). Relance Publier-Equipes.bat : il t’explique comment le créer.');

async function api(method, url, body) {
  let r;
  try {
    r = await fetch(API + url, {
      method,
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'equipes-publier', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
  } catch (e) { throw new Error('Pas de connexion à internet ou à GitHub.'); }
  const t = await r.text(); let j = {}; try { j = JSON.parse(t); } catch (e) { }
  if (!r.ok) { const err = new Error((j.message || t.slice(0, 200)) + ' (' + r.status + ')'); err.status = r.status; throw err; }
  return j;
}

function listFiles(dir, rel = '') {
  let out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = rel ? rel + '/' + e.name : e.name;
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name)) out = out.concat(listFiles(path.join(dir, e.name), p)); }
    else if (e.isFile() && !SKIP_FILES.has(e.name) && !/^token/i.test(e.name) && !/\.(log|part)$/i.test(e.name)) out.push(p);
  }
  return out;
}

const nextPatch = v => { const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(v); return m ? `${m[1]}.${m[2]}.${+m[3] + 1}` : v; };

(async () => {
  const pkgPath = path.join(ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  console.log('\n=== Publier une nouvelle version d’Équipes ===\n');
  console.log('Version actuelle : ' + pkg.version);
  const prop = nextPatch(pkg.version);
  let ver = await ask('Nouvelle version [Entrée = ' + prop + '] : ') || prop;
  if (!/^\d+\.\d+\.\d+$/.test(ver)) stop('La version doit ressembler à 1.0.1');
  const notes = await ask('Quoi de neuf ? (une phrase, ou Entrée pour passer) : ');
  console.log('\nVérification de ton compte GitHub…');
  try { await api('GET', `/repos/${OWNER}/${REPO}`); }
  catch (e) { stop(e.status === 401 ? 'Le jeton GitHub est refusé ou a expiré : crée-en un nouveau (voir l’aide de Publier-Equipes.bat).' : 'Impossible de joindre le dépôt : ' + e.message); }
  try { await api('GET', `/repos/${OWNER}/${REPO}/git/ref/tags/v${ver}`); stop('La version v' + ver + ' existe déjà sur GitHub. Choisis un numéro plus grand.'); }
  catch (e) { if (e.status !== 404) stop('Erreur : ' + e.message); }

  pkg.version = ver;
  fs.writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n');

  // le fichier workflow-github.yml est rangé sur GitHub dans .github/workflows/ (c'est là que GitHub le cherche)
  const files = listFiles(ROOT);
  const dest = f => f === 'workflow-github.yml' ? '.github/workflows/publier.yml' : f;
  console.log('Envoi de ' + files.length + ' fichiers…');
  const tree = []; let done = 0, idx = 0;
  const worker = async () => {
    while (idx < files.length) {
      const f = files[idx++], buf = fs.readFileSync(path.join(ROOT, f));
      if (buf.length > 50 * 1024 * 1024) { console.log('  (trop gros, ignoré : ' + f + ')'); continue; }
      const b = await api('POST', `/repos/${OWNER}/${REPO}/git/blobs`, { content: buf.toString('base64'), encoding: 'base64' });
      tree.push({ path: dest(f), mode: '100644', type: 'blob', sha: b.sha });
      process.stdout.write('\r  ' + (++done) + ' / ' + files.length);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  console.log('');

  const ref = await api('GET', `/repos/${OWNER}/${REPO}/git/ref/heads/${BRANCH}`);
  const parent = await api('GET', `/repos/${OWNER}/${REPO}/git/commits/${ref.object.sha}`);
  const t = await api('POST', `/repos/${OWNER}/${REPO}/git/trees`, { base_tree: parent.tree.sha, tree });
  const c = await api('POST', `/repos/${OWNER}/${REPO}/git/commits`, { message: 'Version ' + ver + (notes ? ' : ' + notes : ''), tree: t.sha, parents: [ref.object.sha] });
  await api('PATCH', `/repos/${OWNER}/${REPO}/git/refs/heads/${BRANCH}`, { sha: c.sha });
  console.log('Code envoyé.');
  // page web de l'appli Android : l'écran d'Équipes sur téléphone se charge depuis GitHub Pages (mis à jour à chaque publication)
  try { await api('POST', `/repos/${OWNER}/${REPO}/pages`, { source: { branch: BRANCH, path: '/' } }); console.log('Écran Android en ligne : activé.'); }
  catch (e) { /* déjà activé */ }

  await api('POST', `/repos/${OWNER}/${REPO}/releases`, {
    tag_name: 'v' + ver, target_commitish: c.sha, name: 'Équipes ' + ver,
    body: notes || 'Nouvelle version ' + ver, draft: false, prerelease: false
  });
  console.log('Version v' + ver + ' créée. GitHub fabrique maintenant les installateurs (Windows, Linux et Android)…');
  console.log('Ça prend en général 5 à 10 minutes. Tu peux fermer cette fenêtre : la suite se fait toute seule.\n');

  let last = '', fin = false;
  for (let i = 0; i < 90 && !fin; i++) {
    await sleep(i === 0 ? 8000 : 20000);
    try {
      const runs = (await api('GET', `/repos/${OWNER}/${REPO}/actions/runs?head_sha=${c.sha}&per_page=10`)).workflow_runs || [];
      const r = runs[0];
      const etat = !r ? 'en attente de démarrage…' : r.status === 'completed' ? (r.conclusion === 'success' ? 'terminé' : 'échec (' + r.conclusion + ')') : 'en cours…';
      if (etat !== last) { console.log('  Fabrication : ' + etat); last = etat; }
      if (r && r.status === 'completed') { fin = true; if (r.conclusion !== 'success') stop('La fabrication a échoué. Détails : https://github.com/' + OWNER + '/' + REPO + '/actions'); }
    } catch (e) { }
  }
  if (!fin) stop('Toujours en cours : suis l’avancement sur https://github.com/' + OWNER + '/' + REPO + '/actions');

  const rel = await api('GET', `/repos/${OWNER}/${REPO}/releases/tags/v${ver}`);
  console.log('\nFichiers publiés :');
  for (const a of rel.assets || []) console.log('  - ' + a.name);
  console.log('\nTerminé. Les ordinateurs avec la nouvelle appli verront la version ' + ver + ' à leur prochain démarrage.');
  console.log('Page de téléchargement : https://github.com/' + OWNER + '/' + REPO + '/releases\n');
  rl.close();
})().catch(e => stop('Erreur : ' + e.message));
