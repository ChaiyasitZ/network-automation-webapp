# Network Automation Webapp (Local + Supabase + Google Gemini AI)

A local-first web application for automating and managing Cisco network devices (Routers, L2/L3 Switches, and Nexus) over **direct SSH**, backed by **Supabase (PostgreSQL)** for state and audit persistence, and powered by **Google Gemini AI** (`@google/genai`) for CLI configuration generation and explanation.

## Project Structure

- `backend/` — Express REST API, Supabase (`@supabase/supabase-js`), Google OAuth + JWT/JWKS authentication, encrypted device credentials, direct SSH automation (`ssh2`), safety policy & diff engine, and Gemini AI (`@google/genai`).
- `frontend/` — React 19, Vite 6, Tailwind CSS, TanStack Query & Virtual, Headless UI, self-hosted offline fonts (`@fontsource/*`), and Pro Network Ops UI components.

## Prerequisites

1. **Node.js** v18+
2. **Supabase Project** (cloud PostgreSQL — requires running `backend/supabase/schema.sql` once)
3. **Google OAuth Credentials** (Authorized JavaScript origin: `http://localhost:5173`, Authorized redirect URI: `http://localhost:3001/api/auth/google/callback`)
4. **Google Gemini API Key** — free tier available from [Google AI Studio](https://aistudio.google.com/apikey)

## Installation & Setup

### 1. Install All Dependencies

```bash
npm run install:all
```

### 2. Initialize Supabase Schema (First-Time Setup)

1. Open your **Supabase Dashboard** and navigate to **SQL Editor**.
2. Copy the SQL from [`backend/supabase/schema.sql`](backend/supabase/schema.sql) and click **Run**.
   - Creates the `users`, `devices`, `configuration_backups`, `configuration_histories`, and `audit_logs` tables, indexes, and Row Level Security (RLS) policies.
   - If you already ran an earlier version of `schema.sql`, run [`backend/supabase/migration_package_b.sql`](backend/supabase/migration_package_b.sql) once to add `pre_change_backup_id`, `rollback_checkpoint`, `backup_type = 'pre_change'`, and the `audit_logs` table.

### 3. Configure Environment Variables

Copy `backend/.env.example` to `backend/.env` and `frontend/.env.example` to `frontend/.env`, then fill in your credentials:

```env
# backend/.env
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_PUBLISHABLE_KEY=sb_publishable_your_publishable_key
SUPABASE_SECRET_KEY=sb_secret_your_secret_key
SUPABASE_JWKS_URL=https://your-project-ref.supabase.co/auth/v1/.well-known/jwks.json

PORT=3001
NODE_ENV=development
FRONTEND_URL=http://localhost:5173

GOOGLE_CLIENT_ID=your_google_client_id
GOOGLE_CLIENT_SECRET=your_google_client_secret
GOOGLE_CALLBACK_URL=http://localhost:3001/api/auth/google/callback
JWT_SECRET=your-super-secret-jwt-key-change-in-production
SESSION_SECRET=your-session-secret-change-in-production

GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-4-hydrogen
GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite
GEMINI_THINKING_LEVEL=low

DEVICE_ENCRYPTION_KEY=your_64_char_hex_encryption_key
```

> The backend prioritizes `GEMINI_MODEL` (`gemini-4-hydrogen`) and automatically falls back to `GEMINI_FALLBACK_MODEL` (`gemini-3.5-flash-lite`) on temporary upstream overload (`503`).

```env
# frontend/.env
# VITE_API_URL=http://localhost:3001/api

VITE_SUPABASE_URL=https://your-project-ref.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_your_publishable_key
```

### 4. Start the Application (Backend + Frontend)

```bash
npm start
```

- **Frontend**: `http://localhost:5173`
- **Backend API**: `http://localhost:3001`
- **Health Check**: `http://localhost:3001/api/health`

## Testing & Verification Commands

```bash
# Run all tests (Backend Jest + Frontend Vitest)
npm test

# Run Backend or Frontend suites individually
npm run test:backend
npm run test:frontend

# Run Frontend ESLint check and production Vite build
npm run lint
npm run build
```

## Key Features

- **Device Management (`/devices`)**: Add, edit, delete, and search Cisco routers, L2/L3 switches, and Nexus devices with AES-256-GCM encrypted SSH credentials and persistent SSH session controls.
- **Gemini Configuration Generator (`/configurations`)**: Generate Cisco CLI configurations from English or Thai prompts across single or multiple devices, edit outputs with DB synchronization (`Edit -> Dry-Run -> Deploy`), run safety policy checks, validate real device interfaces, and preview Unified or Side-by-Side (`Split`) diffs before deploying.
- **Pre-Change Auto-Backup & Safe Rollback**: Automatically creates pre-change snapshots prior to deployments and supports 3-tier rollback (`configure replace` / NX-OS checkpoint -> Pre-Change Snapshot -> snippet fallback).
- **Backup & Restore + Side-by-Side Compare (`/backups`)**: Capture running/startup configs, strip show-command metadata headers before restore, inspect large configs with a virtualized Cisco syntax-highlighted viewer, download snippets, and compare any two backups side-by-side.
- **Configuration History & Audit Logs (`/configuration-history`, `/audit-logs`)**: Track generated/deployed history and query a sortable, expandable audit log table with request correlation IDs and automatic secret masking.
- **Pro Network Ops UX**: Global `Ctrl+K` / `Cmd+K` Command Palette for rapid page jumps and device search, per-line copy actions, dark/light theme persistence without FOUC, reduced-motion support, and bundled self-hosted fonts for air-gapped lab environments.
