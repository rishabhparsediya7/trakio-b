import { Router } from "express"
import {
  getHistory,
  getUserKeys,
  uploadKeys,
  uploadPassphrase,
} from "./controller"
import { saveRecoveryBackup } from "./recovery"
import authenticateJWT from "../../middlewares/authenticate"

const router = Router()

router.use(authenticateJWT)

// Keys for end-to-end encryption. Messages themselves go over the socket.
router.post("/upload-key", uploadKeys)
router.post("/upload-passphrase", uploadPassphrase)
router.get("/get-user-keys/:userId", getUserKeys)
router.post("/recovery-backup", saveRecoveryBackup)
router.get("/history", getHistory)

export default router
