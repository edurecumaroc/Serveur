# GestPro — Serveur de licences

Serveur Node.js + Express + SQLite pour gérer les licences de GestPro.

---

## 📁 Structure

```
license-server/
├── server.js              ← API Express (routes /validate + /admin/*)
├── package.json
├── dashboard/
│   └── index.html         ← Tableau de bord admin (interface web)
├── gestpro_licenses.db    ← Base SQLite (créée automatiquement)
└── README.md
```

---

## 🚀 Installation locale

```bash
cd license-server
npm install
node server.js
# → http://localhost:3001
```

**Dashboard admin :** http://localhost:3001  
**Token par défaut :** `admin_token_changez_moi`

---

## 🌐 Déploiement en production

### Option A — Railway.app (recommandé, gratuit jusqu'à 5$/mois)

1. Créez un compte sur https://railway.app
2. "New Project" → "Deploy from GitHub repo"
3. Ajoutez les variables d'environnement :
   ```
   LICENSE_SECRET = votre_secret_32_chars_minimum
   ADMIN_TOKEN    = votre_token_admin_fort
   PORT           = 3001
   ```
4. Copiez l'URL générée (ex: `https://gestpro-license.up.railway.app`)

### Option B — Render.com (gratuit avec limitations)

1. Créez un compte sur https://render.com
2. "New Web Service" → connectez votre repo GitHub
3. Build Command : `npm install`
4. Start Command : `node server.js`
5. Ajoutez les variables d'environnement (même que Railway)

### Option C — VPS (5€/mois, Contabo / Hostinger)

```bash
# Sur le VPS
git clone votre-repo
cd license-server
npm install
# Avec PM2 pour la persistance
npm install -g pm2
pm2 start server.js --name gestpro-license
pm2 save
pm2 startup
# Nginx reverse proxy sur port 80/443 → 3001
```

---

## 🔧 Configuration dans GestPro.html

Une fois le serveur déployé, modifiez la ligne dans `GestPro.html` :

```javascript
// Ligne ~1290 dans GestPro.html
const LICENSE_API = 'https://VOTRE-URL.railway.app/validate';
```

---

## 📋 Routes API

### Validation (publique)
```
GET /validate?key=GESTPRO-XXXXXXXXXX-XXXXXXXXXXX
→ { valid, type, expires, daysLeft, message }
```

### Admin (token requis dans header x-admin-token)

| Méthode | Route | Description |
|---|---|---|
| GET | /admin/stats | Statistiques dashboard |
| GET | /admin/clients | Liste des clients |
| POST | /admin/clients | Créer un client |
| PUT | /admin/clients/:id | Modifier un client |
| DELETE | /admin/clients/:id | Supprimer un client |
| GET | /admin/licences | Liste des licences |
| POST | /admin/licences | Créer une licence |
| POST | /admin/licences/:id/revoquer | Révoquer |
| POST | /admin/licences/:id/reactiver | Réactiver |
| POST | /admin/licences/:id/convertir | Essai → Permanente |
| POST | /admin/licences/:id/prolonger | Prolonger (body: {jours}) |
| GET | /admin/logs | 200 derniers logs |

---

## 🔐 Sécurité

- Changez **absolument** `LICENSE_SECRET` et `ADMIN_TOKEN` en production
- Rate limiting : 30 requêtes/minute par IP sur `/validate`
- HTTPS obligatoire en production (Railway/Render le fournissent automatiquement)
- Le dashboard admin est protégé par token (à ne pas partager)

---

## 🔄 Workflow commercial

```
1. VOUS créez le client dans le dashboard admin
2. VOUS créez une licence d'essai (7 jours)
3. VOUS copiez la clé générée et l'envoyez au client par email
4. CLIENT ouvre GestPro → Licence → Saisit la clé → Validé ✓
5. Accord signé → VOUS convertissez l'essai en licence permanente
   (ou créez une nouvelle licence permanente)
6. CLIENT relance GestPro → validé automatiquement ✓
```

---

## 📊 Grace period offline

Si votre serveur est inaccessible, GestPro tolère **3 jours** d'utilisation
hors ligne (configurable via `GRACE_PERIOD` dans GestPro.html).
Après ce délai, l'application passe en lecture seule jusqu'à reconnexion.

---

## Variables d'environnement

| Variable | Par défaut | Description |
|---|---|---|
| `PORT` | 3001 | Port d'écoute |
| `LICENSE_SECRET` | (insécurisé) | Secret de signature des clés |
| `ADMIN_TOKEN` | (insécurisé) | Token d'accès admin |
| `DB_PATH` | ./gestpro_licenses.db | Chemin vers la base SQLite |
