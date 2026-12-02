# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

This is the backend for **Biblioteka Zosi** / "MamaLibrary" — a library/book-lending management app (books, categories, places/shelves, readers, borrowings, admin login). It's a Firebase Cloud Functions app (Node/Express) and is normally checked out as a sibling of its frontend counterpart, `MamaWebsiteFront` (`koalabzium/MamaWebsiteFront`, a separate git repo/remote) — the two are developed together but versioned independently.

## Development workflow

Keep it simple and use as few branches as possible:
- **One branch per working session** (per repo), even when the session covers several unrelated changes. Don't create a separate branch per feature or fix; keep adding commits to the session's branch.
- Branch from an up-to-date `master`. If the session already has a branch in that repo, use it rather than starting another.
- One PR per session branch into `master`. Merging to `master` auto-deploys to staging; production is a separate `master` → `production` PR.
- Delete the branch once it's merged.

## Commands

Run from `functions/`:
- `npm run serve` — run functions locally via the Firebase emulator (`firebase emulators:start --only functions`)
- `npm run shell` — interactive Firebase functions shell
- `npm run deploy` — `firebase deploy --only functions`
- `npm run logs` — tail deployed function logs

CI deploys (GitHub Actions, `.github/workflows/`): every push to `master` (i.e. every merged PR) deploys to the `mamusialibrary-staging` project. To preview a branch on staging before merging, run the workflow manually: `gh workflow run deploy-staging.yml --ref <branch>`. Pushing to `production` deploys to prod (`mamusialibrary`) after approval in the `production` GitHub Environment. Prod CI needs the `PROD_JWT_SECRET` and `FIREBASE_PROD_SERVICE_ACCOUNT` repo secrets; both deploys also read the shared `GMAIL_USER` and `GMAIL_APP_PASSWORD` secrets. Prefer this over a local `npm run deploy`, which only works on a machine with `functions/.env` and an authenticated Firebase CLI.
Firestore security rules live in `firestore.rules` (deny-all: only the Admin SDK in the function touches Firestore, and it bypasses rules). CI deploys `--only functions`, so rule changes are deployed by hand: `npx firebase-tools deploy --only firestore:rules --project staging` (then `--project mamusialibrary`).
- `npm test` — runs the Jest suite (`npx jest path/to/one.test.js` for a single file); fully offline, no emulator or live Firestore needed — see Testing below.

Local dev (emulator/deploy, not testing) requires the Firebase CLI (`firebase-tools`) installed and authenticated — keep it reasonably current; an old CLI can flat-out reject a current `engines.node` value (e.g. v12.x only recognized `{10,12,14,16,18}`, not `22`) — plus the service-account JSON (`functions/mamusiaLibrary-227be22cdd3a.json`) and `functions/.env` (`JWT_SECRET`) present — both are already in the tree but are secrets, not something to regenerate.

## Testing

Tests live under `functions/test/`, one file per service (`AccountServices.test.js` covers login, users and password reset) plus `test/utils/`, and mount each router standalone with `supertest` rather than booting the whole app. Firestore is never actually hit: `functions/__mocks__/firebase-admin/firestore.js` is a Jest manual mock whose `getFirestore()` returns the in-memory fake at `functions/test/helpers/fakeFirestore.js` (supports `collection/doc/set/get/delete/update` and `.where(field, "==", value)` chains — the only operator this codebase uses); `functions/__mocks__/firebase-admin/app.js` similarly stubs `initializeApp`/`cert`. Both mirror the modular `firebase-admin/app` and `firebase-admin/firestore` subpaths the production code actually imports (not the bare `firebase-admin` package). They're wired in globally via `functions/test/setup.js` (Jest's `setupFilesAfterEnv`), which also sets `process.env.JWT_SECRET` (AuthUtils reads the real secret from there, not from Firebase Functions config), resets the fake DB, and restores any spies after every test.

Categories/Places/Readers are near-identical `{id, name}` CRUD routers, so their tests share one parameterized suite, `functions/test/services/simpleCrud.shared.js` (`runCrudSuite({...})`), rather than tripling the same test bodies — each service's own test file just calls it with its router/collection name.

A "sends a single response" assertion (`jest.spyOn(express.response, "json")`, asserting exactly one call) guards against the double-`res.json()` class of bug this codebase has had before: calling `res.json()` twice in one handler doesn't reliably surface as a different HTTP status/body to the client once headers are sent, so `.expect(200)` alone won't catch a regression — the call-count spy is the actual signal.

## Architecture

`functions/index.js` is the Firebase entry point (dotenv, `initializeApp()`, export); the Express app itself lives in `functions/app.js` so tests can mount it directly. It's exported as one Firebase HTTPS function, `appEurope` (europe-west1 — the one the frontend actually points at; a duplicate default-region `app` function existed historically but was retired as dead weight). It wires up global middleware (`cors`, `morgan`, JSON body parsing), initializes `firebase-admin` with the service-account credential, and mounts one router per resource under `functions/services/`:

- `BooksService.js` → `/books`
- `CategoriesService.js` → `/categories`
- `PlacesService.js` → `/places`
- `ReadersService.js` → `/readers`
- `BorrowingsService.js` → `/borrowings`

- `LoginService.js` → `/login`
- `UsersService.js` → `/users`
- `PasswordResetService.js` → `/password-reset`

`POST /login` checks a bcrypt-hashed password against the `users` Firestore collection and returns a signed JWT plus the user.

Key patterns to follow when touching this backend:
- **Firestore, no ORM.** Every service does `admin.firestore()` and talks to collections (`books`, `categories`, `places`, `readers`, `borrowings`, `users`) directly with the raw Firestore SDK — no repository/model layer.
- **IDs** are generated client-side-in-server (`utils/IdUtils.js`: `Date.now()` + a random suffix), not Firestore auto-IDs, and used as the document key (`doc(book.id).set(...)`).
- **Auth and roles.** `utils/AuthUtils.js`: `verifyToken` checks the JWT (`Authorization: Bearer <token>`, payload `{sub: <users doc id>, role}`), then loads that user document into `req.user` on every request; `requireRole(min)` / `requireAdmin` add a role check on top. Failing `verifyToken` (not logged in, bad/expired/revoked token, unknown user) is **401**; failing the role check is **403** — the frontend logs the user out on 401 only, so keep the two apart and don't use 401 for anything else on an authenticated request (e.g. a wrong current password). Roles (`utils/roles.js`) are ordered `reader` < `admin` < `superadmin`; a missing or unknown `role` counts as `reader`. Permissions always come from the user document, never from the token's `role` (that's a UI hint for the frontend), so a demotion applies immediately. A user's `tokensValidAfter` (ms) logs out older sessions; it is set on password change/reset. The secret comes from `process.env.JWT_SECRET`, i.e. `functions/.env` — loaded locally via `dotenv` (see `index.js`'s top-level `require("dotenv").config()`) and auto-injected by Firebase's deploy pipeline in production. (Older versions of this code read it from Firebase Functions config instead; that API was permanently shut down by Google, so don't reintroduce `functions.config()`.) Mutating/deleting routes use `requireAdmin`. GET routes are public *except* anything exposing reader names (personal data): all `/readers` reads, `/borrowings`, and `/books/:id/borrowings` also require an admin.
- **Users and accounts.** `users` docs: `name`, `email` (lower-cased, optional on old accounts), bcrypt `password`, `role`, plus reset/session fields. `POST /login` takes `{name, password}` where `name` may be the username or the email (usernames can't contain `@`). `UsersService.js` (`/users`): `GET /me`, `PUT /me/password`, `PUT /me/email` (needs the current password; cancels a pending reset and notifies the old address), and admin-only list, create (`POST /users`, new users are readers, optional welcome email with the password) and `POST /:id/role` (admins promote reader→admin; only the superadmin demotes; superadmins are only ever set in the Firestore console). `PasswordResetService.js` (`/password-reset/request`, `/confirm`): emails a one-hour single-use link; only a sha256 of the token is stored, and the request endpoint answers identically whether or not the email exists. `UserUtils.publicUser` is the only shape a user may be returned in.
- **Email** goes through `utils/mailer.js` (nodemailer + Gmail App Password, env `GMAIL_USER`/`GMAIL_APP_PASSWORD`, links built from `FRONTEND_URL` with the frontend's `#/` hash routes). Unconfigured, it throws, except in the emulator or with `MAIL_FALLBACK_TO_LOG=true` (staging only), where it logs the message instead. The deploy workflows write these into the env file; tests mock the mailer.
- **Modern modular `firebase-admin`, Gen1-compat `firebase-functions`**: `index.js` initializes via `require("firebase-admin/app")`'s `initializeApp`/`cert` (the old monolithic `admin.credential.cert(...)` namespace is gone in firebase-admin v10+), and `utils/db.js` gets its Firestore handle via `require("firebase-admin/firestore")`'s `getFirestore()` (replacing `admin.firestore()`). `index.js` deliberately imports `require("firebase-functions/v1")`, not the bare `firebase-functions` package — v7's default export now points at the Gen2 API, and this codebase intentionally stays on the Gen1 `.https.onRequest()`/`.region()` shape via the `/v1` compat subpath rather than rewriting to Gen2. `functions/package.json`'s `engines.node` must match Cloud Functions' currently-supported runtime (a bare major version string like `"22"`, not a semver range) — Firebase has previously force-migrated the deployed runtime out from under an unbumped `engines.node`/dependency pin, which silently broke the live function (zero-log, permanent 503) until noticed.
- **Books ↔ Borrowings are denormalized and manually kept in sync.** A book document carries `available`/`quantity` counters; creating a borrowing (`BorrowingsService.js`) decrements `book.available` by the borrowed quantity, and cancelling one (`POST /borrowings/:id/cancel`) restores it. Both run in `db.runTransaction` and touch only the `available` field; `available` is server-owned — `PUT /books/:id` ignores it from the client and derives it from the change in `quantity`, and `PATCH /borrowings/:id` can't change `active`/`quantity`/`bookId`. Any new code that changes either counter must do the same inside a transaction (the test fake supports `runTransaction`).
- **Search/sort/pagination for books is done in memory**, not via Firestore queries: `GET /books` fetches the (optionally category/place-filtered) collection, then filters by `search` and sorts/paginates in JS (`PAGE_SIZE = 10`).
- **Express 5.** Async handlers that throw/reject are forwarded to the central error handler at the bottom of `app.js` (500 `{error: "Internal error"}`), so a forgotten `try/catch` no longer hangs the request. Run `npm ci` rather than `npm install` locally so `node_modules` matches the lockfile CI deploys from — a stale local Express 5 once masked production running Express 4.
- Responses are largely un-normalized — errors return `{message}` or `{error}` inconsistently depending on the route; match the existing convention in the specific service file you're editing rather than inventing a new shape.
