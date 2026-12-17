import fs from 'fs';
import { initializeApp, getApps, getApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

function loadFirebaseProjectId(): string | undefined {
  if (process.env['FIREBASE_PROJECT_ID']) {
    return process.env['FIREBASE_PROJECT_ID'];
  }
  try {
    const configPath = new URL('../../firebase-applet-config.json', import.meta.url);
    const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as { projectId?: string };
    return parsed.projectId;
  } catch {
    return undefined;
  }
}

const adminApp = getApps().length
  ? getApp()
  : initializeApp({
      projectId: loadFirebaseProjectId(),
    });

export const adminAuth = getAuth(adminApp);
