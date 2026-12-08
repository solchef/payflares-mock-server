# Payflares Mock API

A stateful, local REST mock for the Payflares frontend while the production NestJS/PostgreSQL/Redis/Instapay backend is being built. It follows the supplied Part B API spec and uses integer minor units for money fields.

## Run

```bash
pnpm install
cp .env.example .env
pnpm dev
```

Server: `http://localhost:4010/v1`  
Health: `GET http://localhost:4010/health`

Set the Next.js environment variable:

```env
NEXT_PUBLIC_API_URL=http://localhost:4010/v1
```

## Demo account

- Email: `demo@payflares.co.ke`
- Password: `Password123!`
- PIN: `123456`
- OTP: `123456`

Login with `POST /v1/auth/login` and send the returned token as `Authorization: Bearer <access_token>`. Send `X-Device-Id: web-demo` on authenticated requests to mirror the planned production convention.

Admin token: `POST /v1/mock/admin-token` (development only).

## Implemented route groups

Auth, devices, wallet, deposit address, prices, activity, quotes, payment confirmation/history/retry, swaps, buy, internal/external send, services, saved paybills, receipt verification, KYC, profile, referrals, support, Instapay webhook/status, admin payment/KYC/config endpoints, and mock-only test controls.

## Payment test flow

1. `POST /auth/login`
2. `POST /quotes` with `{ "coin":"USDT", "payment_type":"paybill", "recipient":"444400", "account":"123456", "amount_kes_minor":250000 }`
3. `POST /payments/confirm` with header `Idempotency-Key: <unique-key>` and body `{ "quote_id":"<quote id>", "pin":"123456" }`
4. Payment initially returns `processing`.
5. `POST /mock/instapay/complete/<payment id>` with `{ "status":"success" }` or `{ "status":"failed" }`, or send a callback to `/webhooks/instapay`.
6. Read `GET /payments/<payment id>` or `GET /activity`.

The webhook mock deduplicates by webhook ID. Repeating the same idempotency key on payment confirmation returns the original payment and does not debit twice.

## Fee test cases from the supplied spec

Quote math is implemented in integer KES minor units and follows:

- spread = recipient KES × coin spread
- network/conversion = max(recipient KES × 0.5%, KES 5)
- excise = 15% × (spread + flat + network)
- total = recipient + spread + flat + network + excise
- coin amount = total / KES price

The supplied document's example quote uses KES 2,500, USDT, Paybill, rate 130.05. The mock computes the fee components from the listed rules. Verify expected rounding at the frontend/API boundary against the production backend before launch.

## Important limitations

- This is a development mock, not a financial ledger or production backend.
- Data is in memory and resets when the process restarts (or via `POST /v1/mock/reset`).
- JWTs, OTPs, PINs, Instapay outcomes and admin access are simulated. The mock webhook does not provide real cryptographic signature verification.
- File upload for KYC is represented as a simulated request; no documents are stored.
- The `/mock/*` routes must never be deployed publicly or enabled in production.
- This starter uses Express as a lightweight mock HTTP adapter. Keep the API contract stable when implementing the production NestJS controllers/services.
# payflares-mock-server
