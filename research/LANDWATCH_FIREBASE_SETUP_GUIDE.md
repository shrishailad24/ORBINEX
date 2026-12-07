# ORBINEX LandWatch — Firebase Setup & Configuration Guide

Follow these steps to enable live **Google Sign-In**, **Email/Password Registration**, **Email Verification**, and **Password Reset** inside ORBINEX LandWatch. Nothing else in ORBINEX is affected.

---

## Step 1 — Create or Select a Firebase Project

1. Open [Firebase Console](https://console.firebase.google.com/) and create or open your project (for example, `orbinex-landwatch`).
2. Under **Build -> Authentication**, click **Get Started**.
3. Open the **Sign-in method** tab and enable:
   - **Email/Password** (enable standard Email/Password).
   - **Google** (enable and choose a project support email).
4. Under **Authentication -> Settings -> Authorized domains**, verify that these domains are listed:
   - `localhost` (required for `http://localhost:3000`)
   - `127.0.0.1` (optional local fallback)
   - Your production domain (when deploying)

---

## Step 2 — Get Client Web App Keys (`NEXT_PUBLIC_FIREBASE_*`)

1. In Firebase Console, go to **Project Settings (gear icon) -> General -> Your apps -> Add app -> Web (`</>`)**.
2. Register the web app (e.g., `orbinex-landwatch-web`).
3. Copy the Web SDK `firebaseConfig` values into `D:\orbinex-render-deploy\.env.local`:

```env
# --- LandWatch Firebase Web Client SDK (Safe for browser bundle) ---
NEXT_PUBLIC_FIREBASE_API_KEY=your-web-api-key
NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=your-project-id.firebaseapp.com
NEXT_PUBLIC_FIREBASE_PROJECT_ID=your-project-id
NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=your-project-id.firebasestorage.app
NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=your-messaging-sender-id
NEXT_PUBLIC_FIREBASE_APP_ID=1:your-sender-id:web:your-app-id
```

> Required minimum client keys checked by LandWatch: `NEXT_PUBLIC_FIREBASE_API_KEY`, `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN`, `NEXT_PUBLIC_FIREBASE_PROJECT_ID`, and `NEXT_PUBLIC_FIREBASE_APP_ID`.

---

## Step 3 — Generate Firebase Admin Service Account Credentials (Server-Only)

1. In Firebase Console, go to **Project Settings -> Service accounts**.
2. Select **Node.js** and click **Generate new private key** to download the JSON credentials file.
3. Add **either** Option A (separate environment variables — recommended on Windows `.env.local`) **or** Option B (single JSON string) to `D:\orbinex-render-deploy\.env.local`:

### Option A — Individual Admin Variables (Recommended)
```env
# --- LandWatch Firebase Admin SDK (SERVER ONLY - NEVER prefix with NEXT_PUBLIC_) ---
FIREBASE_PROJECT_ID=your-project-id
FIREBASE_CLIENT_EMAIL=firebase-adminsdk-xxxxx@your-project-id.iam.gserviceaccount.com
FIREBASE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nYOUR_KEY_LINES\n-----END PRIVATE KEY-----\n"
```

### Option B — Full Service Account JSON
```env
FIREBASE_SERVICE_ACCOUNT_JSON={"type":"service_account","project_id":"...","private_key":"-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n","client_email":"..."}
```

> [!CAUTION]
> Never commit `.env.local` or service account JSON files to git, and never expose `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, or `FIREBASE_SERVICE_ACCOUNT_JSON` with `NEXT_PUBLIC_`.

---

## Step 4 — Restart & Verify Live Status

1. Restart the Next.js server so `.env.local` changes take effect:
   ```powershell
   .\node_modules\.bin\next.cmd dev --port 3000
   ```
2. Probe the safe configuration endpoint:
   ```powershell
   curl.exe -s http://localhost:3000/api/customers/firebase-session
   ```
3. Confirm both fields return `true`:
   ```json
   {
     "ok": true,
     "firebaseClientConfigured": true,
     "firebaseAdminConfigured": true
   }
   ```
4. Open `http://localhost:3000` -> **LANDWATCH**:
   - The amber *Firebase Credentials Pending* warning disappears automatically.
   - `Continue with Google`, `Create account` (with automatic Firebase verification email), `Sign In`, and `Forgot password?` are immediately enabled.
