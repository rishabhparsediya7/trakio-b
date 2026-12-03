import { body } from "express-validator"
import FriendService from "../services/friendService"
import { handle, validate } from "../utils/http"

const friendId = body("friendId").isUUID().withMessage("Invalid friend")

export const getFriends = handle((req) => FriendService.list(req.userId))

export const getRequests = handle((req) => FriendService.requests(req.userId))

export const sendRequest = [
  ...validate([friendId]),
  handle((req) => FriendService.request(req.userId, req.body.friendId)),
]

export const respondToRequest = [
  ...validate([
    friendId,
    body("action")
      .isIn(["accept", "reject"])
      .withMessage("Action must be accept or reject"),
  ]),
  handle((req) =>
    FriendService.respond(req.userId, req.body.friendId, req.body.action)
  ),
]
