import { settingsRouter } from "../notifications/settingsRouter"
import { Router } from "express"
import authenticateJWT from "../middlewares/authenticate"
import { db } from "../db"
import { users } from "../db/schema"
import { eq } from "drizzle-orm"
import { handle, HttpError } from "../utils/http"
import {
  registerToken,
  unregisterToken,
  getNotifications,
  markAsRead,
  markAllAsRead,
} from "../controllers/notificationController"

const router = Router()

router.use(authenticateJWT)
router.use(settingsRouter)

const preferenceColumns = {
  in_app: users.notificationInApp,
  push: users.notificationPush,
  email: users.notificationEmail,
}
router.get(
  "/preferences",
  handle(async (req) => {
    const [preferences] = await db
      .select(preferenceColumns)
      .from(users)
      .where(eq(users.id, req.userId))
    if (!preferences) throw new HttpError(404, "User not found")
    return preferences
  })
)
router.patch(
  "/preferences",
  handle(async (req) => {
    const body = req.body
    if (
      !body ||
      Array.isArray(body) ||
      typeof body !== "object" ||
      !Object.keys(body).length ||
      Object.entries(body).some(
        ([key, value]) =>
          !Object.prototype.hasOwnProperty.call(preferenceColumns, key) ||
          typeof value !== "boolean"
      )
    ) {
      throw new HttpError(
        400,
        "Provide boolean in_app, push, or email preferences"
      )
    }
    const [preferences] = await db
      .update(users)
      .set({
        ...(body.in_app !== undefined && { notificationInApp: body.in_app }),
        ...(body.push !== undefined && { notificationPush: body.push }),
        ...(body.email !== undefined && { notificationEmail: body.email }),
      })
      .where(eq(users.id, req.userId))
      .returning(preferenceColumns)
    if (!preferences) throw new HttpError(404, "User not found")
    return preferences
  })
)

// FCM Token management
router.post("/register-token", registerToken)
router.post("/unregister-token", unregisterToken)

// In-app notification inbox
router.get("/me", getNotifications)
router.patch("/me/read-all", markAllAsRead)
router.patch("/:notificationId/read", markAsRead)

export default router
