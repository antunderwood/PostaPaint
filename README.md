# Postapaint

Send e-cards of public-domain artworks from The Metropolitan Museum of Art and the Art Institute of Chicago. One Cloudflare Worker (static assets + API), D1 for storage, Resend for email, Turnstile against bots. Zero runtime dependencies.

## How it works

- Browse and search happen in the browser, straight against the museum APIs (both are CORS-open and keyless).
- Sending requires signing in with an email magic link, no passwords.
- The recipient gets a short email with a link to a hosted card page; the message never goes in the email body.
- "Opened" is tracked by the first human view of the card page (no tracking pixel); delivery status arrives via Resend webhooks.
- Abuse limits: 3 sign-in emails per address per hour, 10 cards per user per day, 3 cards per recipient per day, and a global cap of 90 emails per day (the Resend free tier allows 100).

## Local development

```sh
npm install --ignore-scripts
npx wrangler d1 execute postapaint --local --file schema.sql
npm run dev
```

Secrets live in `.dev.vars` (gitignored). The Turnstile test keypair always passes locally.

On localhost no email is sent at all: after "Email me a link", the sign-in link appears directly in the dialog (and in the wrangler console). Card emails still require a real `RESEND_API_KEY` in `.dev.vars` (the `onboarding@resend.dev` sender can only email your own Resend account address); without one, the card is still created and the confirmation shows the shareable link.

## First deploy

1. `npx wrangler d1 create postapaint` and paste the returned id into `wrangler.jsonc`.
2. `npx wrangler d1 execute postapaint --remote --file schema.sql`
3. Set production secrets:
   ```sh
   npx wrangler secret put RESEND_API_KEY
   npx wrangler secret put TURNSTILE_SECRET_KEY
   npx wrangler secret put SESSION_SECRET        # e.g. openssl rand -hex 32
   npx wrangler secret put RESEND_WEBHOOK_SECRET
   ```
4. `npm run deploy`
5. One-time dashboard setup:
   - **Resend**: verify your domain (SPF + DKIM DNS records), update `EMAIL_FROM` in `wrangler.jsonc`, and add a webhook pointing at `https://<your-host>/api/webhooks/resend` for the delivered/bounced/complained events. Add a DMARC TXT record on the domain.
   - **Turnstile**: create a widget for your production hostname and put the sitekey in `wrangler.jsonc` (`TURNSTILE_SITE_KEY`); the secret goes in via `wrangler secret put`.
   - **CI/CD**: push the repo to GitHub, then connect it to the Worker in the Cloudflare dashboard (Workers Builds). Every push to `main` deploys.

## Notes

- Artwork metadata is snapshotted into D1 at send time; images stay hotlinked from the museums (CC0, museum-sanctioned sizes).
- The client only ever submits `{source, artworkId}`; the Worker re-fetches the artwork and enforces the public-domain flag server-side.
- Sessions are stateless HMAC-signed cookies; rotating `SESSION_SECRET` signs everyone out.
