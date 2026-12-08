# Sports Zone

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

Without Supabase, local development uses `data/booking_requests.json` and in-memory
sessions. Copy `.env.example` to `.env` and configure `ADMIN_EMAIL` together with
`ADMIN_PASSWORD`, or configure `ADMIN_USERS`. There are no default credentials.
Restart the server after changing `.env` and use the URL printed by that process;
an older process on another port retains its previous credentials.
`npm run preview` only previews
the static build; use `npm run dev` for the full app.

## Deploy on Vercel

1. Run `supabase-schema.sql` in your Supabase project's SQL editor. It can be rerun
   and preserves existing bookings. It also removes the old public access policies;
   database requests now go through the server API.
2. Import this repository into Vercel with the repository root as the Root Directory.
   `vercel.json` selects Vite, `npm run build`, and the `dist` output directory.
3. Add these environment variables for each Vercel environment you will deploy:
   - `SUPABASE_URL`: your Supabase project URL.
   - `SUPABASE_SERVICE_ROLE_KEY`: the server-only Supabase service role key.
   - `ADMIN_EMAIL`: the admin login email.
   - `ADMIN_PASSWORD`: a strong admin password.
4. Deploy, then visit `/dashboard`. Verify login, submit a court request from the
   homepage, and confirm it appears in the dashboard. Existing JSON demo bookings
   are not automatically imported into Supabase.

The homepage and dashboard are built as static pages; `/api/*` runs through the
Express Vercel Function in `api/index.ts`. No Vite development server runs on Vercel.
Never add the service role key to browser code or a `VITE_` variable. Supabase is
required on Vercel: storage failures return errors instead of reporting success
after writing bookings to temporary files. Admin sessions expire after eight hours;
logout revokes them across instances. Expired session rows can be removed periodically
with `delete from public.admin_sessions where expires_at < now();`.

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
uses a Supabase key, and admin API routes still require a valid Sports Zone session.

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

## Additional dashboard accounts

Keep `ADMIN_EMAIL` and `ADMIN_PASSWORD` for the existing owner login. Add other
accounts using the server-only `ADMIN_USERS` environment variable, a JSON array
of objects with `email`, `password`, and an optional `name`. Every listed account
has full administrator access. See `.env.example` for the format.

For local use, set `ADMIN_USERS` in `.env` and restart the server. For Vercel,
set the same variable in the deployment environment and redeploy. Never prefix
it with `VITE_` or commit passwords. No database migration is needed. These are
application logins, separate from Supabase Authentication users.

## Payment checkout

See [PAYMENTS.md](./PAYMENTS.md) for PayMongo test-mode setup, the Supabase migration,
webhook configuration, booking pricing rules, recovery, and the sandbox acceptance checklist.
