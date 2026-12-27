# PostaPaint

Send e-cards of public-domain artworks from The Metropolitan Museum of Art, the Art Institute of Chicago, SMK Copenhagen, and the V&A London. One Cloudflare Worker (static assets + API), D1 for storage, Resend for email, Turnstile against bots. Zero runtime dependencies.

## How it works

- Browse and search happen in the browser, straight against the museum APIs (both are CORS-open and keyless).
- Sending requires signing in with an email magic link, no passwords.
- A card can go to several people at once: pick previous recipients (one or many), type new ones, or choose a saved set ("Family", "Book club"). Each person gets their own card and link, and `{name}` in the message becomes their name.
- Or skip the email: "Give me a link to share" makes one card and hands the sender its link, to pass on by message, chat or anything else. No recipient address is asked for, it counts towards the sender's daily cards but not the email cap, and it cannot be scheduled.
- Senders preview the exact card before it goes, and can schedule delivery up to a year ahead ("Send later"); a 15-minute cron dispatches due cards.
- The recipient gets a short email with a link to a hosted card page; the message never goes in the email body.
- "Viewed" is tracked by the first human view of the card page, not counting the sender's own (no tracking pixel); delivery status arrives via Resend webhooks. Failed or bounced cards can be resent from Your cards; scheduled ones can be cancelled.
- "Send to others" on Your cards reopens any card in compose, picture, note and style in place, ready for new recipients. The new cards are ordinary sends with their own links and count towards the limits.
- Abuse limits: 3 sign-in emails per address per hour, 10 cards per user per day, 3 cards per recipient per day, and a global cap of 90 emails per day (the Resend free tier allows 100; scheduled cards count on their delivery day).

## Local development

```sh
npm install --ignore-scripts
cp .dev.vars.example .dev.vars
npx wrangler d1 execute postapaint --local --file schema.sql
npm run dev
npm test         # session cookie, webhook signature, escaping and recipient-list tests
```

Secrets live in `.dev.vars` (gitignored). The Turnstile test keypair always passes locally.

To test the scheduled-card dispatcher locally (`npm run dev` enables it):

```sh
curl "http://localhost:8787/__scheduled?cron=*/15+*+*+*+*"
```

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

## Migrations

`schema.sql` is the complete schema for fresh databases. Existing databases apply the numbered files in `migrations/` once each, oldest first (locally via `npx wrangler d1 execute postapaint --local --file migrations/....sql`, in production via the D1 console or `--remote`).

## Notes

- Everything museum-specific (search, verification, URLs, image sizes) lives in `public/museums.js`, one adapter per museum, shared by the browser and the Worker. Adding a museum means adding one adapter there.
- Artwork metadata is snapshotted into D1 at send time; images stay hotlinked from the museums (CC0, museum-sanctioned sizes).
- The client only ever submits `{source, artworkId}`; the Worker re-fetches the artwork and enforces the public-domain flag server-side.
- Sessions are stateless HMAC-signed cookies; rotating `SESSION_SECRET` signs everyone out.
