# Production Deployment Walkthrough — Atlas Massage

## 1. Server Prerequisites

On a fresh Ubuntu/Debian VPS:

```bash
# Node 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# PostgreSQL 15+
sudo apt-get install -y postgresql postgresql-contrib

# Nginx
sudo apt-get install -y nginx

# PM2
npm install -g pm2

# Certbot (TLS)
sudo apt-get install -y certbot python3-certbot-nginx
```

---

## 2. Clone and Install

```bash
git clone <your-repo> /var/www/atlasmassage
cd /var/www/atlasmassage
npm install
```

---

## 3. PostgreSQL Setup

```bash
sudo -u postgres psql <<EOF
CREATE DATABASE atlasmassage;
CREATE USER atlas WITH ENCRYPTED PASSWORD 'your_strong_password_here';
GRANT ALL PRIVILEGES ON DATABASE atlasmassage TO atlas;
EOF
```

---

## 4. Environment File

```bash
cp .env.example apps/api/.env
nano apps/api/.env
```

Set every value in the file. Key changes from the example:

```env
NODE_ENV=production
PORT=3001

# Database — use the postgres user you created above
DB_HOST=localhost
DB_NAME=atlasmassage
DB_USER=atlas
DB_PASSWORD=your_strong_password_here
DB_SSL=false          # true if your host requires SSL connections

# Secrets — generate with: node -e "console.log(require('crypto').randomBytes(64).toString('hex'))"
JWT_ACCESS_SECRET=<64-char random hex>
JWT_REFRESH_SECRET=<different 64-char random hex>

# Your live domain (no trailing slash)
CORS_ORIGIN=https://atlasmassage.com
APP_URL=https://atlasmassage.com
API_URL=https://atlasmassage.com

# Log level — use 'warn' in production to reduce noise
LOG_LEVEL=warn
```

---

## 5. Stripe Setup

The rules behind the integration are in
`docs/adr/ADR-0016-stripe-billing-integration.md`. Do everything below in the
Stripe Dashboard with **Live mode** selected (the sandbox/test toggle off).

### 5.1 Account and public details (Settings → Business)

1. Clear any open verification requests on the account home page and confirm
   payouts are enabled to the business checking account. A new account's first
   payout typically arrives 7–14 days after its first charge.
2. **Statement descriptor:** set something clients recognize on their card
   statement, e.g. `ATLAS BODYWORK`. An unfamiliar descriptor is a common cause
   of disputes.
3. **Public details:** support email, support phone, and website
   (`https://atlasbodywork.org`). These appear on receipts and Checkout.
4. **Branding:** logo, icon, brand and accent colors. Used by the gift card
   Checkout page and by email receipts.
5. Turn on two-factor authentication for every Dashboard user
   (Settings → Team and security).

### 5.2 Customer emails and subscription recovery

1. **Settings → Emails (Customer emails):** turn on receipts for successful
   payments and for refunds.
2. **Settings → Billing → Revenue recovery:** turn on Smart Retries and the
   failed-payment emails to customers.
3. Choose what happens after the final retry. Prefer **cancel the
   subscription**: Stripe sends `customer.subscription.deleted` and the app marks
   the membership `cancelled`. "Leave past due" also works, but the membership
   then stays `past_due` with credits frozen until someone cancels it.

Membership products and prices are **not** created by hand. `ensurePlanPrice`
creates the live product and price the first time someone subscribes to a plan,
and the production seed carries no Stripe IDs.

### 5.3 Payment methods (Settings → Payment methods)

1. Make sure **Cards** and **Link** are enabled. The booking and membership
   modals request exactly `card` and `link` (ADR-0016); Apple Pay and Google Pay
   ride on `card`.
2. **Payment method domains:** add `atlasbodywork.org` (and `www.atlasbodywork.org`
   if it serves the site). In live mode, Apple Pay does not appear in the Payment
   Element until the domain is registered.
3. Gift card purchases use Stripe Checkout without a fixed method list, so every
   method enabled on this page (Cash App Pay, Klarna, Affirm, …) is offered
   there. Checkout handles redirects, so that is safe; disable anything you do
   not want to offer.
4. Sales tax: whether massage services are taxable depends on the state. If they
   are, evaluate Stripe Tax; otherwise nothing to do.

### 5.4 Webhook endpoint (Developers → Webhooks → Add endpoint)

- URL: `https://atlasbodywork.org/api/v1/payments/webhook`
- Leave the API version at the account default. The code reads webhook objects
  through version-tolerant helpers (ADR-0016), so do not try to match
  `STRIPE_API_VERSION`.
- Subscribe to **all seven** events handled in
  `apps/api/src/services/paymentService.js`:

  | Event | What breaks without it |
  |---|---|
  | `payment_intent.succeeded` | Payments stay pending; prepaid bookings never confirm |
  | `payment_intent.payment_failed` | Failed payments are never marked failed |
  | `invoice.payment_succeeded` | Monthly membership credits never renew |
  | `invoice.payment_failed` | Memberships never move to `past_due` |
  | `customer.subscription.updated` | Status and cancel-at-period-end drift from Stripe |
  | `customer.subscription.deleted` | Cancelled memberships stay active |
  | `checkout.session.completed` | **Purchased gift cards never activate** |

- Copy the **Signing secret** (`whsec_...`).

### 5.5 API keys (Developers → API keys)

1. Copy the **Publishable key** (`pk_live_...`).
2. For the server, prefer a **restricted key** (`rk_live_...`) over the full
   secret key. The code calls these resources, so grant **Write** on each:
   Customers, PaymentIntents, PaymentMethods, SetupIntents, Subscriptions,
   Products, Prices, and Checkout Sessions. Leave everything else at None. If a
   new Stripe call is added later, the key needs that permission too; a missing
   permission fails with a `permission_error`.

### 5.6 Connect the app to live mode

Server `.env`:

```env
STRIPE_SECRET_KEY=rk_live_...     # or sk_live_...
STRIPE_WEBHOOK_SECRET=whsec_...
```

Frontend, in `apps/web/.env.production`:

```env
VITE_STRIPE_PUBLISHABLE_KEY=pk_live_...
```

Vite inlines this at **build time**: rebuild the frontend (§9) after changing
it; restarting the API does not pick it up. `apps/web/.env` holds the test key
for local development; leave it alone.

If the production database ever held IDs from the sandbox or another Stripe
account, run `scripts/reset-stripe-ids.sql` once after switching keys. It is
destructive (deletes saved cards, cancels Stripe-billed memberships), so only do
this when nothing in the old account is real.

Then restart the API (`pm2 restart atlas-api`).

### 5.7 Live smoke test

With a real card of your own:

1. Book an appointment that takes payment.
2. Buy a $5 gift card, and confirm it shows as active.
3. Sign up for the cheapest membership, and confirm credits are granted.
4. In Developers → Webhooks → (endpoint) → Event deliveries, confirm every
   delivery returned `200`.
5. Refund the payments, and cancel the membership in the app.

### 5.8 In-person payments with a Stripe reader

The web app has no Terminal integration, so the simplest route is a reader that
runs Stripe's own no-code app (**standalone mode**). Charges land in the same
Stripe balance and payouts as online payments.

**Choosing hardware** (US):

| Option | Code needed | Notes |
|---|---|---|
| **Stripe Reader S700** (WiFi) / **S710** (adds cellular) | None, via standalone mode | Recommended. Countertop or handheld touchscreen, on-reader tipping, chip/tap/swipe |
| Stripe Terminal app with Tap to Pay on a compatible iPhone or Android phone | None | No hardware to buy; contactless cards and wallets only (no chip insert or swipe), no on-reader tipping |
| BBPOS WisePOS E, Stripe Reader M2 | Yes (SDK or server-driven integration) | Do not buy these unless the app gains a Terminal integration |

**Setup walkthrough (S700/S710):**

1. **Order:** Dashboard → Terminal → **Shop**
   (`https://dashboard.stripe.com/terminal/shop`). Add the S700 or S710; the
   dock is worth it for countertop use. At checkout you can pre-select a
   Location, which registers the reader automatically when it ships. If you do,
   skip step 4.
2. **Create a Location:** Terminal → **Locations** → add one with the studio's
   address. Every reader must belong to a location.
3. **Power up and connect:** plug in the supplied USB-C cable and power adapter
   (use Stripe's; it needs 12W) and hold the power button. To join WiFi, swipe
   right from the left edge → **Settings** → enter the admin passcode `07139`
   (Stripe's published default) → **Wi-Fi settings**. Leave the reader plugged
   in and powered on overnight; that is when it installs required software
   updates.
4. **Register:** an unregistered reader shows a pairing code on screen (or
   generate one under the reader's admin **Settings**). In the Dashboard:
   Terminal → **Readers** → **Register reader** → enter the code → name it
   (e.g. `Front desk`) → assign the Location → **Register**. Registering by
   serial number or order number from the same page also works.
5. **Enable standalone mode:** Terminal → Readers → **Settings** (the
   configuration editor; choose **All** if it only shows *Mobile app*) →
   **Ready-made apps** → **Standalone mode** → turn on **Enabled** →
   **Apply changes**. Here you can also configure tipping and require a
   passcode for on-reader refunds. Turn on the refund passcode, because the
   reader sits where clients can reach it.
6. **Reboot the reader.** It comes back in standalone mode.
7. **Test with a real card:** tap the splash screen, enter `$1.00`, pay, then
   refund it on the reader or from the Dashboard (Payments).

**Taking a payment:** tap the splash screen → enter the amount (use `+` for
multiple line items) → optionally add a note → the client taps, inserts, or
swipes. After a successful payment the client is offered an email receipt.
Refund on the reader (passcode), or from Payments in the Dashboard.

**How it relates to the app:**

- In-person charges are **not** linked to appointments. The webhook receives
  `payment_intent.succeeded` for them, finds no matching payment and no
  `appointmentId` in metadata, and ignores them. Mark the appointment's status
  in the owner dashboard yourself.
- Put the client name or appointment date in the reader's **note** field. It is
  stored on the PaymentIntent as `metadata.x_terminal_standalone_note` and makes
  reconciliation possible later.
- Memberships, membership credits, and gift card redemption are online-only.
  Standalone mode cannot redeem a gift card balance or save a card for
  no-show fees.
- Standalone mode needs internet access. It has no offline mode.
- Receipts from the reader are card-payment confirmations, not tax invoices.

---

## 6. Email (SMTP)

The email service (`apps/api/src/services/emailService.js`) sends if `EMAIL_HOST` is set, otherwise logs to console. For production, choose an SMTP provider:

**Postmark** (recommended — deliverability-focused, free up to 100/month):

1. Sign up at postmarkapp.com → create a Server → get API token
2. Add and verify your sender domain (DNS TXT record)

```env
EMAIL_HOST=smtp.postmarkapp.com
EMAIL_PORT=587
EMAIL_USER=<your-postmark-api-token>
EMAIL_PASSWORD=<same-api-token>
EMAIL_FROM=noreply@atlasmassage.com
```

**SendGrid** alternative:

```env
EMAIL_HOST=smtp.sendgrid.net
EMAIL_PORT=587
EMAIL_USER=apikey
EMAIL_PASSWORD=<your-sendgrid-api-key>
EMAIL_FROM=noreply@atlasmassage.com
```

---

## 7. Twilio SMS

1. Sign up at twilio.com → create a project
2. Get a phone number (US local number, ~$1/month)
3. From the Twilio console dashboard, copy **Account SID** and **Auth Token**

```env
TWILIO_ACCOUNT_SID=ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
TWILIO_AUTH_TOKEN=your_auth_token
TWILIO_FROM_NUMBER=+15551234567   # the Twilio number you purchased
```

The SMS service (`apps/api/src/services/smsService.js`) detects placeholder values and falls back to console-log — it becomes live the moment you set real credentials.

---

## 8. Run Migrations and Production Seed

```bash
cd /var/www/atlasmassage

# Run all migrations
NODE_ENV=production npm run migrate --workspace=apps/api

# Seed reference data (membership plans, services, business hours, testimonials, owner accounts)
# This script refuses to run unless NODE_ENV=production
NODE_ENV=production npm run seed:production --workspace=apps/api
```

> **Note:** The seed inserts `benmvachon@gmail.com` with password `changeme123!`. Change that password immediately after first login.

---

## 9. Build the Frontend

```bash
cd /var/www/atlasmassage
npm run build --workspace=apps/web

# Copy the build output to the nginx web root
sudo mkdir -p /var/www/atlasmassage/web
sudo cp -r apps/web/dist/* /var/www/atlasmassage/web/
sudo chown -R www-data:www-data /var/www/atlasmassage/web
```

---

## 10. Start the API with PM2

```bash
cd /var/www/atlasmassage/apps/api

# Start with the production ecosystem config
pm2 start ecosystem.config.js --env production

# Save the process list so it survives reboots
pm2 save
pm2 startup   # follow the printed instructions to register the init service
```

Check it's running:

```bash
pm2 status
curl http://localhost:3001/health
```

The PM2 config runs in cluster mode (`instances: 'max'`) across all CPU cores with a 512 MB memory ceiling per instance and auto-restart on crashes.

---

## 11. Nginx and TLS

> **`infrastructure/nginx.conf` is a starting template, not the deployed file.**
> It is copied *once* at provisioning time and then maintained by hand on each
> server. Editing it in the repo changes nothing on a running box. Real servers
> diverge quickly — certbot rewrites the certificate paths, and staging uses a
> different hostname, a Cloudflare origin certificate, and a different web root.
> Always read the live config before changing anything (see §11.2).

Copy the existing config (already written for your domain):

```bash
sudo cp /var/www/atlasmassage/infrastructure/nginx.conf /etc/nginx/sites-available/atlasmassage
sudo ln -s /etc/nginx/sites-available/atlasmassage /etc/nginx/sites-enabled/
sudo rm /etc/nginx/sites-enabled/default

# Test the config
sudo nginx -t
```

Get a free TLS certificate via Let's Encrypt:

```bash
sudo certbot --nginx -d atlasmassage.com -d www.atlasmassage.com
```

Certbot will auto-update the nginx config with the real certificate paths (the paths in `infrastructure/nginx.conf` are placeholders) and configure auto-renewal.

```bash
sudo systemctl enable nginx
sudo systemctl restart nginx
```

### 11.1 Assets that live outside the web root

The SPA build is the nginx `root`, but two asset trees are **not** part of it —
they live in the API's checkout and are written to at runtime by owner uploads:

| URL prefix        | On disk                                          |
|-------------------|--------------------------------------------------|
| `/headshots/`     | `apps/api/public/headshots/`                     |
| `/essays/images/` | `apps/api/public/essays/images/`                 |

Every one of these needs its own `location`. Without one the request falls
through to the SPA fallback (`try_files $uri $uri/ /index.html`), which answers
**200 with `text/html` and the index.html shell** — an image URL that looks
successful but renders blank. That is the signature of a missing block here.

Serve them straight from disk rather than proxying static files through Node:

```nginx
location /headshots/ {
    alias /var/www/atlasmassage/apps/api/public/headshots/;
    expires 30d;
}

location /essays/images/ {
    alias /var/www/atlasmassage/apps/api/public/essays/images/;
    expires 30d;
}
```

Note the **trailing slash on both the location and the `alias`** — omitting
either breaks path joining. The API must still be able to write to these
directories, so they stay owned by the user PM2 runs as, not `www-data`.

`expires 30d` is safe because replacing an image through the dashboard writes a
new generated filename and repoints the database row — a live URL's bytes never
change. Use `expires`, **not** `add_header Cache-Control`: a single `add_header`
inside a `location` discards every inherited one, silently stripping the
security headers from these responses.

PDFs are deliberately excluded. `apps/api/public/essays/pdfs/` must **never**
get a `location` block — downloads go through `GET /api/v1/essays/:slug/pdf` so
they stay gated on the essay being published. See ADR-0013.

### 11.2 Finding and editing the live config

The file is normally `/etc/nginx/sites-available/atlasmassage`, symlinked from
`sites-enabled/`. Confirm rather than assume — `nginx -T` dumps the fully
resolved config with a marker before each included file:

```bash
sudo nginx -T | grep -E '^# configuration file'          # every file in play
sudo grep -rn server_name /etc/nginx/sites-enabled/ /etc/nginx/conf.d/
```

Add location blocks **inside the `listen 443` server block** for that hostname.
Then:

```bash
sudo cp /etc/nginx/sites-available/atlasmassage{,.bak}   # certbot writes here too
sudo nginx -t && sudo systemctl reload nginx
```

### 11.3 When a fix does not appear to take

If Cloudflare fronts the server (a `/etc/ssl/cloudflare/origin.pem` certificate
is the tell), it caches by file extension and **will have cached the broken
`text/html` responses**. Test each layer bottom-up to find where it breaks:

```bash
# 1. Express directly — bypasses nginx and Cloudflare
curl -I http://127.0.0.1:3001/essays/images/<file>.jpg

# 2. nginx directly — bypasses Cloudflare
curl -I --resolve <domain>:443:127.0.0.1 https://<domain>/essays/images/<file>.jpg

# 3. Through Cloudflare — compare cf-cache-status
curl -I https://<domain>/essays/images/<file>.jpg
```

The layer where `Content-Type` stops being `image/jpeg` is the one at fault. If
only step 3 is wrong, purge the Cloudflare cache for those URLs.

---

## 12. Verify End-to-End

```bash
# API health through nginx
curl https://atlasmassage.com/health

# Public API endpoint
curl https://atlasmassage.com/api/v1/services

```

Log monitoring:

```bash
pm2 logs atlas-api --lines 50
tail -f /var/log/atlasmassage/api-error.log
```

Stripe webhook delivery: Developers → Webhooks → (endpoint) → Event deliveries
should show `200` for every event from the §5.7 smoke test.

---

## 13. Encrypted Backups

`scripts/backup.sh` (run by `atlas-backup.timer`) encrypts every dump with
[age](https://age-encryption.org) before it touches disk. The database contains
client health records; unencrypted dumps sitting in `/var/backups` were the
single largest exposure in the old setup. See `docs/adr/ADR-0014-phi-handling.md`.

### Generating the key — do this on your laptop, not the server

```bash
age-keygen -o atlas-backup-key.txt
# Public key: age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p
```

Store `atlas-backup-key.txt` somewhere durable and off this server — a password
manager entry and one offline copy. **If you lose it, every backup is
permanently unreadable.** There is no recovery path; that is the point.

### Configuring the server

Add the **public** key to `/var/www/atlasmassage/apps/api/.env`:

```bash
BACKUP_AGE_RECIPIENT=age1ql3z7hjy54pw3hyww5ayyfg7zqgvc7w3j2elw8zmrj2kg5sfn9aqmcac8p
```

Install age and run the job once by hand:

```bash
sudo apt install age
sudo systemctl start atlas-backup.service
tail -20 /var/log/atlasmassage/backup.log
```

The script **fails closed**: if `age` is missing or `BACKUP_AGE_RECIPIENT` is
unset it exits non-zero and writes nothing. A loudly failing backup gets fixed;
a silently plaintext one does not. Do not "fix" a failure by removing the check.

### Restoring

Restore requires the private key, so do it on the machine that holds it:

```bash
scp deploy@atlasmassage.com:/var/backups/atlasmassage/daily/atlas_2026-08-03_020000.dump.age .
age -d -i atlas-backup-key.txt atlas_2026-08-03_020000.dump.age > restored.dump
pg_restore -h localhost -U atlas -d atlasmassage_restore restored.dump
```

**Verify a restore now, not during an incident.** An encrypted backup you have
never decrypted is not yet a backup.

### Migrating from the old plaintext backups

Any pre-existing `*.dump` files are unencrypted clinical data. Once you have
confirmed an encrypted restore works, delete them:

```bash
find /var/backups/atlasmassage -name '*.dump' -not -name '*.dump.age' -delete
```

The backup script warns about leftovers on every run until they are gone.

---

## The `deploy` User

CI deploys over SSH. `.github/workflows/ci.yml` runs, on every push to `main`
that passes lint/test/build:

```yaml
uses: appleboy/ssh-action@v1
with:
  host:     ${{ secrets.DEPLOY_HOST }}
  username: ${{ secrets.DEPLOY_USER }}
  key:      ${{ secrets.DEPLOY_SSH_KEY }}
  script:   /home/deploy/atlas-deploy.sh
```

Two things follow from that, and both are easy to trip over:

- **`atlas-deploy.sh` is not in this repository.** It exists only at
  `/home/deploy/atlas-deploy.sh` on the server. It is not version-controlled,
  not reviewed, and not backed up. Read it before assuming what a deploy does.
- **Authentication is key-based, not password-based.** The account is expected
  to have a locked password (`adduser --disabled-password`), which is correct
  and not a problem to fix.

`infrastructure/atlas-backup.service` also runs as `User=deploy`.

### Passwords and sudo

A locked password does **not** stop you from acting as `deploy`.
`sudo -u deploy <cmd>` authenticates *you* and checks *your* sudoers entry for
permission to run as that user — it never prompts for the target's password.
(`su - deploy` does, which is why it fails on a `--disabled-password` account.)

If the deploy script contains `sudo` — the frontend steps in §9 do
(`sudo cp`, `sudo chown`) — then `deploy` must have **`NOPASSWD`** sudo. A
non-interactive SSH session cannot answer a password prompt; it would hang and
the deploy would fail. Verify rather than assume:

```bash
sudo passwd -S deploy    # P = password set, NP = none, L = locked
sudo -l -U deploy        # what deploy may run via sudo
sudo -l                  # what YOU may run, and as which users
sudo grep -rn deploy /etc/sudoers /etc/sudoers.d/
```

### Which user runs what

| Task | Run as |
|---|---|
| `nginx -t`, `systemctl reload nginx`, editing `/etc/nginx/**` | you, with `sudo` (needs root) |
| Application deploy (pull, build, `pm2 reload`) | `deploy`, via CI |
| Writing to `apps/api/public/**` (uploads) | the user PM2 runs as |

Administering nginx is a root task. There is no reason to become `deploy` for
it — that account exists to deploy the application, not to configure the server.

---

## Per-Server Facts Worth Recording

These differ between environments and are **not** derivable from this repo.
Fill in as they are established, so the next person does not have to guess.

| | Production |
|---|---|
| Hostname | `atlasbodywork.org` (the server's previous hostname 301-redirects here) |
| TLS | Cloudflare origin certificate, under `/etc/ssl/cloudflare/` |
| Fronted by Cloudflare | yes (caches by extension; purge after asset fixes) |
| nginx web root | `/var/www/atlasmassage/apps/web/dist` (built in place) |
| nginx site file | `/etc/nginx/sites-available/atlasmassage` |

Note the web root: this server serves `dist/` directly out of the checkout,
not the copied `/var/www/atlasmassage/web` described in §9. A `root` path
copied from §9 will silently serve nothing.

---

## Checklist

| Item | Location |
|---|---|
| Change owner account passwords | First login after seed |
| Stripe statement descriptor, public details, branding set | §5.1 |
| Stripe receipts, Smart Retries, final-retry action configured | §5.2 |
| Payment method domain `atlasbodywork.org` registered | §5.3 |
| Live keys in server `.env` and `apps/web/.env.production`, frontend rebuilt | §5.6 |
| Live smoke test passed and refunded | §5.7 |
| Sender domain verified in SMTP provider | Provider dashboard |
| Twilio phone number purchased | Twilio console |
| Stripe webhook endpoint registered with all 7 events | §5.4 |
| TLS cert auto-renewal confirmed | `sudo certbot renew --dry-run` |
| PM2 startup init service registered | Output of `pm2 startup` |
| `/headshots/` and `/essays/images/` location blocks present | §11.1 |
| Essay hero images present on disk after deploy | `ls apps/api/public/essays/images/` |
| Cloudflare cache purged after any asset-routing fix | §11.3 |
| `age` installed and `BACKUP_AGE_RECIPIENT` set | §13 |
| Backup private key stored off-server | §13 |
| Encrypted restore verified at least once | §13 |
| Legacy unencrypted `*.dump` files deleted | §13 |
