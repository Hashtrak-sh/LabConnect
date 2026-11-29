# UAT on one EC2 instance (prototype, ADR-022)

Everything runs with Docker Compose on a single EC2 instance, the way it runs on a developer
machine, with the API and the web app in containers too. It is the quick way to a shared UAT for
the v0.1 prototype. The AWS CDK stacks in `infrastructure/` (ECS, RDS, SES, ADR-015) stay the
target for the real UAT and production; nothing here changes them.

```
Internet ──► Caddy :80/:443 ──► web (Next.js) ──► api (NestJS) ──► postgres (PostGIS)
                  │                                    ├──► redis          ▲
                  │                                    │                   │
                  │                        worker (timers, payment events, outbox relay,
                  │                        notifications, email, audit seal) ──► elasticmq (SQS API)
                  │                        file scans (fake scanner) ──┐
                  ├─ /labconnect-files/* (signed URLs) ──► storage (Garage, S3 API) ◄── api
                  └─ /mailpit (password) ──► mailpit ◄─┘◄── api and worker (every email)
```

Only Caddy is published. The API, the database and the rest are reachable only inside Docker.

## What you need

| Item | Suggestion |
|---|---|
| EC2 instance | **t3.large** (2 vCPU, 8 GB) or bigger, **Ubuntu 24.04**, 50 GB gp3 disk (30 GB filled up after a few updates), region ap-south-1 |
| Elastic IP | Attach one, so the address survives a stop and start |
| Security group | 22 from the developers' addresses only; **443 from the listed addresses only; 80 from everyone** (certificate challenge and redirect only, and renewal needs it): the table is in `DEMO.md` |
| Domain (required) | An A record, e.g. `uat.labconnect.<yours>` → the Elastic IP. The server runs HTTPS only; there is no plain-HTTP mode |
| Key pair | For SSH |

## First setup

1. Launch the instance as above and SSH in: `ssh -i <key>.pem ubuntu@<elastic-ip>`.
2. Get the code (a deploy key or a fine-grained read-only token for the private repository):
   ```bash
   git clone https://github.com/Hashtrak-sh/LabConnect.git && cd LabConnect
   git checkout <branch to test>
   ```
3. Install Docker and swap, then log out and in again:
   ```bash
   bash deploy/ec2/setup-ec2.sh && exit
   ```
4. Make the configuration (every password and key is random and new). It also asks for the access-gate
   password and the demo sign-in code (`DEMO.md`):
   ```bash
   cd LabConnect/deploy/ec2
   ./preflight.sh                           # Docker, memory, disk, ports
   ./make-env.sh uat.labconnect.example     # a domain whose A record points here
   ```
5. Build and start (the first build takes 10 to 20 minutes):
   ```bash
   ./up.sh                    # = docker compose up -d --build, with checks and a wait for health
   docker compose ps          # all healthy; migrate "exited (0)"
   ```
6. Optional, demo data (labs, scope, prices and demo users `…@demo.labconnect.test`):
   ```bash
   ./seed-demo.sh             # safe to run twice
   ```
7. Optional, the first platform administrator: set `PLATFORM_ADMIN_EMAIL` and `PLATFORM_ADMIN_NAME`
   in `.env`, then `docker compose run --rm migrate node dist/seed/cli.js platform-admin`.

Open `https://<domain>` (the browser asks for the gate's user name and password). Without a demo code,
sign-in codes arrive in Mailpit at `/mailpit/` (behind the same login): no email leaves the server.
For the demonstration (gate, firewall, demo code, checks, resets, limits): `DEMO.md`.

## Updating to newer code

```bash
cd ~/LabConnect && git pull
cd deploy/ec2 && ./update.sh     # builds first, then migrates and replaces; see DEMO.md
```

Before building it checks the free disk space (10 GB, `MIN_BUILD_GB`). `./update.sh --fresh` deletes the
build cache and unused images first and builds from scratch: slower, but it frees the most space.

## Day to day

| Task | Command (in `deploy/ec2`) |
|---|---|
| Status | `docker compose ps` |
| Logs | `docker compose logs -f api web worker` |
| Restart one service | `docker compose restart api` |
| Stop everything | `docker compose down` (data stays in the volumes) |
| Database backup | `docker compose exec postgres pg_dump -U labconnect labconnect \| gzip > backup-$(date +%F).sql.gz` |
| Free disk space | `docker image prune -f` |

`docker compose down -v` **deletes the database**. Do not run it on a UAT people use.

## The worker (I4-SHR-01)

The `worker` container runs the background jobs: booking timers (a request the lab did not
answer expires, an unpaid booking becomes "payment time ended", a sample not dropped becomes
"no-show"), stored payment notifications, the outbox relay, notifications and their email (to
Mailpit here), and the audit seal. Its queues are on `elasticmq`, an SQS-compatible server in a
container, with the five queues of the CDK messaging stack (`elasticmq/elasticmq.conf`). Queued
messages survive a restart (volume `elasticmq-data`); `reset-demo.sh` empties them with the
database. `docker compose logs -f worker` shows what it does.

## File uploads and scans (I5-SHR-01)

Uploaded files (the lab claim letterhead now; receipt photos, reports and KYC documents later)
go to `storage`, a [Garage](https://garagehq.deuxfleurs.fr/) node with the S3 API, in place of S3.
MinIO was the first choice, but its public images are no longer published. The one-off
`storage-init` (`garage/init.sh`, on every `up`, safe to repeat) creates the bucket
`labconnect-files` and the application's key, which may read and write that bucket only.
Objects survive a restart (volume `storage-data`); `reset-demo.sh` removes them with the database.

- The browser sends and fetches files with signed URLs on the public site: Caddy passes
  `/labconnect-files/*` to Garage (`FILES_S3_PUBLIC_ENDPOINT` is `WEB_ORIGIN`). Nothing else of
  Garage is reachable from outside; its admin API is used by `storage-init` only.
- The worker scans every new upload with the **fake scanner** (`FILES_SCANNER=fake`): a file is
  "infected" only when it contains the text `LABCONNECT-FAKE-MALWARE-TEST-STRING`, so testers can
  try the rejected path. **It is not a malware check.** The worker allows it only with
  `APP_ENV=uat` (or in development) and refuses it with `APP_ENV=production`.
- No server-side encryption with KMS (`FILES_S3_SSE_KMS=false`): Garage has no KMS.
- `backup.sh` dumps the database only; the files are not in the dump. An EBS snapshot holds both.
- A `.env` made before this change has no Garage secrets: the scripts (`update.sh`, `up.sh`, any
  that check `.env`) add fresh ones once, and say so.

## Moving a stand-in to its AWS service

Every stand-in speaks the AWS protocol, and the variables are the ones the CDK task definitions
set (`infrastructure/lib/stacks/compute-stack.ts`), so a move changes settings and data, not
code. Most moves need an IAM role on the instance (OQ-269).

| Here | AWS (ADR-015) | What changes |
|---|---|---|
| `elasticmq` | SQS (`Messaging` stack) | The worker's `QUEUE_URL_*` become the SQS URLs; drop `AWS_ENDPOINT_URL` and the placeholder access key (the instance role gives credentials) |
| `storage` (Garage) and the fake scanner | S3 and GuardDuty Malware Protection for S3 | `FILES_BUCKET` the real bucket; drop `FILES_S3_ENDPOINT`, `FILES_S3_PUBLIC_ENDPOINT`, `FILES_S3_FORCE_PATH_STYLE`, `FILES_S3_SSE_KMS` and the access key; `FILES_SCANNER=guardduty`, drop `FILES_DEV_AUTO_SCAN`; remove the Caddy route. Files are copied or re-uploaded |
| Mailpit (SMTP) | SES | `EMAIL_TRANSPORT=ses`, `SES_FROM_ADDRESS`, `SES_CONFIGURATION_SET`; SES out of the sandbox |
| `QR_SIGNING_LOCAL_KEY` | KMS `GenerateMac` | A KMS signer behind `QrMacSigner` (to be built, OQ-274); old QR codes verify only while the local key is kept |
| `postgres` container | RDS | Connection strings; the data is reseeded or copied |
| `.env` | Secrets Manager | The same names, injected by ECS |
| Caddy and the Elastic IP | Load balancer, ACM, WAF | DNS moves to the load balancer |

## Not on this server yet

- **Real email.** Every email is caught by Mailpit; testers read their sign-in code there. Real
  delivery needs SES (verified sender, out of the sandbox, OQ-172, OQ-175).
- **A real malware scanner.** Uploads work, but the scanner is the fake one (above).
- **Search sync**: the worker's search jobs stay off (no OpenSearch).
- **OpenSearch.** Search runs on PostgreSQL (as UAT on ECS would, OQ-176).
- **Backups and monitoring** are by hand (the table above). Take a snapshot of the EBS volume
  before risky changes.
- **Payments** use the fake gateway only (`APP_ENV=uat` allows it; OQ-133).
