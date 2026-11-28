# discord-grafana-webhook

Grafana v7.1.0's Discord support isn't working for me. If you can't upgrade, use this Cloudflare Worker as a translator: point a Grafana *webhook* notification channel at it (with the username and password below) and it posts the alert to a Discord webhook as an embed.

- Auth: HTTP Basic. `USERNAME` goes to `WEBHOOK_URL`, `USERNAME_DEV` goes to `WEBHOOK_URL_DEV`; both use `PASSWORD`.
- Secrets (set once with `npx wrangler secret put <NAME>`): `USERNAME`, `USERNAME_DEV`, `PASSWORD`, `WEBHOOK_URL`, `WEBHOOK_URL_DEV`.
- Alert contents are deliberately not logged, only Discord's failure status.

```bash
npm install
npm test     # node:test via tsx, fetch stubbed; payloads follow Grafana v7.1.0's webhook notifier source
npm run dev  # wrangler dev; put test secrets in .dev.vars (gitignored)
npm run deploy
```

The Worker's address is its `workers.dev` URL, which is what the Grafana channel is configured with.

## Deploys

Pushes to `main` deploy automatically (Cloudflare Workers Builds). `npm test` runs in GitHub Actions on every push.
