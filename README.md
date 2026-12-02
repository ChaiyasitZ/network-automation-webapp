# Network Automation Webapp (Local + Supabase + Google Gemini AI)

Web application สำหรับจัดการอุปกรณ์เครือข่าย Cisco (Router, Switch, Nexus) แบบ **รันบนเครื่อง Local** โดยเชื่อมต่ออุปกรณ์ผ่าน **SSH โดยตรง**, จัดเก็บข้อมูลบน **Supabase (PostgreSQL)** และใช้ **Google Gemini API (Free Tier)** ผ่าน `@google/genai` SDK ในการสร้างและอธิบาย Configuration

## โครงสร้างโปรเจค

- `backend/` — Express API, Supabase (`@supabase/supabase-js`), Google OAuth + JWT (รองรับทั้ง App JWT และ Supabase JWKS), Direct SSH (`ssh2`), Gemini AI (`@google/genai`)
- `frontend/` — React 19 + Vite + Tailwind CSS

## ความต้องการของระบบ (Prerequisites)

1. **Node.js** v18+
2. **Supabase Project** (ใช้ฟรีบน Cloud — ต้องรัน `backend/supabase/schema.sql` หนึ่งครั้ง)
3. **Google OAuth Credentials** (ตั้งค่า JavaScript Origin เป็น `http://localhost:5173` และ Redirect URI เป็น `http://localhost:3001/api/auth/google/callback`)
4. **Google Gemini API Key (Free Tier)** — ขอรับฟรีได้ที่ [Google AI Studio](https://aistudio.google.com/apikey)

## การติดตั้งและตั้งค่า

### 1. ติดตั้ง Dependencies ทั้งหมด

```bash
npm run install:all
```

### 2. สร้างตารางใน Supabase (ทำครั้งแรกครั้งเดียว)

1. เปิด **Supabase Dashboard** ของโปรเจคคุณ -> ไปที่เมนู **SQL Editor**
2. คัดลอกคำสั่ง SQL ทั้งหมดจากไฟล์ [`backend/supabase/schema.sql`](backend/supabase/schema.sql) ไปวางแล้วกด **Run**
   - ระบบจะสร้างตาราง `users`, `devices`, `configuration_backups`, `configuration_histories`, `audit_logs`, index และเปิด RLS ให้อัตโนมัติ
   - หากเคยรัน `schema.sql` รุ่นก่อนหน้าไปแล้ว ให้รันเฉพาะไฟล์อัปเดต [`backend/supabase/migration_package_b.sql`](backend/supabase/migration_package_b.sql) เพิ่มเติมครั้งเดียวเพื่อเพิ่มคอลัมน์ `pre_change_backup_id`, `rollback_checkpoint`, รองรับ `backup_type = 'pre_change'` และสร้างตาราง `audit_logs`

### 3. ตั้งค่า Environment Variables

คัดลอก `backend/.env.example` ไปเป็น `backend/.env` และ `frontend/.env.example` ไปเป็น `frontend/.env` แล้วกรอกค่า:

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
JWT_SECRET=change-me
SESSION_SECRET=change-me

GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-4-hydrogen
GEMINI_FALLBACK_MODEL=gemini-3.5-flash-lite
GEMINI_THINKING_LEVEL=low
```

> ระบบจะใช้ `GEMINI_MODEL` (`gemini-4-hydrogen`) เป็นหลัก และสลับไปใช้ `GEMINI_FALLBACK_MODEL` (`gemini-3.5-flash-lite`) ให้อัตโนมัติเมื่อโมเดลหลักมีโหลดสูงชั่วคราว (503)

### 4. เริ่มรัน Webapp (Backend + Frontend พร้อมกัน)

```bash
npm start
```

- Frontend: `http://localhost:5173`
- Backend API: `http://localhost:3001`
- Health Check: `http://localhost:3001/api/health`

## คำสั่งทดสอบและตรวจสอบ

```bash
# รัน Test ทั้งหมด (Backend Jest + Frontend Vitest)
npm test

# รันเฉพาะ Backend / Frontend
npm run test:backend
npm run test:frontend

# ตรวจสอบ ESLint และ Build ของ Frontend
npm run lint
npm run build
```

## ฟีเจอร์หลัก

- **Device Management**: เพิ่ม/แก้ไข/ลบอุปกรณ์ Cisco และจัดการ Persistent SSH Session (เข้ารหัส credential แบบ AES-256-GCM และตรวจ Safety Policy ก่อน Deploy)
- **Gemini Configuration Generator + Dry-Run / Diff Preview**: สร้าง Cisco CLI Config (รองรับ Multi-device และ Prompt ภาษาไทย/อังกฤษ), ตรวจ Safety Policy, ตรวจชื่อ Interface กับอุปกรณ์จริง และพรีวิว Config Diff ก่อน Deploy
- **Pre-Change Auto-Backup & Safe Rollback**: สร้าง Pre-Change Snapshot อัตโนมัติก่อน Deploy และรองรับ Rollback แบบ 3 ระดับ (`configure replace` / NX-OS checkpoint -> Pre-Change Snapshot -> Snippet fallback)
- **Backup & Restore**: สำรอง Running/Startup Config, ตัด metadata header ออกก่อน Restore, เปรียบเทียบ/ดูตัวอย่าง และ Restore กลับไปยังอุปกรณ์ผ่าน SSH
- **Audit Logs (`/audit-logs`)**: บันทึกเหตุการณ์สำคัญทั้งหมด (Auth, Device, Generate, Dry-Run, Deploy, Rollback, Backup/Restore) พร้อม Request Correlation ID และ Mask ข้อมูลลับอัตโนมัติ
