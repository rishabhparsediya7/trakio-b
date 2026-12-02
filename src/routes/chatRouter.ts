import { Router } from "express"
import {
  getHistory,
  getUserKeys,
  uploadKeys,
  uploadPassphrase,
} from "../controllers/chatController"
import authenticateJWT from "../middlewares/authenticate"

const router = Router()

router.use(authenticateJWT)

// Keys for end-to-end encryption. Messages themselves go over the socket.
router.post("/upload-key", uploadKeys)
router.post("/upload-passphrase", uploadPassphrase)
router.get("/get-user-keys/:userId", getUserKeys)
router.get("/history", getHistory)

export default router
