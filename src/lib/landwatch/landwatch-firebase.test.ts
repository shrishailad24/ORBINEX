import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import os from 'os';
import path from 'path';
import { POST as registerPost } from '@/app/api/customers/register/route';
import { POST as loginPost } from '@/app/api/customers/login/route';
import { POST as logoutPost } from '@/app/api/customers/logout/route';
import {
  GET as firebaseSessionGet,
  POST as firebaseSessionPost,
} from '@/app/api/customers/firebase-session/route';
import { GET as dashboardGet } from '@/app/api/customers/dashboard/route';
import { GET as propertiesGet, POST as propertiesPost } from '@/app/api/properties/route';
import { GET as propertyReportGet, POST as propertyReportPost } from '@/app/api/properties/[id]/report/route';
import {
  setFirebaseTokenVerifierForTest,
  type VerifiedFirebaseLandWatchToken,
} from './firebase-admin';
import { clearIsolatedStoreSync, findCustomerById, upsertCustomer } from './store';

function makeJsonReq(url: string, method: string, body?: unknown, headersExtra: Record<string, string> = {}): Request {
  const headers: Record<string, string> = { ...headersExtra };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return new Request(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe('ORBINEX LandWatch — Firebase Auth Isolation, Migration & Protected Reports', () => {
  const tmpStore = path.join(os.tmpdir(), `orbinex_lw_fb_${process.pid}.json`);
  const origStoreEnv = process.env.ORBINEX_LANDWATCH_STORE_PATH;
  const origAuthSecret = process.env.ORBINEX_AUTH_SECRET;
  const origMongoUri = process.env.MONGODB_URI;

  beforeEach(() => {
    process.env.ORBINEX_LANDWATCH_STORE_PATH = tmpStore;
    process.env.ORBINEX_AUTH_SECRET = 'test-orbinex-landwatch-secret-min-32-chars';
    delete process.env.MONGODB_URI;
    setFirebaseTokenVerifierForTest(null);
    clearIsolatedStoreSync();
  });

  afterEach(() => {
    setFirebaseTokenVerifierForTest(null);
    clearIsolatedStoreSync();
    if (origStoreEnv) process.env.ORBINEX_LANDWATCH_STORE_PATH = origStoreEnv;
    else delete process.env.ORBINEX_LANDWATCH_STORE_PATH;
    if (origAuthSecret) process.env.ORBINEX_AUTH_SECRET = origAuthSecret;
    else delete process.env.ORBINEX_AUTH_SECRET;
    if (origMongoUri) process.env.MONGODB_URI = origMongoUri;
    else delete process.env.MONGODB_URI;
  });

  it('fails closed with 503 when Firebase Admin credentials are not configured', async () => {
    const statusRes = await firebaseSessionGet(new Request('http://localhost:3000/api/customers/firebase-session'));
    expect(statusRes.status).toBe(200);
    const statusJson = await statusRes.json();
    expect(statusJson.firebaseClientConfigured).toBe(false);
    expect(statusJson.firebaseAdminConfigured).toBe(false);

    const postRes = await firebaseSessionPost(
      makeJsonReq('http://localhost:3000/api/customers/firebase-session', 'POST', {
        idToken: 'fake-firebase-id-token-0123456789012345',
      }),
    );
    expect(postRes.status).toBe(503);
    const postJson = await postRes.json();
    expect(postJson.code).toBe('FIREBASE_ADMIN_NOT_CONFIGURED');
  });

  it('enforces token verification, restricted default role, zero MongoDB passwords, and cross-user report isolation (mocked verifier)', async () => {
    const tokens: Record<string, VerifiedFirebaseLandWatchToken> = {
      'valid-google-token-user-a-0001': {
        uid: 'fb_uid_alice_001',
        email: 'alice.fb@example.com',
        emailVerified: true,
        displayName: 'Alice Google User',
        photoURL: 'https://lh3.googleusercontent.com/example/a.jpg',
        signInProvider: 'google.com',
      },
      'valid-email-token-user-b-0002': {
        uid: 'fb_uid_bob_002',
        email: 'bob.fb@example.com',
        emailVerified: true,
        displayName: 'Bob Email User',
        photoURL: null,
        signInProvider: 'password',
      },
    };

    setFirebaseTokenVerifierForTest(async (tok) => tokens[tok] ?? null);

    // 1. Invalid Firebase ID token must fail closed with 401
    const badRes = await firebaseSessionPost(
      makeJsonReq('http://localhost:3000/api/customers/firebase-session', 'POST', {
        idToken: 'tampered-or-expired-token-000000000',
      }),
    );
    expect(badRes.status).toBe(401);

    // 2. Client-forged userId / role=admin / tenantId are completely ignored
    const loginARes = await firebaseSessionPost(
      makeJsonReq('http://localhost:3000/api/customers/firebase-session', 'POST', {
        idToken: 'valid-google-token-user-a-0001',
        userId: 'forged_admin_id',
        role: 'admin',
        tenantId: 'ten_forged',
      }),
    );
    expect(loginARes.status).toBe(200);
    const loginA = await loginARes.json();
    expect(loginA.customer.firebaseUid).toBe('fb_uid_alice_001');
    expect(loginA.customer.role).toBe('landwatch_user');
    expect(loginA.customer.userId).not.toBe('forged_admin_id');
    expect(loginA.customer.tenantId).not.toBe('ten_forged');
    expect(loginA.customer.accountStatus).toBe('active');
    expect('passwordHash' in loginA.customer).toBe(false);
    expect('passwordSalt' in loginA.customer).toBe(false);

    // Verify persisted store record has zero password hashes
    const storedA = await findCustomerById(loginA.customer.userId);
    expect(storedA?.passwordHash).toBeUndefined();
    expect(storedA?.passwordSalt).toBeUndefined();

    // Ensure Firebase-only account cannot log in via legacy password endpoint
    const legacyLoginTry = await loginPost(
      makeJsonReq('http://localhost:3000/api/customers/login', 'POST', {
        email: 'alice.fb@example.com',
        password: 'AnyPassword123!',
      }),
    );
    expect(legacyLoginTry.status).toBe(401);

    // 3. Provision User B via Email token & test direct Bearer ID token authentication
    const loginBRes = await firebaseSessionPost(
      makeJsonReq('http://localhost:3000/api/customers/firebase-session', 'POST', {
        idToken: 'valid-email-token-user-b-0002',
      }),
    );
    expect(loginBRes.status).toBe(200);

    // User A creates a property using direct Firebase ID token Bearer header
    const createPropRes = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        {
          name: 'Devanahalli Protected Plot',
          bbox: [77.667, 13.202, 77.685, 13.22],
        },
        { Authorization: 'Bearer valid-google-token-user-a-0001' },
      ),
    );
    expect(createPropRes.status).toBe(201);
    const propJson = await createPropRes.json();
    const propId = propJson.property.propertyId;

    // Unauthenticated & User B attempts to read User A's report must fail closed (401 / 403)
    const unauthRep = await propertyReportGet(
      new Request(`http://localhost:3000/api/properties/${propId}/report`),
      { params: Promise.resolve({ id: propId }) },
    );
    expect(unauthRep.status).toBe(401);

    const crossRepGet = await propertyReportGet(
      new Request(`http://localhost:3000/api/properties/${propId}/report`, {
        headers: { Authorization: 'Bearer valid-email-token-user-b-0002' },
      }),
      { params: Promise.resolve({ id: propId }) },
    );
    expect(crossRepGet.status).toBe(403);

    const crossRepPost = await propertyReportPost(
      makeJsonReq(
        `http://localhost:3000/api/properties/${propId}/report`,
        'POST',
        {},
        { Authorization: 'Bearer valid-email-token-user-b-0002' },
      ),
      { params: Promise.resolve({ id: propId }) },
    );
    expect(crossRepPost.status).toBe(403);

    // User A can read own report JSON cleanly
    const ownRepGet = await propertyReportGet(
      new Request(`http://localhost:3000/api/properties/${propId}/report`, {
        headers: { Authorization: 'Bearer valid-google-token-user-a-0001' },
      }),
      { params: Promise.resolve({ id: propId }) },
    );
    expect(ownRepGet.status).toBe(200);

    // Invalid Bearer token rejected directly on protected endpoints
    const badBearerDash = await dashboardGet(
      new Request('http://localhost:3000/api/customers/dashboard', {
        headers: { Authorization: 'Bearer invalid-jwt-000000000000000000' },
      }),
    );
    expect(badBearerDash.status).toBe(401);

    // Disabled user blocked
    await upsertCustomer({ ...storedA!, active: false, accountStatus: 'disabled' });
    const disabledTry = await propertiesGet(
      new Request('http://localhost:3000/api/properties', {
        headers: { Authorization: 'Bearer valid-google-token-user-a-0001' },
      }),
    );
    expect(disabledTry.status).toBe(403);

    // Logout clears session cookie
    const outRes = await logoutPost();
    expect(outRes.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('safely migrates existing demo account by verified email without losing properties, and refuses linking unverified emails', async () => {
    // 1. Seed legacy demo account + parcel
    const regLegacy = await registerPost(
      makeJsonReq('http://localhost:3000/api/customers/register', 'POST', {
        email: 'demo_faculty@orbinex.test',
        password: 'DemoPassword2026!',
        displayName: 'Demo Faculty',
      }),
    );
    const legacy = await regLegacy.json();
    const origUserId = legacy.customer.userId;
    const origTenantId = legacy.customer.tenantId;

    const createLegacyProp = await propertiesPost(
      makeJsonReq(
        'http://localhost:3000/api/properties',
        'POST',
        { name: 'Devanahalli Case Study', bbox: [77.667, 13.202, 77.685, 13.22] },
        { Authorization: `Bearer ${legacy.token}` },
      ),
    );
    expect(createLegacyProp.status).toBe(201);

    // 2. Unverified Firebase token claiming same email must NOT take over existing account
    setFirebaseTokenVerifierForTest(async (tok) => {
      if (tok === 'unverified-claim-token-000001') {
        return {
          uid: 'fb_unverified_attacker',
          email: 'demo_faculty@orbinex.test',
          emailVerified: false,
          displayName: 'Unverified',
          photoURL: null,
          signInProvider: 'password',
        };
      }
      if (tok === 'verified-google-migrate-000002') {
        return {
          uid: 'fb_verified_faculty_uid',
          email: 'demo_faculty@orbinex.test',
          emailVerified: true,
          displayName: 'Demo Faculty Google',
          photoURL: 'https://lh3.googleusercontent.com/demo.png',
          signInProvider: 'google.com',
        };
      }
      return null;
    });

    const unverifiedRes = await firebaseSessionPost(
      makeJsonReq('http://localhost:3000/api/customers/firebase-session', 'POST', {
        idToken: 'unverified-claim-token-000001',
      }),
    );
    expect(unverifiedRes.status).toBe(409);
    const unverifiedJson = await unverifiedRes.json();
    expect(unverifiedJson.code).toBe('EMAIL_VERIFICATION_REQUIRED');

    // 3. Verified email login links directly onto original userId + tenantId preserving saved parcels
    const verifiedRes = await firebaseSessionPost(
      makeJsonReq('http://localhost:3000/api/customers/firebase-session', 'POST', {
        idToken: 'verified-google-migrate-000002',
      }),
    );
    const verifiedJson = await verifiedRes.json();
    expect(verifiedJson.customer.userId).toBe(origUserId);
    expect(verifiedJson.customer.tenantId).toBe(origTenantId);
    expect(verifiedJson.customer.firebaseUid).toBe('fb_verified_faculty_uid');

    const listProps = await propertiesGet(
      new Request('http://localhost:3000/api/properties', {
        headers: { Authorization: 'Bearer verified-google-migrate-000002' },
      }),
    );
    const listPropsJson = await listProps.json();
    expect(listPropsJson.properties.length).toBe(1);
    expect(listPropsJson.properties[0].name).toBe('Devanahalli Case Study');
  });
});
