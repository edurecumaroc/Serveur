/**
 * GestPro — Serveur de validation de licences
 * Stack : Node.js + Express + SQLite (better-sqlite3)
 *
 * Installation :
 *   npm install express better-sqlite3 cors helmet express-rate-limit
 *
 * Lancement :
 *   node server.js
 *
 * Déploiement gratuit : Railway.app, Render.com, ou VPS 5€/mois
 */

const express    = require('express');
const Database   = require('better-sqlite3');
const cors       = require('cors');
const helmet     = require('helmet');
const rateLimit  = require('express-rate-limit');
const crypto     = require('crypto');
const path       = require('path');

const app  = express();
const PORT = process.env.PORT || 3001;

// ── Clé secrète serveur (CHANGEZ-LA en production !) ──────────
const SERVER_SECRET = process.env.LICENSE_SECRET || 'GESTPRO_SECRET_KEY_CHANGEZ_MOI_2026';
const ADMIN_TOKEN   = process.env.ADMIN_TOKEN    || 'admin_token_changez_moi';

// ── Middlewares ────────────────────────────────────────────────
app.use(helmet());
app.use(cors({ origin: '*' }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'dashboard')));

// Rate limiting : max 30 requêtes/minute par IP
const limiter = rateLimit({ windowMs: 60_000, max: 30, message: { error: 'Trop de requêtes.' } });
app.use('/validate', limiter);

// ── Base de données SQLite ─────────────────────────────────────
const db = new Database(process.env.DB_PATH || 'gestpro_licenses.db');
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS clients (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    nom           TEXT NOT NULL,
    email         TEXT NOT NULL UNIQUE,
    telephone     TEXT DEFAULT '',
    societe       TEXT DEFAULT '',
    notes         TEXT DEFAULT '',
    created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS licences (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id     INTEGER NOT NULL REFERENCES clients(id),
    cle           TEXT NOT NULL UNIQUE,
    type          TEXT NOT NULL CHECK(type IN ('trial','permanent')),
    statut        TEXT NOT NULL DEFAULT 'active' CHECK(statut IN ('active','expired','revoked')),
    date_debut    DATE NOT NULL,
    date_fin      DATE,
    nb_validations INTEGER DEFAULT 0,
    derniere_validation DATETIME,
    derniere_ip   TEXT DEFAULT '',
    notes         TEXT DEFAULT '',
    created_at    DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS validations_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    licence_id INTEGER REFERENCES licences(id),
    cle        TEXT NOT NULL,
    ip         TEXT DEFAULT '',
    user_agent TEXT DEFAULT '',
    resultat   TEXT NOT NULL,
    motif      TEXT DEFAULT '',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// ── Utilitaires ────────────────────────────────────────────────
function hashLicense(key) {
  // Même algorithme que le client HTML pour la validation locale
  let h = 5381;
  for (let i = 0; i < key.length; i++) h = ((h << 5) + h) ^ key.charCodeAt(i);
  return ((h >>> 0).toString(36)).padStart(8, '0');
}

function generateKey() {
  // Format GESTPRO-XXXXXXXXXX-XXXXXXXXXXX (30 chars)
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  const rand  = n => Array.from(crypto.randomBytes(n), b => chars[b % 36]).join('');
  return 'GESTPRO-' + rand(10) + '-' + rand(11);
}

function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'] || req.query.token;
  if (token !== ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Non autorisé.' });
  }
  next();
}

function logValidation(licId, cle, ip, ua, resultat, motif = '') {
  db.prepare(`INSERT INTO validations_log (licence_id,cle,ip,user_agent,resultat,motif) VALUES (?,?,?,?,?,?)`)
    .run(licId || null, cle, ip || '', ua || '', resultat, motif);
}

// ═══════════════════════════════════════════════════════════════
// ROUTE PRINCIPALE : Validation de licence
// GET /validate?key=GESTPRO-...&app=gestpro
// ═══════════════════════════════════════════════════════════════
app.get('/validate', (req, res) => {
  const key = (req.query.key || '').trim().toUpperCase();
  const ip  = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '';
  const ua  = req.headers['user-agent'] || '';

  // Validation format de base
  if (!key || key.length !== 30 || !key.startsWith('GESTPRO-')) {
    logValidation(null, key, ip, ua, 'rejected', 'format_invalide');
    return res.json({ valid: false, reason: 'unknown', message: 'Clé invalide.' });
  }

  // Recherche en base
  const lic = db.prepare(`
    SELECT l.*, c.nom as client_nom, c.email as client_email
    FROM licences l
    JOIN clients c ON l.client_id = c.id
    WHERE l.cle = ?
  `).get(key);

  if (!lic) {
    logValidation(null, key, ip, ua, 'rejected', 'cle_inconnue');
    return res.json({ valid: false, reason: 'unknown', message: 'Clé de licence non reconnue.' });
  }

  // Vérification statut
  if (lic.statut === 'revoked') {
    logValidation(lic.id, key, ip, ua, 'rejected', 'revoquee');
    return res.json({ valid: false, reason: 'revoked', message: 'Cette licence a été révoquée. Contactez le support.' });
  }

  if (lic.statut === 'expired') {
    logValidation(lic.id, key, ip, ua, 'rejected', 'expiree');
    return res.json({ valid: false, reason: 'expired', message: 'Votre licence a expiré. Contactez votre revendeur pour la renouveler.' });
  }

  // Vérification date de fin (pour les licences d'essai)
  if (lic.date_fin) {
    const now     = new Date();
    const dateFin = new Date(lic.date_fin);
    if (now > dateFin) {
      // Auto-expire
      db.prepare(`UPDATE licences SET statut='expired' WHERE id=?`).run(lic.id);
      logValidation(lic.id, key, ip, ua, 'rejected', 'date_fin_depassee');
      return res.json({
        valid: false,
        reason: 'expired',
        message: `Votre licence d'essai a expiré le ${dateFin.toLocaleDateString('fr-MA')}. Contactez votre revendeur.`
      });
    }
  }

  // ✓ Licence valide → mise à jour compteurs
  db.prepare(`
    UPDATE licences SET nb_validations=nb_validations+1, derniere_validation=CURRENT_TIMESTAMP, derniere_ip=? WHERE id=?
  `).run(ip, lic.id);

  logValidation(lic.id, key, ip, ua, 'success', '');

  const daysLeft = lic.date_fin
    ? Math.max(0, Math.ceil((new Date(lic.date_fin) - new Date()) / 86400000))
    : null;

  return res.json({
    valid:   true,
    type:    lic.type,                       // 'trial' | 'permanent'
    expires: lic.date_fin || null,           // null si permanente
    daysLeft,
    client:  lic.client_nom,
    message: lic.type === 'trial' && daysLeft !== null
      ? `Licence d'essai — ${daysLeft} jour${daysLeft !== 1 ? 's' : ''} restant${daysLeft !== 1 ? 's' : ''}.`
      : 'Licence active.'
  });
});

// ═══════════════════════════════════════════════════════════════
// API ADMIN — Gestion des clients et licences
// Toutes les routes nécessitent le header : x-admin-token
// ═══════════════════════════════════════════════════════════════

// ── Clients ───────────────────────────────────────────────────
app.get('/admin/clients', requireAdmin, (req, res) => {
  const clients = db.prepare(`
    SELECT c.*,
      COUNT(l.id) as nb_licences,
      SUM(CASE WHEN l.statut='active' THEN 1 ELSE 0 END) as nb_actives
    FROM clients c
    LEFT JOIN licences l ON c.id = l.client_id
    GROUP BY c.id
    ORDER BY c.created_at DESC
  `).all();
  res.json(clients);
});

app.post('/admin/clients', requireAdmin, (req, res) => {
  const { nom, email, telephone, societe, notes } = req.body;
  if (!nom || !email) return res.status(400).json({ error: 'nom et email requis.' });
  try {
    const r = db.prepare(`INSERT INTO clients (nom,email,telephone,societe,notes) VALUES (?,?,?,?,?)`)
      .run(nom, email, telephone || '', societe || '', notes || '');
    res.json({ id: r.lastInsertRowid, nom, email });
  } catch (e) {
    res.status(400).json({ error: 'Email déjà utilisé.' });
  }
});

app.put('/admin/clients/:id', requireAdmin, (req, res) => {
  const { nom, email, telephone, societe, notes } = req.body;
  db.prepare(`UPDATE clients SET nom=?,email=?,telephone=?,societe=?,notes=? WHERE id=?`)
    .run(nom, email, telephone || '', societe || '', notes || '', req.params.id);
  res.json({ success: true });
});

app.delete('/admin/clients/:id', requireAdmin, (req, res) => {
  const nb = db.prepare(`SELECT COUNT(*) as n FROM licences WHERE client_id=? AND statut='active'`).get(req.params.id);
  if (nb.n > 0) return res.status(400).json({ error: 'Ce client a des licences actives. Révoquez-les d\'abord.' });
  db.prepare(`DELETE FROM clients WHERE id=?`).run(req.params.id);
  res.json({ success: true });
});

// ── Licences ──────────────────────────────────────────────────
app.get('/admin/licences', requireAdmin, (req, res) => {
  const lics = db.prepare(`
    SELECT l.*, c.nom as client_nom, c.email as client_email, c.societe as client_societe
    FROM licences l
    JOIN clients c ON l.client_id = c.id
    ORDER BY l.created_at DESC
  `).all();
  res.json(lics);
});

app.get('/admin/licences/client/:clientId', requireAdmin, (req, res) => {
  const lics = db.prepare(`SELECT * FROM licences WHERE client_id=? ORDER BY created_at DESC`).all(req.params.clientId);
  res.json(lics);
});

// Créer une licence (essai ou permanente)
app.post('/admin/licences', requireAdmin, (req, res) => {
  const { client_id, type, duree_jours, notes } = req.body;
  if (!client_id || !type) return res.status(400).json({ error: 'client_id et type requis.' });

  // Génère une clé unique
  let cle;
  let attempts = 0;
  do {
    cle = generateKey();
    const existing = db.prepare(`SELECT id FROM licences WHERE cle=?`).get(cle);
    if (!existing) break;
    attempts++;
  } while (attempts < 10);

  const dateDebut = new Date().toISOString().slice(0, 10);
  let dateFin = null;

  if (type === 'trial') {
    const jours = parseInt(duree_jours) || 7;
    const fin   = new Date();
    fin.setDate(fin.getDate() + jours);
    dateFin = fin.toISOString().slice(0, 10);
  }
  // type === 'permanent' → dateFin reste null

  const r = db.prepare(`
    INSERT INTO licences (client_id,cle,type,statut,date_debut,date_fin,notes)
    VALUES (?,?,?,'active',?,?,?)
  `).run(client_id, cle, type, dateDebut, dateFin, notes || '');

  res.json({ id: r.lastInsertRowid, cle, type, date_debut: dateDebut, date_fin: dateFin });
});

// Révoquer une licence
app.post('/admin/licences/:id/revoquer', requireAdmin, (req, res) => {
  db.prepare(`UPDATE licences SET statut='revoked' WHERE id=?`).run(req.params.id);
  res.json({ success: true });
});

// Réactiver une licence
app.post('/admin/licences/:id/reactiver', requireAdmin, (req, res) => {
  const lic = db.prepare(`SELECT * FROM licences WHERE id=?`).get(req.params.id);
  if (!lic) return res.status(404).json({ error: 'Licence introuvable.' });

  // Si l'essai est expiré → prolonge de 7 jours depuis aujourd'hui
  let dateFin = lic.date_fin;
  if (lic.type === 'trial') {
    const fin = new Date();
    fin.setDate(fin.getDate() + 7);
    dateFin = fin.toISOString().slice(0, 10);
  }
  db.prepare(`UPDATE licences SET statut='active', date_fin=? WHERE id=?`).run(dateFin, req.params.id);
  res.json({ success: true, date_fin: dateFin });
});

// Convertir un essai en permanente
app.post('/admin/licences/:id/convertir', requireAdmin, (req, res) => {
  db.prepare(`UPDATE licences SET type='permanent', statut='active', date_fin=NULL WHERE id=?`).run(req.params.id);
  res.json({ success: true });
});

// Prolonger une licence d'essai
app.post('/admin/licences/:id/prolonger', requireAdmin, (req, res) => {
  const { jours } = req.body;
  const j = parseInt(jours) || 7;
  const lic = db.prepare(`SELECT * FROM licences WHERE id=?`).get(req.params.id);
  if (!lic) return res.status(404).json({ error: 'Licence introuvable.' });
  const base = lic.date_fin && new Date(lic.date_fin) > new Date() ? new Date(lic.date_fin) : new Date();
  base.setDate(base.getDate() + j);
  db.prepare(`UPDATE licences SET statut='active', date_fin=? WHERE id=?`).run(base.toISOString().slice(0,10), req.params.id);
  res.json({ success: true, date_fin: base.toISOString().slice(0,10) });
});

// ── Logs de validation ────────────────────────────────────────
app.get('/admin/logs', requireAdmin, (req, res) => {
  const logs = db.prepare(`
    SELECT v.*, l.client_id, c.nom as client_nom
    FROM validations_log v
    LEFT JOIN licences l ON v.licence_id = l.id
    LEFT JOIN clients c ON l.client_id = c.id
    ORDER BY v.created_at DESC LIMIT 200
  `).all();
  res.json(logs);
});

// ── Statistiques dashboard ────────────────────────────────────
app.get('/admin/stats', requireAdmin, (req, res) => {
  const stats = {
    nb_clients:             db.prepare(`SELECT COUNT(*) as n FROM clients`).get().n,
    nb_licences_actives:    db.prepare(`SELECT COUNT(*) as n FROM licences WHERE statut='active'`).get().n,
    nb_licences_essai:      db.prepare(`SELECT COUNT(*) as n FROM licences WHERE statut='active' AND type='trial'`).get().n,
    nb_licences_perm:       db.prepare(`SELECT COUNT(*) as n FROM licences WHERE statut='active' AND type='permanent'`).get().n,
    nb_licences_revoquees:  db.prepare(`SELECT COUNT(*) as n FROM licences WHERE statut='revoked'`).get().n,
    nb_validations_auj:     db.prepare(`SELECT COUNT(*) as n FROM validations_log WHERE date(created_at)=date('now')`).get().n,
    nb_validations_total:   db.prepare(`SELECT COUNT(*) as n FROM validations_log WHERE resultat='success'`).get().n,
    licences_expirant_bientot: db.prepare(`
      SELECT l.cle, l.date_fin, c.nom, c.email
      FROM licences l JOIN clients c ON l.client_id=c.id
      WHERE l.statut='active' AND l.date_fin IS NOT NULL
        AND julianday(l.date_fin) - julianday('now') BETWEEN 0 AND 7
      ORDER BY l.date_fin
    `).all(),
  };
  res.json(stats);
});

app.listen(PORT, () => {
  console.log(`✓ GestPro License Server démarré sur http://localhost:${PORT}`);
  console.log(`  Admin token : ${ADMIN_TOKEN}`);
  console.log(`  DB path     : ${process.env.DB_PATH || 'gestpro_licenses.db'}`);
});
