import express from "express"
import {
  getFeed,
  getUnreadCount,
  markSeen,
} from "../controllers/activityController"
import authenticateJWT from "../middlewares/authenticate"

const activityRouter = express.Router()

activityRouter.use(authenticateJWT)

activityRouter.get("/", getFeed)
activityRouter.get("/unread", getUnreadCount)
activityRouter.post("/seen", markSeen)

export default activityRouter
