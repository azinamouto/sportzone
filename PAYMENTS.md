# Sports Zone payments

Checkout uses the existing Express API, Supabase database, private inquiry tokens,
and admin sessions. Online payments use real PayMongo Hosted Checkout. There are
no card fields in Sports Zone and no simulated payment route in the application.

test mode
test 

## Configure test mode

1. Use a **test Supabase project** and a PayMongo test account. Run
   `supabase-schema.sql`, then `migrations/20261018_checkout.sql` in the Supabase
   SQL editor. The migration is repeatable and preserves existing bookings.
2. Copy `.env.example` to `.env` locally. On Vercel, set the same server environment
   variables and redeploy. Never commit `.env` or prefix secrets with `VITE_`.
3. Configure `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_EMAIL`, and
   `ADMIN_PASSWORD`. Payment storage requires the service-role key; it never uses
   an anonymous key or falls back to JSON files. Enabling payments also disables
   local booking fallback to keep bookings and their financial records together.
4. Set:

   ```dotenv
   PAYMENTS_ENABLED=true
   PAYMONGO_MODE=test
   PAYMONGO_SECRET_KEY=sk_test_your_key
   PAYMONGO_WEBHOOK_SECRET=your_endpoint_signing_secret
   PAYMENT_APP_URL=https://your-test-site.example
   PAYMONGO_METHODS=gcash,maya,card
   PAYMENTS_ALLOW_LIVE=false
   ```

   `PAYMENT_APP_URL` must be the exact site origin, without a trailing slash. For
   local testing use a public HTTPS tunnel to port 3006 and use that tunnel origin
   for both the website and return URLs. Do not switch origins midway through
   checkout: private receipt credentials are stored in that browser's storage.
   `http://localhost:3006` works for local UI testing but is not a public webhook URL.
5. Create a **test-mode** webhook in PayMongo pointing to:

   ```text
   https://your-test-site.example/api/payments/webhook
   ```

   Subscribe to `checkout_session.payment.paid`, `payment.paid`, `payment.failed`,
   `payment.refunded`, and `payment.refund.updated`. Put that endpoint's signing
   secret in `PAYMONGO_WEBHOOK_SECRET`. The API uses the `te` signature in test mode
   and `li` in live mode, and checks the signed timestamp within five minutes.
   Keep the server clock synchronized. Monitor webhook delivery failures.
6. Only enable methods activated in your merchant account. `maya` maps to PayMongo's
   `paymaya`. Missing gateway configuration hides online methods; cash can still
   be recorded when payment storage is configured.
7. Run `npm install`, `npm run dev`, then open the site through the configured origin.
   Production: `npm run build` followed by `npm start`, or deploy using the existing
   Vercel configuration. `npm run preview` serves static files and is **not** the API.

## Booking and pricing rules

- Submit the existing inquiry form, save its private tracking link, and choose
  **Review & pay**. The original payment-preference controls remain available;
  saving a preference is not a payment.
- An administrator must confirm the booking before checkout can start. Checkout
  and payment never automatically approve or complete a booking.
- The server calculates totals from `booking_rates` and the saved duration.
  Initial hourly rates match the existing backend: Basketball ₱350, Badminton
  ₱240, Volleyball ₱300, Pickleball ₱200. Supported durations are 1, 1.5, 2, or 3
  hours. General inquiries require a quote and cannot be charged here.
- Change rates in the `booking_rates` table through trusted administration. The
  first checkout snapshots the amount; subsequent changes do not alter that
  transaction. There is one line item per booking, quantity 1. Provider fees are
  absorbed by the merchant; no checkout fee is added to the customer's total.
- This repository has no product catalog, inventory, delivery address, or shipping
  workflow. This integration covers bookings and **Pay at venue**, not a fictional
  product store or cash-on-delivery service. Product purchases need a server-owned
  catalog and order model before connecting them to this payment boundary.

## Verification and recovery

- Returning from PayMongo only triggers a backend status check. A success URL or
  query string never marks a payment paid. The server retrieves the session and
  payment with its secret key and verifies reference, amount, currency, method,
  booking, and test/live mode before persisting a result.
- A paid transaction stays paid when older failed events arrive. Refund totals
  only increase. A full successful refund marks it Refunded; a partial refund
  retains Paid and shows the refunded amount. Initiate refunds in PayMongo, then
  let the webhook or **Check provider** reconcile them. This app does not initiate
  refunds or manually mark online payments paid.
- Database row locks and a unique active-payment index prevent concurrent checkout
  reservations. Only the winning reservation creates a provider session, with a
  stable idempotency key. Retrying a declined payment reuses the same active
  session. Cash confirmation and webhook event recording are transactional.
- Back navigation does not cancel a checkout. **Cancel payment** expires the
  session through PayMongo and verifies expiry. PayMongo refuses expiry for an
  ongoing or successful payment. Only verified cancellation permits a replacement
  checkout or a switch to cash.
- If the server loses the create response, the payment stays Pending without a
  checkout link. **Do not delete the row, create another session, or mark it paid.**
  Find its payment UUID (the merchant reference) in PayMongo. In the admin payment
  section use **Recover checkout** and enter the original `cs_...` session ID.
  The backend fetches and validates it before attaching it. A signed paid webhook
  can also recover it automatically, even if it arrived before the create response.
- If the provider conclusively rejected creation and no session exists, investigate
  the account/method configuration. Keep the reservation held until an operator
  confirms with PayMongo that no payable session exists. Recovery is intentionally
  conservative; there is no unsafe "reset uncertain payment" button.
- Use **Check provider** after missed webhooks or an outage. It also refreshes
  refunds. The dashboard list displays saved states, not a promise that a provider
  poll just completed. Refund events arriving before their payment mapping receive
  503 so PayMongo retries. Events for unrelated checkouts are ignored.
- Bookings with payment history cannot be deleted. Resolve active checkout before
  changing billable details; cancel unpaid payments or refund paid payments before
  declining a booking. Financial history remains auditable.
- In the dashboard, **Confirm cash received** is restricted to pending cash payments
  for confirmed/completed bookings. It records the authenticated administrator and
  timestamp. Selecting cash alone never means Paid.
- Test and live transactions are not interchangeable. Use separate databases and
  deployments. Never switch keys or mode on a database containing open transactions.

## Testing before launch

Run `npm run lint`, `npm test`, and `npm run build` (or `bun run lint`, `bun test tests`,
and `bun run build`). Automated tests use isolated PostgreSQL through PGlite and a
test-only provider fixture; they do not call PayMongo or touch customer bookings.
PGlite has one connection, so a real multi-connection Supabase concurrency check is
still part of acceptance testing.

Complete these tests using your actual configured sandbox:

1. Submit an inquiry. Check that it remains Pending and cannot start payment.
   Confirm it in the dashboard, reopen the private receipt, and check the total.
2. Complete a GCash, Maya, and card payment using PayMongo's documented test flow.
   Confirm a real `cs_...`/`pay_...` reference, Paid in the dashboard, and a signed
   webhook delivery with HTTP 200. The booking must remain Confirmed.
3. Try a declined card / failed wallet flow. Check Failed or Pending according to
   provider state, retry the **same** checkout, then verify the successful result.
4. Close the provider page without paying. Check Pending. Visit a fabricated return
   URL: it must not mark Paid. Explicitly cancel and verify Cancelled before choosing
   another method. Test cancellation while payment is processing.
5. Submit checkout from two tabs simultaneously. Verify one active database payment
   and one provider session. Resend the same webhook: one event ledger entry and
   unchanged financial totals. Send a forged signature: HTTP 401.
6. Choose cash. Confirm it remains Pending until an administrator confirms receipt.
   Repeat cash confirmation: no second receipt. Attempt the same endpoint without
   admin authentication and against an online payment: both must fail.
7. Refund a paid test payment in PayMongo. Verify partial and full refunds, event
   replay, and **Check provider** after temporarily disabling the webhook.
8. Try another receipt's token and altered amount/status fields. Access must fail
   or the untrusted price/status must be ignored. Verify the responsive checkout
   on mobile and desktop and the admin status filter and unpaid-booking list.

Use the provider's current [testing documentation](https://docs.paymongo.com/docs)
for test payment credentials. Never enter real card details in test mode. Dashboard
synthetic test events can test signature delivery, but cannot mark an unrelated
booking paid because this app also retrieves the real provider resource.

Only after sandbox acceptance, configure the live account, live webhook secret,
`PAYMONGO_MODE=live`, and `PAYMENTS_ALLOW_LIVE=true` on a separate live deployment.
Keep `PAYMENTS_ENABLED=false` until its migration and credentials are ready.

Provider references: [Hosted Checkout](https://docs.paymongo.com/docs/payment-channels-hosted-checkout),
[webhook signatures](https://docs.paymongo.com/docs/developer-tools-webhook-setup-management),
[webhook events](https://docs.paymongo.com/reference/webhook-resource), and
[idempotency](https://docs.paymongo.com/docs/developer-tools-best-practices-1).
