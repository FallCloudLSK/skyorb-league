/**
 * Firebase for the playtest: anonymous sign-in and Firestore writes.
 * Loaded lazily so the game starts even if Firebase is slow or blocked.
 * The web config is public by design; access is controlled by firestore.rules (and App Check).
 */
import type { FirebaseApp } from 'firebase/app';
import type { Firestore } from 'firebase/firestore';

export const firebaseConfig = {
  apiKey: 'AIzaSyCB8MIoczwSNXv02ryUIeSK8mjbNXj_Bcc',
  authDomain: 'skyorb.firebaseapp.com',
  projectId: 'skyorb',
  storageBucket: 'skyorb.firebasestorage.app',
  messagingSenderId: '648072315459',
  appId: '1:648072315459:web:d909ec7e2929c4caaf8af6',
  measurementId: 'G-HLMGV3N8HZ',
};

/** reCAPTCHA Enterprise site key for App Check. Empty = App Check off. */
export const APP_CHECK_SITE_KEY = '';

interface Conn { app: FirebaseApp; db: Firestore; uid: string; }
let conn: Promise<Conn | null> | null = null;

export function connect(): Promise<Conn | null> {
  if (!conn) conn = open().catch((e) => { console.warn('[skyorb] Firebase unavailable', e); conn = null; return null; });
  return conn;
}

async function open(): Promise<Conn> {
  const { initializeApp } = await import('firebase/app');
  const app = initializeApp(firebaseConfig);
  if (APP_CHECK_SITE_KEY) {
    const { initializeAppCheck, ReCaptchaEnterpriseProvider } = await import('firebase/app-check');
    initializeAppCheck(app, { provider: new ReCaptchaEnterpriseProvider(APP_CHECK_SITE_KEY), isTokenAutoRefreshEnabled: true });
  }
  const { getAuth, signInAnonymously } = await import('firebase/auth');
  const auth = getAuth(app);
  await auth.authStateReady(); // same device keeps the same anonymous player
  const uid = auth.currentUser?.uid ?? (await signInAnonymously(auth)).user.uid;
  const { getFirestore } = await import('firebase/firestore');
  return { app, db: getFirestore(app), uid };
}

export async function put(path: string, id: string, data: Record<string, unknown>, merge = false): Promise<boolean> {
  const c = await connect();
  if (!c) return false;
  const { doc, setDoc, serverTimestamp } = await import('firebase/firestore');
  await setDoc(doc(c.db, path, id), { ...data, uid: c.uid, at: serverTimestamp() }, { merge });
  return true;
}

export async function uid(): Promise<string | null> {
  return (await connect())?.uid ?? null;
}
