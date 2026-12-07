/**
 * ORBINEX LandWatch — Client-Side Firebase Authentication Helper (LandWatch-Only)
 *
 * Strictly scoped to LandWatch customer sign-in, Google OAuth, registration,
 * email verification, and password reset. Never modifies main ORBINEX auth
 * and never accesses Firebase Admin credentials.
 */

'use client';

import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  verifyPasswordResetCode,
  type Auth,
  type User,
} from 'firebase/auth';

export interface FirebaseClientConfigStatus {
  configured: boolean;
  missingKeys: string[];
}

export function getLandWatchFirebaseConfig() {
  const config = {
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim() || '',
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim() || '',
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim() || '',
    storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim() || '',
    messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim() || '',
  };
  return config;
}

export function getLandWatchFirebaseClientStatus(): FirebaseClientConfigStatus {
  const cfg = getLandWatchFirebaseConfig();
  const required: Array<[string, string]> = [
    ['NEXT_PUBLIC_FIREBASE_API_KEY', cfg.apiKey],
    ['NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN', cfg.authDomain],
    ['NEXT_PUBLIC_FIREBASE_PROJECT_ID', cfg.projectId],
    ['NEXT_PUBLIC_FIREBASE_APP_ID', cfg.appId],
  ];
  const missingKeys = required.filter(([, val]) => !val).map(([k]) => k);
  return { configured: missingKeys.length === 0, missingKeys };
}

function getLandWatchFirebaseApp(): FirebaseApp {
  const status = getLandWatchFirebaseClientStatus();
  if (!status.configured) {
    throw new Error(`Firebase client configuration incomplete (${status.missingKeys.join(', ')}).`);
  }
  const existing = getApps().find((a) => a.name === 'orbinex-landwatch');
  if (existing) return existing;
  return initializeApp(getLandWatchFirebaseConfig(), 'orbinex-landwatch');
}

export function getLandWatchFirebaseAuth(): Auth {
  return getAuth(getLandWatchFirebaseApp());
}

export function mapFirebaseAuthError(err: unknown): string {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code) : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password. Please check your credentials and try again.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Try signing in or resetting your password.';
    case 'auth/weak-password':
      return 'Password is too weak. Choose at least 8 characters with letters and numbers.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/popup-closed-by-user':
      return 'Google sign-in popup was closed before completing.';
    case 'auth/popup-blocked':
      return 'Popup was blocked by your browser. Please allow popups for this site and try again.';
    case 'auth/too-many-requests':
      return 'Too many attempts detected. Please wait a few minutes before retrying.';
    case 'auth/expired-action-code':
    case 'auth/invalid-action-code':
      return 'This password reset link or code has expired or is invalid. Request a new reset email.';
    default:
      return err instanceof Error ? err.message : 'Firebase authentication failed.';
  }
}

export async function signInLandWatchWithGoogle(): Promise<{ user: User; idToken: string }> {
  const auth = getLandWatchFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  const idToken = await cred.user.getIdToken(true);
  return { user: cred.user, idToken };
}

export async function registerLandWatchWithFirebaseEmail(
  displayName: string,
  email: string,
  password: string,
): Promise<{ user: User; idToken: string; verificationSent: boolean }> {
  const auth = getLandWatchFirebaseAuth();
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  if (displayName.trim()) {
    await updateProfile(cred.user, { displayName: displayName.trim().slice(0, 80) });
  }
  let verificationSent = false;
  try {
    await sendEmailVerification(cred.user);
    verificationSent = true;
  } catch {
    verificationSent = false;
  }
  const idToken = await cred.user.getIdToken(true);
  return { user: cred.user, idToken, verificationSent };
}

export async function signInLandWatchWithFirebaseEmail(
  email: string,
  password: string,
): Promise<{ user: User; idToken: string }> {
  const auth = getLandWatchFirebaseAuth();
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  const idToken = await cred.user.getIdToken(true);
  return { user: cred.user, idToken };
}

export async function sendLandWatchPasswordReset(email: string): Promise<void> {
  const auth = getLandWatchFirebaseAuth();
  await sendPasswordResetEmail(auth, email.trim());
}

export async function verifyAndConfirmLandWatchPasswordReset(oobCode: string, newPassword: string): Promise<string> {
  const auth = getLandWatchFirebaseAuth();
  const email = await verifyPasswordResetCode(auth, oobCode.trim());
  await confirmPasswordReset(auth, oobCode.trim(), newPassword);
  return email;
}

export async function resendLandWatchEmailVerification(): Promise<void> {
  const auth = getLandWatchFirebaseAuth();
  if (!auth.currentUser) {
    throw new Error('No active Firebase LandWatch user session.');
  }
  await sendEmailVerification(auth.currentUser);
}

export async function signOutLandWatchFirebase(): Promise<void> {
  if (!getLandWatchFirebaseClientStatus().configured) return;
  try {
    const auth = getLandWatchFirebaseAuth();
    await signOut(auth);
  } catch {
    // Ignore client sign-out error if app wasn't initialized
  }
}

export function subscribeLandWatchFirebaseAuth(cb: (user: User | null) => void): () => void {
  if (!getLandWatchFirebaseClientStatus().configured) return () => {};
  try {
    return onAuthStateChanged(getLandWatchFirebaseAuth(), cb);
  } catch {
    return () => {};
  }
}
