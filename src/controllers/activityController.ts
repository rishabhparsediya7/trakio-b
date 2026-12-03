import { query } from "express-validator"
import ActivityService from "../services/activityService"
import { handle, paging, validate } from "../utils/http"

export const getFeed = [
  ...validate([query("groupId").optional().isUUID().withMessage("Invalid group")]),
  handle((req) => {
    const { limit, offset } = paging(req)
    const groupId = req.query.groupId as string | undefined
    return ActivityService.getFeed(req.userId, { groupId, limit, offset })
  }),
]

export const getUnreadCount = handle((req) =>
  ActivityService.getUnreadCount(req.userId)
)

export const markSeen = handle((req) => ActivityService.markSeen(req.userId))
