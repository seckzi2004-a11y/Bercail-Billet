# Déploiement gratuit

⚠️ Les offres gratuites changent : vérifie les conditions actuelles chez chaque hébergeur.

## A. Test rapide : Render / Koyeb (Docker)

Limites : l'app s'endort et le disque est effacé au redéploiement → **sandbox uniquement, pas de vraies ventes**.

1. Mets le dossier sur GitHub (sans `.env`, déjà dans `.gitignore`).
2. Render : *New → Web Service* → ton dépôt → Runtime **Docker**, plan Free.
   Koyeb : *Create Service* → GitHub → Builder **Dockerfile**, instance gratuite.
3. Variables d'environnement :
   ```
   PAYMENT_PROVIDER=dexpay      (ou mock pour juste voir le site, sans NODE_ENV=production)
   DEXPAY_BASE_URL=https://api-sandbox.dexpay.africa/api/v1
   DEXPAY_API_KEY=pk_test_...
   DEXPAY_API_SECRET=sk_test_...
   ADMIN_USER=admin
   ADMIN_PASSWORD=<mot de passe long>
   JWT_SECRET=<chaîne aléatoire longue>
   BASE_URL=https://<nom-attribué>.onrender.com
   SEED=1
   ```
   `BASE_URL` : déploie une 1re fois, copie l'adresse attribuée, ajoute-la, puis redéploie.
4. Dans le tableau de bord DEXPAY, l'URL de webhook est envoyée à chaque paiement (`BASE_URL/webhooks/payment`).

> `NODE_ENV=production` est déjà fixé par le Dockerfile et **interdit `PAYMENT_PROVIDER=mock`**.
> Pour voir le site en simulation sur Render, ajoute la variable `NODE_ENV=development`.

## B. Vraie mise en ligne gratuite : VM Oracle Cloud « Always Free »

Disque persistant + serveur toujours allumé. Carte bancaire demandée pour vérifier le compte (pas de débit sur l'offre gratuite).

### 1. Créer la VM
- Oracle Cloud → *Compute → Create instance* → image **Ubuntu 22.04**, forme **VM.Standard.E2.1.Micro** (Always Free) ou Ampere A1.
- Ajoute ta clé SSH. Note l'IP publique.
- Réseau : dans la *Security List* du sous-réseau, ouvre les ports **80** et **443** (TCP, source 0.0.0.0/0).

### 2. Sous-domaine gratuit
- https://www.duckdns.org → crée un sous-domaine (ex. `mes-billets`) et pointe-le vers l'IP de la VM.
- Remplace `mes-billets.duckdns.org` dans `deploy/Caddyfile`.

### 3. Installer sur la VM
```bash
ssh ubuntu@<IP>
# pare-feu Ubuntu (Oracle en ajoute un en plus du réseau cloud)
sudo iptables -I INPUT -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT -p tcp --dport 443 -j ACCEPT
sudo apt-get install -y iptables-persistent && sudo netfilter-persistent save

# Node 22
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs unzip
sudo npm i -g pm2

# Caddy (HTTPS automatique)
sudo apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | sudo gpg --dearmor -o /usr/share/keyrings/caddy.gpg
curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | sudo tee /etc/apt/sources.list.d/caddy.list
sudo apt-get update && sudo apt-get install -y caddy
```

### 4. Déployer l'app
```bash
# depuis ton PC
scp tickets-concerts.zip ubuntu@<IP>:~
# sur la VM
unzip tickets-concerts.zip && cd tickets-concerts
npm ci --omit=dev
cp .env.example .env && nano .env     # voir ci-dessous
pm2 start deploy/ecosystem.config.js
pm2 save && pm2 startup               # exécute la commande affichée
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile && sudo systemctl reload caddy
```

`.env` de production :
```
NODE_ENV=production
PORT=3000
BASE_URL=https://mes-billets.duckdns.org
PAYMENT_PROVIDER=dexpay
DEXPAY_BASE_URL=https://api-sandbox.dexpay.africa/api/v1   # sandbox d'abord, puis URL de production
DEXPAY_API_KEY=...
DEXPAY_API_SECRET=...
ADMIN_USER=admin
ADMIN_PASSWORD=<long et unique>
JWT_SECRET=<openssl rand -hex 32>
```
(`NODE_ENV=production` est lu par pm2 via l'ecosystem ; `.env` est chargé par l'app.)

### 5. Sauvegarde quotidienne de la base
```bash
mkdir -p ~/backups
crontab -e
# ajoute :
0 3 * * * sqlite3 ~/tickets-concerts/data.db ".backup ~/backups/data-$(date +\%F).db" && find ~/backups -mtime +14 -delete
```
(`sudo apt-get install -y sqlite3`). Copie de temps en temps les sauvegardes hors de la VM.

### 6. Vérifier
- `https://mes-billets.duckdns.org` s'affiche en HTTPS.
- `pm2 logs billetterie` : pas d'erreur.
- Passe un paiement sandbox complet avant d'ouvrir au public.

## Test depuis ton PC (Cloudflare Tunnel, gratuit)
```bash
npm start                                  # dans un terminal
cloudflared tunnel --url http://localhost:3000   # dans un autre
```
Copie l'adresse `https://xxxx.trycloudflare.com` dans `BASE_URL`, puis relance l'app. Elle change à chaque lancement et ne marche que PC allumé.
