/**
 * ORBINEX LandWatch — Server-Side Firebase Admin ID Token Verifier (LandWatch-Only)
 *
 * Strictly verifies Firebase ID tokens on protected LandWatch backend APIs using Firebase Admin SDK.
 * Never exports or leaks admin credentials to client code. Never trusts client-supplied user IDs.
 */

import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

export interface VerifiedFirebaseLandWatchToken {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoURL: string | null;
  signInProvider: string;
}

export interface FirebaseAdminConfigStatus {
  configured: boolean;
  missingKeys: string[];
  projectId: string | null;
}

type TestTokenVerifier = (idToken: string) => Promise<VerifiedFirebaseLandWatchToken | null>;
let injectedTestVerifier: TestTokenVerifier | null = null;

export function setFirebaseTokenVerifierForTest(verifier: TestTokenVerifier | null): void {
  injectedTestVerifier = verifier;
}

function resolveServiceAccount(): {
  projectId: string;
  clientEmail: string;
  privateKey: string;
} | null {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      const projectId = String(parsed.project_id || parsed.projectId || '').trim();
      const clientEmail = String(parsed.client_email || parsed.clientEmail || '').trim();
      const privateKey = String(parsed.private_key || parsed.privateKey || '').replace(/\\n/g, '\n').trim();
      if (projectId && clientEmail && privateKey) {
        return { projectId, clientEmail, privateKey };
      }
    } catch {
      return null;
    }
  }

  const projectId = (process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '').trim();
  const clientEmail = (process.env.FIREBASE_CLIENT_EMAIL || '').trim();
  const privateKey = (process.env.FIREBASE_PRIVATE_KEY || '').replace(/\\n/g, '\n').trim();
  if (projectId && clientEmail && privateKey) {
    return { projectId, clientEmail, privateKey };
  }
  return null;
}

export function getFirebaseAdminConfigStatus(): FirebaseAdminConfigStatus {
  if (injectedTestVerifier) {
    return { configured: true, missingKeys: [], projectId: 'test-firebase-project' };
  }
  const acct = resolveServiceAccount();
  if (acct) {
    return { configured: true, missingKeys: [], projectId: acct.projectId };
  }
  const missing: string[] = [];
  if (!(process.env.FIREBASE_PROJECT_ID || process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || '').trim()) {
    missing.push('FIREBASE_PROJECT_ID');
  }
  if (!(process.env.FIREBASE_CLIENT_EMAIL || '').trim()) missing.push('FIREBASE_CLIENT_EMAIL');
  if (!(process.env.FIREBASE_PRIVATE_KEY || '').trim()) missing.push('FIREBASE_PRIVATE_KEY');
  return { configured: false, missingKeys: missing, projectId: null };
}

export function getLandWatchAdminApp(): App {
  const existing = getApps().find((a) => a.name === 'orbinex-landwatch-admin');
  if (existing) return existing;
  const acct = resolveServiceAccount();
  if (!acct) {
    throw new Error('Firebase Admin credentials are not configured on the server.');
  }
  return initializeApp(
    {
      credential: cert({
        projectId: acct.projectId,
        clientEmail: acct.clientEmail,
        privateKey: acct.privateKey,
      }),
      projectId: acct.projectId,
    },
    'orbinex-landwatch-admin',
  );
}

export async function verifyFirebaseLandWatchToken(idToken: string): Promise<VerifiedFirebaseLandWatchToken | null> {
  if (!idToken || typeof idToken !== 'string' || idToken.trim().length < 20) {
    return null;
  }
  if (injectedTestVerifier) {
    return injectedTestVerifier(idToken.trim());
  }
  if (!getFirebaseAdminConfigStatus().configured) {
    return null;
  }
  try {
    const decoded = await getAuth(getLandWatchAdminApp()).verifyIdToken(idToken.trim(), true);
    if (!decoded.uid || !decoded.email) return null;
    const signInProvider = String(decoded.firebase?.sign_in_provider || 'password');
    return {
      uid: decoded.uid,
      email: decoded.email.trim().toLowerCase(),
      emailVerified: Boolean(decoded.email_verified),
      displayName: typeof decoded.name === 'string' && decoded.name.trim() ? decoded.name.trim() : decoded.email.split('@')[0],
      photoURL: typeof decoded.picture === 'string' ? decoded.picture : null,
      signInProvider,
    };
  } catch {
    return null;
  }
}
