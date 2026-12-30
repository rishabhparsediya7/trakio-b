import { Router } from "express"
import {
  getHistory,
  getUserKeys,
  uploadKeys,
  uploadPassphrase,
} from "./controller"
import {
  pinRegistration,
  authorizePinChange,
  savePinRecovery,
  startPinRecovery,
  finishPinRecovery,
} from "./pinRecovery"
import { getConversations } from "./conversations"
import { saveRecoveryBackup } from "./recovery"
import authenticateJWT from "../../middlewares/authenticate"
import { voiceNoteLink } from "./voiceNote"
import { getDirectPin, putDirectPin, deleteDirectPin } from "./directPin"

const router = Router()

router.use(authenticateJWT)

// Keys for end-to-end encryption. Messages themselves go over the socket.
router.post("/upload-key", uploadKeys)
router.post("/upload-passphrase", uploadPassphrase)
router.get("/get-user-keys/:userId", getUserKeys)
router.post("/recovery-backup", saveRecoveryBackup)
router.post("/pin/register", pinRegistration)
router.post("/pin/authorize", authorizePinChange)
router.post("/pin/save", savePinRecovery)
router.post("/pin/start", startPinRecovery)
router.post("/pin/finish", finishPinRecovery)
router.get("/history", getHistory)
router.get("/voice-notes/:id", voiceNoteLink)
router.get("/direct/:friendId/pin", getDirectPin)
router.put("/direct/:friendId/pin", putDirectPin)
router.delete("/direct/:friendId/pin", deleteDirectPin)
router.get("/conversations", getConversations)

export default router
