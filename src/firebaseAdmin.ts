import admin from "firebase-admin"
import { fileURLToPath } from "url"
import path from "path"
import fs from "fs"
// ESM-compatible __dirname
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

// An isolated runner can provide its own service account file.
const serviceAccountPath =
  process.env.FIREBASE_SERVICE_ACCOUNT_PATH ??
  path.join(__dirname, "../serviceAccountKey.json")
const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, "utf-8"))

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
})

export default admin
