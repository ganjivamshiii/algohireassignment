# Deploying a public demo

The whole platform is one `docker compose` project, so the simplest public deployment is one Linux VM. A 4 vCPU / 8 GB machine (e.g. a Hetzner CPX31, DigitalOcean 8 GB droplet or AWS t3.large) runs the 20k-candidate demo comfortably.

## 1. Server

```bash
# Ubuntu 24.04
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER && newgrp docker
git clone <your repo url> parikshahub && cd parikshahub
```

## 2. Configuration

Copy [.env.example](../.env.example) to `.env` next to `docker-compose.yml` (`.env` is gitignored) and set:

```bash
JWT_SECRET=<long random string>              # openssl rand -hex 32, like every secret below
GATEWAY_SECRET=<long random string>
POSTGRES_PASSWORD=<long random string>       # set before the first start: Postgres reads it only when its volume is created
MINIO_ROOT_USER=<name>
MINIO_ROOT_PASSWORD=<long random string>     # also set before the first start
PUBLIC_BASE_URL=https://exam.example.com/api/allocation   # printed in admit-card QR codes
S3_PUBLIC_ENDPOINT=https://files.example.com             # where browsers fetch signed PDF/sheet links
GATEWAY_PUBLIC_URL=https://pay.example.com               # simulator checkout page shown to candidates
ENABLE_TEST_CONTROLS=true                    # keep true for the demo (clock, chaos, faults); false for anything real
```

With `ENABLE_TEST_CONTROLS=false`, every service refuses to start while a secret is unset or still at its public dev value ([packages/common/src/env.ts](../packages/common/src/env.ts)), so a forgotten secret stops the deploy instead of leaving it open.

## 3. TLS and routing (Caddy)

Only the web UI (8080), MinIO (9000) and the gateway simulator (4001) need to be public; the UI proxies every API under `/api/<service>/`. `/etc/caddy/Caddyfile`:

```
exam.example.com  { reverse_proxy localhost:8080 }
files.example.com { reverse_proxy localhost:9000 }
pay.example.com   { reverse_proxy localhost:4001 }
```

```bash
sudo apt install -y caddy && sudo systemctl reload caddy   # certificates are issued automatically
```

Firewall: allow 22, 80 and 443 only (`ufw allow OpenSSH; ufw allow 80; ufw allow 443; ufw enable`). The API ports in compose are bound for local use; on a server, either remove their `ports:` entries or keep the firewall closed.

## 4. Start and seed

```bash
docker compose up -d --build
docker compose run --rm runner all          # optional: brings every stage (allocation → results) to life with data
```

The demo is now at `https://exam.example.com`. Logins are in the README.

## 5. Updating and resetting

```bash
git pull && docker compose up -d --build    # rolling restart; migrations run first in the migrate container
docker compose down -v && docker compose up -d --build   # full reset to fresh seeded data
```

## 6. What changes for a real exam (not the demo)

- `ENABLE_TEST_CONTROLS=false`; real payment gateway, SMS and WhatsApp credentials instead of simulators.
- Managed Postgres (with a read replica for results) and managed Redis with persistence; S3 instead of MinIO.
- Several replicas of results-api behind the load balancer for the result minute; workers scaled per queue depth.
- Staff sign-in through the board's identity provider with MFA; secrets in a secret manager.
