import {
  readPin,
  setPin,
  clearPin,
  requireFriend,
} from "./directMessageActions"
import { handle, HttpError } from "../../utils/http"
import { emitDirectPin } from "../../socket"
import { isUuid } from "../../utils/access"

function peer(value: string) {
  if (!isUuid(value)) throw new HttpError(400, "Invalid friend")
  return value.toLowerCase()
}

export const getDirectPin = handle(async (req) => {
  const friendId = peer(req.params.friendId)
  await requireFriend(req.userId, friendId)
  return readPin(req.userId, friendId)
})

export const putDirectPin = handle(async (req) => {
  const friendId = peer(req.params.friendId)
  const messageId = Number(req.body?.messageId)
  await setPin(req.userId, friendId, messageId)
  const pin = await readPin(req.userId, friendId)
  emitDirectPin(req.userId, friendId, pin)
  return pin
})

export const deleteDirectPin = handle(async (req) => {
  const friendId = peer(req.params.friendId)
  await clearPin(req.userId, friendId)
  emitDirectPin(req.userId, friendId, null)
  return null
})
