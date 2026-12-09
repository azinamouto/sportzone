# Sports Zone

<!-- Contributor smoke test: README comment update. -->

## Local dashboard
 test mode

developed by George
```sh
bun install
bun run dev
```

Open http://localhost:3000/ or http://localhost:3000/dashboard (`/admin` is an alias).
To start and open the app from VS Code, choose **Start Sports Zone + open dashboard**
in Run and Debug and press **F5**. This starts the server and opens the dashboard in
your default browser. If `npm run dev` is already running, use its localhost URL
instead of starting a second server.
Opening HTML with `file://` or a static Live Server cannot run the booking API.
The previous debugger path referenced another user's folder, causing the trusted-folder error.

If an existing preview still says **Forbidden. File does not reside within a trusted
folder**, close that preview and paste `http://localhost:3000/dashboard` into Chrome
or Edge's address bar. The address must start with `http://localhost`, not `file://`.
For VS Code's embedded browser, navigate to the same HTTP URL. Open the whole project
with **File > Open Folder > C:\\Users\\admin\\Documents\\sportzone** rather than opening
individual HTML files.

Without Supabase, local development uses `data/booking_requests.json` for guest
inquiries. Account sign-in, verification, password reset, and admin access require
Supabase Auth. Copy `.env.example` to `.env`, set the Supabase URL and anon key,
and set `APP_URL` to the local site origin. There are no default credentials.
Restart the server after changing `.env` and use the URL printed by that process.
`npm run preview` only previews
the static build; use `npm run dev` for the full app.

## Deploy on Vercel

1. Run `supabase-schema.sql` in your Supabase project's SQL editor. It can be rerun
   and preserves existing bookings. It also removes the old public access policies;
   database requests now go through the server API.
2. Import this repository into Vercel with the repository root as the Root Directory.
   `vercel.json` selects Vite, `npm run build`, and the `dist` output directory.
3. Add these environment variables for each Vercel environment you will deploy:
   - `SUPABASE_URL` and `VITE_SUPABASE_URL`: the project root URL, such as `https://your-project.supabase.co`. Do not append `/rest/v1`.
   - `SUPABASE_ANON_KEY` and `VITE_SUPABASE_ANON_KEY`: the project's anon or publishable key.
   - `SUPABASE_SERVICE_ROLE_KEY`: the server-only service role key. Never prefix it with `VITE_`.
   - `APP_URL`: the deployed site origin, such as `https://your-site.vercel.app`, with no path or trailing slash.
   - `ADMIN_EMAIL` or comma-separated `ADMIN_EMAILS`: the email addresses of verified Supabase Auth users allowed into the admin dashboard.
4. In Supabase Auth, create and confirm each admin account using the email and password they will enter on the site. Add the same email to `ADMIN_EMAIL` or `ADMIN_EMAILS`. Enable TOTP factors, then sign in at `/account` to enroll an authenticator. Local `ADMIN_PASSWORD` or `ADMIN_USERS` values do not create Supabase Auth accounts and are not used for production sign-in.
5. In Supabase Auth URL Configuration, allow `APP_URL/account` as a redirect and set the site URL to `APP_URL`.
6. Deploy, then test sign-up, verification, password reset, and two-account inquiry
   privacy. Existing JSON demo bookings are not automatically imported into Supabase.

The homepage and dashboard are built as static pages; `/api/*` runs through the
Express Vercel Function in `api/index.ts`. No Vite development server runs on Vercel.
Never add the service role key to browser code or a `VITE_` variable. Supabase is
required on Vercel: storage failures return errors instead of reporting success
after writing bookings to temporary files. Admin API requests require a verified
Supabase session with AAL2 (TOTP) and an allowlisted admin email.

Validation: `bun run build`, `bun run lint`, and `bun run test`.

## Customer inquiry receipts

Successful inquiries now show a minimal receipt with pending, confirmed, declined,
completed, or cancelled status. The receipt refreshes every 15 seconds while the page is visible
and checks again when the customer returns. Status changes are announced on the page;
the customer-facing receipt page itself does not send background notifications.
Customers can copy their private tracking link to reopen the receipt on another device.
The latest four receipts are retained in this browser. Treat tracking links as private.

For an existing Supabase deployment, rerun `supabase-schema.sql` before deploying
this change. It installs the atomic court booking function and overlap guard along
with any missing receipt fields, while preserving existing bookings. Scheduled court
requests are approved immediately; general inquiries remain pending. Availability
shows confirmed and completed reservations only. Existing inquiries remain accessible
to admins. The public receipt endpoint requires the private token and excludes contact
information, customer messages, and internal admin notes.

For an existing Supabase deployment, run `migrations/20261208_admin_booking_updates.sql`
after the checkout migration. It adds the customer-facing decline reason field,
allows the `cancelled` booking status, and keeps payment-protected bookings guarded.
Rerun `supabase-schema.sql` to refresh court schedule validation and opening-hour
constraints. Server writes require `SUPABASE_SERVICE_ROLE_KEY`; the browser never
uses a service-role key, and admin API routes require Supabase Auth with TOTP AAL2.

## Admin SMS and email receipts

The Court Assignment form saves the booking update first, then sends the exact
Message to Enquirer text with the updated status, booking reference, and assigned
court (when present) to the phone number and email stored on that inquiry. Internal
Admin Notes are never included. Delivery status is stored per channel, and failed
channels can be retried separately. An uncertain Twilio response is marked for
provider-log review and is not automatically retried, to avoid duplicate texts.

For existing Supabase projects, run `migrations/20261209_enquirer_receipts.sql`
after `supabase-schema.sql`. New projects get the table from `supabase-schema.sql`.
Set these server-only environment variables on Vercel:

- `RESEND_API_KEY` and `RECEIPT_EMAIL_FROM` (a sender verified by Resend).
- `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`.
- Either `TWILIO_MESSAGING_SERVICE_SID` or `TWILIO_FROM_NUMBER`.

Do not expose these through `VITE_` variables. Philippine mobile numbers stored in
the inquiry are sent in E.164 form. If a contact channel is missing, its status is
shown as not sent. Resend retries reuse a receipt-scoped idempotency key; the UI
allows them within 23 hours. Twilio network timeouts are shown as uncertain and
need a provider-log check before any manual resend.

## Customer accounts and privacy

`/account` supports Supabase Auth sign-up, email verification, sign-in, and password
reset. New and reset passwords require 12 characters, upper and lowercase letters,
a number, and a symbol; the API enforces the same rules. Login attempts are
throttled by account and IP. Password-manager paste is supported.

Run `migrations/20261210_customer_accounts_rls.sql` after the booking and receipt
migrations, or rerun `supabase-schema.sql` for a fresh setup. Existing inquiries
attach to an account only after Supabase verifies the matching email. New inquiries
submitted while signed in attach to that user. RLS allows a customer to read only
their inquiries and receipts; customer grants exclude internal notes, receipt-token
hashes, provider details, and contact details from notification rows. A signed-in
user cannot open another account's inquiry or receipt by guessing its direct ID.
Guest receipts continue to use their private tracking token.

Admin email addresses are allowlisted with `ADMIN_EMAIL` or `ADMIN_EMAILS`; passwords
are managed by Supabase Auth. Every admin API request checks the verified identity
and the session's AAL2 claim. An admin without TOTP verification is directed to
`/account` to enroll or verify an authenticator before the dashboard opens.

## Preferred payment method

After submitting an inquiry, clients can select Cash, Card, GCash, or Other in
their private receipt and save the choice. This records a preference only; it
does not charge the client or mark an inquiry as paid. Staff arrange payment.
The choice is shown in the admin table, mobile cards, and inquiry details, and
can be changed while the inquiry is pending or confirmed.

Before deploying to an existing Supabase project, run
`migrations/20261016_payment_method.sql` in its SQL Editor. New installations
can use the updated `supabase-schema.sql`. Existing inquiries start with no
payment choice. Local JSON storage supports the field without a migration.

## Payment checkout

See [PAYMENTS.md](./PAYMENTS.md) for PayMongo test-mode setup, the Supabase migration,
webhook configuration, booking pricing rules, recovery, and the sandbox acceptance checklist.
