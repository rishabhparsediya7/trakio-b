import express, { RequestHandler } from "express"
import multer from "multer"
import {
  deleteAccount,
  getProfile,
  resolveContact,
  searchUsers,
  updateProfile,
  uploadProfilePic,
  removeProfilePic,
} from "../controllers/usersController"
import authenticateJWT from "../middlewares/authenticate"

const userRouter = express.Router()
const upload = multer({ dest: "uploads/" })

userRouter.use(authenticateJWT)

userRouter.get("/me", getProfile)
userRouter.delete("/me", deleteAccount)
userRouter.put("/update-profile", updateProfile)
userRouter.post(
  "/upload-profile-pic",
  // Cast to fix type mismatch between multer and express types
  upload.single("image") as unknown as RequestHandler,
  uploadProfilePic
)
userRouter.delete("/profile-photo", removeProfilePic)
userRouter.get("/search", searchUsers)
userRouter.post("/resolve-contact", resolveContact)

export default userRouter
