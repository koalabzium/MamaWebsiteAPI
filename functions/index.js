require("dotenv").config();
const functions = require("firebase-functions/v1");
const { initializeApp } = require("firebase-admin/app");

// No explicit credential/project here on purpose: Cloud Functions injects
// Application Default Credentials + project context automatically at deploy
// time, so the same source deploys correctly to whichever project it's
// targeted at (prod `mamusialibrary` or `staging` mamusialibrary-staging)
// with no per-project branching. For local emulator/shell use, set
// GOOGLE_APPLICATION_CREDENTIALS in functions/.env.local (gitignored,
// emulator-only, never deployed) instead.
initializeApp();

// Required after initializeApp(): the services grab their Firestore handle
// at require time.
const app = require("./app");

exports.appEurope = functions.region('europe-west1').https.onRequest(app);
