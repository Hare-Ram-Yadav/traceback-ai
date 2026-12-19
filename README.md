# TraceBack AI

TraceBack AI is a lost-and-found platform for reporting items, finding likely matches, submitting claims, and managing the return process. It combines an Express/MongoDB web application with a Python matching engine that uses text similarity, category/color/brand/location/date scoring, and optional image analysis.

## Features

- User registration, login, password reset, and session authentication
- JWT-protected REST API
- Lost/found item reports with image uploads
- AI-assisted matching and match feedback
- Claim submission, finder verification, cancellation, and return confirmation
- Notifications, item history, analytics, and account settings
- Admin dashboard for users, items, matches, moderation, and audit logs
- Helmet security headers, rate limiting, upload limits, and origin checks

## Technology

- Node.js and Express 5
- MongoDB and Mongoose
- EJS server-rendered views
- Bootstrap/Tailwind-based frontend assets
- Python matching engine using Pillow, NumPy, and scikit-learn

## Requirements

- Node.js 20 or newer
- MongoDB, local or hosted
- Python 3.10 or newer
- `pip` for Python dependencies

## Setup

1. Install Node.js dependencies:

   ```bash
   npm install
   ```

2. Create a Python virtual environment and install matching dependencies:

   ```bash
   python -m venv .venv
   ```

   Activate it:

   ```bash
   # Windows PowerShell
   .\.venv\Scripts\Activate.ps1

   # macOS/Linux
   source .venv/bin/activate
   ```

   Then install requirements:

   ```bash
   python -m pip install -r requirements.txt
   ```

3. Copy the example environment file:

   ```bash
   # Windows PowerShell
   Copy-Item .env.example .env

   # macOS/Linux
   cp .env.example .env
   ```

4. Update `.env` with a reachable MongoDB URI and strong secrets.

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `MONGO_URI` | Yes | MongoDB connection URI. |
| `SESSION_SECRET` | Yes | Long random string used for session encryption. |
| `JWT_SECRET` | Yes | Secret used to sign JWT API tokens. |
| `NODE_ENV` | No | Set to `production` for secure cookies and stricter rate limits. |
| `PORT` | No | Web server port; defaults to `3000`. |
| `APP_URL` | No | Public application URL used for password-reset links. |
| `ALLOWED_ORIGINS` | No | Comma-separated allowed origins for request verification. |
| `MATCHING_THRESHOLD` | No | Match threshold from `0` to `1`; defaults to `0.60`. |
| `MATCHING_PYTHON` | No | Python executable used by the matching worker; defaults to `python`. |
| `JWT_EXPIRES_IN` | No | JWT lifetime; defaults to `8h`. |
| `SMTP_HOST` | No | SMTP host for password-reset email. |
| `SMTP_PORT` | No | SMTP port; defaults to `587`. |
| `SMTP_SECURE` | No | Set to `true` for secure SMTP connections. |
| `SMTP_USER` | No | SMTP username. |
| `SMTP_PASS` | No | SMTP password. |
| `SMTP_FROM` | No | Sender address; defaults to `SMTP_USER`. |

For local development without SMTP credentials, password-reset links are printed to the server console.

## Running

Start the application:

```bash
npm start
```

For automatic restarts during development:

```bash
npm run dev
```

The application defaults to `http://localhost:3000`.

## Tests

Run the Python matching scenario suite:

```bash
npm test
```

The API/workflow integration test requires a reachable MongoDB database:

```bash
node tests/api_and_workflow_test.js
```

The integration test creates temporary users/items and removes its test data when it completes. It also expects the Python matching dependencies to be installed.

## Project Structure

```text
app.js                  Express app setup and server startup
config/                 MongoDB connection
controllers/            Web and API request handlers
middleware/             Authentication and upload middleware
models/                 Mongoose schemas
routes/                 Web and REST route definitions
services/               Matching and history services
views/                  EJS templates
public/                 Static CSS and browser JavaScript
MatchingAi              Python matching engine
MatchingAi_service.py   Node-to-Python matching worker bridge
image_hash_service.py   Image hash and embedding analysis
tests/                  Matching and API/workflow tests
```

## API

The REST API is mounted at `/api`.

- `/api/auth/*` — registration, login, logout, password reset, and current user
- `/api/items/*` — item search, create, read, update, and delete
- `/api/claims/*` — claim creation, verification, cancellation, return, and review
- `/api/matches/*` — matching, match listing, and feedback
- `/api/notifications/*` — notification listing and read status
- `/api/admin/*` — admin statistics, audit logs, moderation, and user management

Most `/api` routes require a bearer JWT. Obtain one from `/api/auth/login` or `/api/auth/register`.

## Security Notes

- Never commit `.env` or real credentials.
- Use strong, unique `SESSION_SECRET` and `JWT_SECRET` values in production.
- Set `NODE_ENV=production` for secure cookies and stricter rate limits.
- Configure `APP_URL` and `ALLOWED_ORIGINS` for deployed environments.
