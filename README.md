# Hyper Campus API

Independent Express and PostgreSQL backend for the web and Expo mobile clients. API routes are versioned under `/api/v1`.

## Local setup

1. Copy `.env.example` to `.env`; set `ACCESS_TOKEN_SECRET` to at least 32 random bytes and `WEB_ORIGIN` to the web app origin.
2. Run `docker compose up -d --build`. This starts PostgreSQL with pgvector and the API. The API applies migrations on startup.
3. Set `VITE_API_URL=http://localhost:8010/api/v1` in `hyper-campus/.env` and `EXPO_PUBLIC_API_URL=http://localhost:8010/api/v1` in `mobile-app/.env`. Start the web client with `cd ../hyper-campus && npm install && npm run dev`; start Expo from `../mobile-app` with `npx expo start`. The API uses port `8010`; Vite uses port `5174`.

For running the API outside Docker during development, use `npm install`, `npm run db:migrate`, and `npm run dev`. Set `API_PUBLIC_URL` to the externally reachable API origin for hosted file previews; it defaults to `http://localhost:8010`.

In production, set `API_PUBLIC_URL` to the public API origin (for example, `https://your-api.onrender.com`). File bytes are stored in PostgreSQL; repository files have 50 MiB, chat files 25 MiB, and profile pictures 5 MiB limits. Plan database capacity and backups for this binary data. Signed preview links expire after five minutes; chat attachment downloads require the user's bearer token.

`GET /health` checks both the API process and its PostgreSQL connection.

## Production deployment

The `API CI` workflow checks JavaScript syntax, applies migrations to a temporary PostgreSQL database, and builds the Docker image for pull requests and pushes to `main`. Only after those checks pass on `main` does it trigger the Render deployment hook.

In Render, open the API web service's **Settings → Deploy Hook**, create a hook for the `main` branch, and turn off automatic deploys so deployments wait for CI. Add the hook URL to the `hyper-campus-service` GitHub repository under **Settings → Secrets and variables → Actions** as `RENDER_DEPLOY_HOOK_URL`. Keep the Render service's production environment variables configured in Render; the workflow does not expose or copy them. Render runs the database migrations as part of the container startup.

## API surface

- `POST /api/v1/auth/register` — create a student profile and issue an access/refresh token pair.
- `POST /api/v1/auth/login` — sign in using email or student email.
- `POST /api/v1/auth/refresh` — rotate a refresh token and issue a new pair.
- `POST /api/v1/auth/logout` — revoke the submitted refresh token.
- `GET /api/v1/users/me` — read the authenticated user's profile.
- `PATCH /api/v1/users/me` — update allowed profile fields.
- `GET /api/v1/units` — list the authenticated user's units and file counts.
- `POST /api/v1/units` — create a unit.
- `DELETE /api/v1/units/:unitId` — delete an owned unit and its dependent database records.
- `GET /api/v1/units/:unitId/files` — list files for an owned unit.
- `POST /api/v1/units/:unitId/files/upload`, `PUT /api/v1/files/:fileId/content` — create metadata and upload bytes to PostgreSQL.
- `POST /api/v1/files/:fileId/complete` — confirm the uploaded object and mark it pending ingestion.
- `GET /api/v1/files/:fileId/download` — return a five-minute signed preview URL for an owned file.
- `DELETE /api/v1/files/:fileId` — delete an owned file and its database content.
- `POST /api/v1/chat/attachments`, `PUT /api/v1/chat/attachments/:id/content`, and `GET /api/v1/chat/attachments/:id` — stage, upload, and retrieve a user-scoped chat attachment.
- `GET/POST /api/v1/chat/sessions`, `PATCH/DELETE /api/v1/chat/sessions/:id` — manage owned chat sessions.
- `GET /api/v1/chat/sessions/:id/messages`, `POST /api/v1/chat/message` — retrieve history and stream AI responses with vector search, citations, and attachment context.
- `DELETE /api/v1/chat/messages/:id`, `PATCH /api/v1/chat/messages/:id/pin`, and `POST /api/v1/chat/sessions/:id/heartbeat` — message actions and study-time tracking.
- `GET/POST /api/v1/discussions/rooms`, room message, invite, presence, mute, and call-record routes — cohort discussions and room features.
- `POST /api/v1/calls/token`, `GET /api/v1/calls/active` — authorized LiveKit access and active-call list.
- `GET /api/v1/notifications`, `POST /api/v1/notifications/:id/read` — audience-filtered notifications and receipts.
- `GET /api/v1/analysis/study-time/day`, `GET /api/v1/analysis/study-time/unit` — study activity summaries.
- `/api/v1/admin/*` — administrator-only user management, moderator actions, metrics, moderation history, and announcements.
- Google OAuth start, callback, and one-time code exchange are available under `/api/v1/auth/google*`.

Embeddings run locally in the Node API with the MIT-licensed `Xenova/bge-base-en-v1.5` model using Transformers.js. It returns 768-dimensional vectors for the existing pgvector column and does not call Jina or another embedding API. The first embedding request downloads the quantized model into `LOCAL_EMBEDDING_CACHE`; after that, inference runs locally. The ingestion queue is persisted in PostgreSQL and processed by the API worker. Discussion updates and presence currently use authenticated polling. Database cascades remove file records and binary content.

Set `OPENROUTER_API_KEY` for AI chat generation. Document ingestion and chat retrieval use local embeddings and do not need an embedding-provider key. Web and mobile Google sign-in both use the Vercel-proxied callback in `GOOGLE_WEB_REDIRECT_URI`; keep `GOOGLE_REDIRECT_URI` as a fallback for older clients. Register the Vercel callback URI in Google Console. LiveKit calls need `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET`. Admin access is granted by an operator through PostgreSQL; there is no public admin promotion endpoint.

After registering the first operator account, grant admin access with `npm run db:set-admin -- admin@example.com`.

## Session handling

Access tokens are short-lived signed tokens. Refresh tokens are random opaque values; only their SHA-256 hashes are stored, and refresh rotates/revokes them. Clients should store refresh tokens in secure platform storage and send the access token in `Authorization: Bearer ...`.
