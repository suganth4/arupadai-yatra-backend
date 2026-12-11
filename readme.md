# Arupadai Yatra backend

Express 5 and Prisma 7 API for Tamil pilgrimages, with Indian mobile OTP, trip invitations, family rosters, collections, expenses, temple visits, receipts, and settlement records. The [OpenAPI contract](docs/openapi.yaml) describes all 51 operations.

## Local setup

Use Node 24 LTS and a PostgreSQL database dedicated to development. Keep your existing database credentials in `.env`. Use [`.env.example`](.env.example) to fill in the additional settings.

1. Set `DATABASE_URL` to the runtime connection and `DIRECT_URL` to the direct connection for migrations. For local PostgreSQL they can be the same.
2. Set `JWT_SECRET`, `OTP_HMAC_SECRET` and `TOKEN_HMAC_SECRET` to three independent values generated with `openssl rand -hex 32`.
3. Set the browser and invite origins, port, and host. Set `TRUST_PROXY` only when running behind a proxy, using the trusted proxy addresses or CIDRs.

```sh
npm ci
npm run db:deploy
npm run db:seed
npm run dev
```

Open `http://localhost:4000/api-docs/` for Swagger UI and `http://localhost:4000/openapi.json` for the machine-readable contract. `GET /health` reports liveness and `GET /ready` checks PostgreSQL. Other API operations are under `/api/v1`. Build the server with `npm run build` and launch it from the repository root with `npm start`.

## Provider configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL`, `DIRECT_URL` | Runtime and migration connections |
| `DATABASE_MAX_CONNECTIONS` | Database connections per API instance, default 5 |
| `NODE_ENV`, `HOST`, `PORT`, `APP_NAME`, `APP_VERSION`, `LOG_LEVEL` | Process settings |
| `WEB_ORIGIN`, `INVITE_WEB_ORIGIN`, `TRUST_PROXY` | CORS, invitation links, and trusted proxies |
| `JWT_SECRET`, `JWT_ISSUER`, `JWT_AUDIENCE`, `OTP_HMAC_SECRET`, `TOKEN_HMAC_SECRET` | Credential signing and digest settings |
| `SMS_PROVIDER`, `ALLOW_MOCK_SMS`, `SMS_GLOBAL_HOURLY_LIMIT` | SMS adapter selection, explicit mock enablement, and hourly send quota |
| `RECEIPT_STORAGE`, `RECEIPT_LOCAL_DIR`, `RECEIPT_DOWNLOAD_ORIGIN` | Private receipt storage and local signed download origin |
| `SWAGGER_ENABLED` | Documentation exposure outside production |
| `TEST_DATABASE_URL` | Isolated integration database, set separately from application credentials |

Local receipt storage supports development and tests. Set the local download origin to the URL clients use to reach the backend. Run `npm run receipts:cleanup` to remove files whose metadata was marked removed. Production startup requires external implementations of `SmsProvider` and `PrivateStorage` wired into `createApp` and an HTTPS invitation origin. The handoff leaves both vendors open.

## Manual app testing

Set `DATABASE_URL` and `DIRECT_URL` in the ignored `.env.mobile.local` file to the same dedicated local PostgreSQL database. Set `NODE_ENV=development`, `SMS_PROVIDER=mock`, `ALLOW_MOCK_SMS=true`, and `DEV_LOGIN_OTP=123456`. Use the settings in `.env.example` for the remaining values, and match `WEB_ORIGIN` to the Expo web origin if testing in a browser.

For repeat testing on this computer, run `npm run dev:mobile:local` from the backend directory. It starts the existing local database on 127.0.0.1:55432 and the API using .env.mobile.local. Use API port 4001, set the Expo API URL to http://127.0.0.1:4001/api/v1, and open Expo web at http://localhost:8081 with WEB_ORIGIN set to that address. Use this command after stopping any previous local test servers.

For local development with PGlite Socket, set `DATABASE_MAX_CONNECTIONS=1` so parallel requests share one database connection.

```sh
node --env-file=.env.mobile.local --run db:deploy
node --env-file=.env.mobile.local --run db:seed
npm run dev:mobile
```

Point the app’s `EXPO_PUBLIC_API_URL` at this API. Enter a mobile number and `123456`, then save the first-time profile to create the user and session. A returning user signs in to the existing account. The challenge follows the usual expiry and attempt limits. Automated tests capture generated codes through `MockSmsProvider`.

## API flow

1. Request and verify a mobile OTP. Use the resulting registration token to complete a first-time profile, or use the session returned for an existing user. Send the access token as `Authorization: Bearer <token>` and replace the refresh token after each rotation.
2. Create a trip and share its invitation. Devotees join with their own verified accounts. The organizer can add manual adults and children or issue a private code to link an adult already on the roster.
3. Add collections and shared expenses. Send a fresh UUID in `Idempotency-Key` where the contract requires it. Reuse the same key and request for retries within 30 days. Use decimal strings for paise and the current version for edits.
4. Copy the finance revision from the settlement preview into the finalize request. Record refund or due movements after payments take place outside the app. Close the trip after every balance and the group cash reach zero.

## Migration and verification

The original Temple migration is preserved. The family migration adds the 19 other tables, foreign keys, and business constraints to databases with the Temple baseline. The seed preserves existing temple IDs and rows. Compare environments against migration history before deployment, including any tables created manually. Use the [family migration guidance](docs/FAMILY_DATABASE_NOTES.md) if a target database already contains V5 trip data.

```sh
npx prisma validate
npm run db:generate
npm run lint
npm run typecheck
npm run docs:lint
npm run build

# Apply migrations to a disposable database and run the full HTTP suite.
DIRECT_URL="$TEST_DATABASE_URL" npm run db:deploy
TEST_DATABASE_URL="$TEST_DATABASE_URL" npm test
```

With `TEST_DATABASE_URL` set, the suite adds fictional trip and account fixtures to that database and verifies responses against the OpenAPI schemas. Use a fresh test database for the acceptance run. Without it, `npm test` runs the allocation and configuration tests. GitHub Actions runs the complete suite with a temporary PostgreSQL service.
