import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, type Firestore } from 'firebase/firestore';

interface FirebaseAppletConfig {
  apiKey?: string;
  authDomain?: string;
  projectId?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId?: string;
  firestoreDatabaseId?: string;
}

// The local applet config is intentionally gitignored. Resolve it optionally so
// clean CI/deployment checkouts can build without a developer-local config file.
const appletConfigModules = import.meta.glob('/firebase-applet-config.json', {
  eager: true,
  import: 'default',
});
const firebaseAppletConfig = Object.values(appletConfigModules)[0] as
  | FirebaseAppletConfig
  | undefined;

const hasAppletConfig = Boolean(
  firebaseAppletConfig?.apiKey &&
    firebaseAppletConfig?.projectId &&
    firebaseAppletConfig?.appId
);

const firebaseConfig = hasAppletConfig
  ? {
      apiKey: firebaseAppletConfig?.apiKey,
      authDomain: firebaseAppletConfig?.authDomain,
      projectId: firebaseAppletConfig?.projectId,
      storageBucket: firebaseAppletConfig?.storageBucket,
      messagingSenderId: firebaseAppletConfig?.messagingSenderId,
      appId: firebaseAppletConfig?.appId,
      firestoreDatabaseId: firebaseAppletConfig?.firestoreDatabaseId,
    }
  : {
      apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() || '',
      authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || '',
      projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim() || '',
      storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || '',
      messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || '',
      appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim() || '',
      firestoreDatabaseId: '',
    };

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId
);

let app: FirebaseApp | null = null;
if (isFirebaseConfigured) {
  app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
}

export const auth: Auth | null = app ? getAuth(app) : null;
export const googleAuthProvider: GoogleAuthProvider | null = app
  ? new GoogleAuthProvider()
  : null;

export const db: Firestore | null = app
  ? firebaseConfig.firestoreDatabaseId
    ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
    : getFirestore(app)
  : null;

export async function testConnection(): Promise<void> {
  if (!db) return;
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined' && db) {
  void testConnection();
}
