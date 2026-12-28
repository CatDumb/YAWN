# Infrastructure

Infrastructure and deployment support for YAWN.

## Responsibilities

- Docker and Docker Compose configuration
- Local PostgreSQL service
- Deployment configuration for frontend and backend hosting
- Environment and operational configuration

Persistent production data will remain in managed PostgreSQL and a private Cloudflare R2 bucket, not container filesystems.

## Local Compose

Run from the repository root:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\start-app.ps1
```

The launcher manages only the current YAWN Compose project. Inspect and recover or remove any
legacy installation manually. Redis should be added only when an application client or worker
needs it.

## Deployment setup

Configure backend deployment secrets with Gmail SMTP values from YAWN's dedicated Gmail account:

- Enable Google 2-Step Verification and create an App Password. Never commit App Password.
- `DJANGO_EMAIL_BACKEND=django.core.mail.backends.smtp.EmailBackend`
- `DJANGO_EMAIL_HOST=smtp.gmail.com`, `DJANGO_EMAIL_PORT=587`, and `DJANGO_EMAIL_USE_TLS=true`
- `DJANGO_EMAIL_HOST_USER`, `DJANGO_EMAIL_HOST_PASSWORD`, and matching `DJANGO_DEFAULT_FROM_EMAIL`
- HTTPS frontend homepage `WIO_APP_URL`, for example `https://app.example.com`

- Cloudflare R2 bucket for evidence and floor plans; see [Cloudflare R2](#cloudflare-r2).

Production fails startup if any of the four R2 settings is absent. It also fails if SMTP host, port, credentials, TLS, sender, or `WIO_APP_URL` is absent
or invalid. Compose reads root ignored `.env`, using console mail unless its SMTP values replace the
defaults in `.env.example`; `backend/.env` affects only direct Django processes. Recreate `backend`
and `cleanup` after changing Compose mail values. Deploy the Compose stack with production settings
and host secrets. Its `cleanup` service waits for database/backend health, then runs
`purge_expired_otps --hours 24`, `clearsessions`, `purge_expired_evidence` and `run_fiscal_jobs`
every 24 hours. Each runs even if another fails. A host that does not use Compose must schedule the same four commands daily.

### Cloudflare R2

1. In the Cloudflare dashboard, open **R2 object storage** and activate it. Cloudflare may ask for a
   payment method even for free use.
2. Create a bucket, for example `yawn-private`, with the Standard storage class. Leave the `r2.dev` URL
   and custom domains off, so that the bucket stays private.
3. Under **Manage R2 API tokens**, create a token with **Object Read & Write**, limited to that bucket.
4. Set these on the backend and on the host that runs the daily jobs:
   - `WIO_R2_BUCKET`: the bucket name
   - `WIO_R2_ACCOUNT_ID`: the Cloudflare account ID
   - `WIO_R2_ACCESS_KEY_ID` and `WIO_R2_SECRET_ACCESS_KEY`: from the token
   - `WIO_R2_ENDPOINT_URL`: only for a bucket with a jurisdiction, such as
     `https://<account id>.eu.r2.cloudflarestorage.com`

Do not add bucket lock rules. They would stop YAWN from deleting photos at their retention deadline.

The free tier is 10 GB of storage, 1 million writes and lists, and 10 million reads a month, with free
downloads. Use above that is billed. Check the current limits at
<https://developers.cloudflare.com/r2/pricing/>.

YAWN reaches R2 through its S3-compatible API with `django-storages` and `boto3`. No Amazon account is
involved.

`run_fiscal_jobs` moves fiscal periods to the state their dates require, mails the Planner purge notice
from 14 days before the cutoff, and finalizes periods past their cutoff: it expires open claims,
freezes the ledgers and purges Planner data. Repeating it is safe, and each person gets the notice once.

Two kinds of period are never finalized automatically: those HR/admin reopened, and those the job did not
see during the 14 days before their cutoff, such as old periods on the first run. Nobody was warned
about the second kind, and expiry and purging cannot be undone. The job log names each one daily.
Review it, then use the Django Admin action **Finalize selected period after its cutoff**, or run
`python manage.py finalize_fiscal_period <id>`.

Release test: submit public request, approve in Admin, receive approval email, open homepage,
request Gmail OTP, verify frontend session, wait 60 seconds, resend, then confirm logout and login
behavior.

GitHub variable `DEPLOYMENTS_ENABLED=true` enables deploy jobs. Configure staging and production GitHub Environments with:

- Secrets: `RENDER_DEPLOY_HOOK_URL`, `VERCEL_DEPLOY_HOOK_URL`
- Staging variables: `STAGING_API_URL`, `STAGING_FRONTEND_URL`
- Production variables: `PRODUCTION_API_URL`, `PRODUCTION_FRONTEND_URL`
- Monitoring variables: `STAGING_SENTRY_DSN`, `PRODUCTION_SENTRY_DSN`, `SENTRY_TRACES_SAMPLE_RATE`

Production Environment must require reviewer approval. Render service must run `python manage.py migrate --noinput` as pre-deploy command before new image starts.

Set `WIO_TRUST_PROXY_HEADERS=true` only when hosting proxy strips client-supplied forwarding headers and supplies its own trusted `X-Forwarded-For` value.

Use same-site custom domains, such as `app.example.com` and `api.example.com`, for session cookies. If provider domains remain cross-site, set cookie SameSite to `None`, keep secure cookies enabled, and test CSRF/CORS explicitly.
