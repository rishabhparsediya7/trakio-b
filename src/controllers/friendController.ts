import { body, param } from "express-validator"
import FriendService from "../services/friendService"
import { handle, validate } from "../utils/http"

const friendId = body("friendId").isUUID().withMessage("Invalid friend")

export const getRelationship = [
  ...validate([param("id").isUUID()]),
  handle((req) => FriendService.relationship(req.userId, req.params.id)),
]
export const getBlocked = handle((req) => FriendService.blocked(req.userId))
export const unfriend = [
  ...validate([friendId]),
  handle((req) => FriendService.unfriend(req.userId, req.body.friendId)),
]
export const block = [
  ...validate([friendId]),
  handle((req) => FriendService.block(req.userId, req.body.friendId)),
]
export const unblock = [
  ...validate([friendId]),
  handle((req) => FriendService.unblock(req.userId, req.body.friendId)),
]

export const getFriends = handle((req) => FriendService.list(req.userId))

export const getRequests = handle((req) => FriendService.requests(req.userId))

export const getSuggestions = handle((req) =>
  FriendService.suggestions(req.userId)
)

export const sendRequest = [
  ...validate([friendId]),
  handle(async (req) => ({
    result: await FriendService.request(req.userId, req.body.friendId),
  })),
]

export const cancelRequest = [
  ...validate([friendId]),
  handle((req) => FriendService.cancel(req.userId, req.body.friendId)),
]

export const inviteByEmail = [
  ...validate([
    body("email").isEmail().withMessage("Enter a valid email"),
    body("name").optional().isString().isLength({ max: 100 }),
  ]),
  handle((req) =>
    FriendService.invite(req.userId, {
      email: req.body.email,
      name: req.body.name,
    })
  ),
]

export const respondToRequest = [
  ...validate([
    friendId,
    body("reviewToken").optional().isString().isLength({ min: 64, max: 64 }),
    body("action")
      .isIn(["accept", "reject"])
      .withMessage("Action must be accept or reject"),
  ]),
  handle((req) =>
    FriendService.respond(
      req.userId,
      req.body.friendId,
      req.body.action,
      req.body.reviewToken
    )
  ),
]
