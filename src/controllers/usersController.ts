import { body, query } from "express-validator"
import MediaService from "../services/mediaService"
import UsersService from "../services/usersService"
import { handle, HttpError, validate } from "../utils/http"

export const getProfile = handle((req) => UsersService.getProfile(req.userId))

export const updateProfile = [
  ...validate([
    body("name")
      .optional()
      .isString()
      .trim()
      .isLength({ min: 1, max: 100 })
      .withMessage("Name is required"),
    body("phoneNumber")
      .optional({ values: "null" })
      .isString()
      .isLength({ max: 15 })
      .withMessage("Phone number is invalid"),
  ]),
  handle((req) => UsersService.updateProfile(req.userId, req.body)),
]

export const uploadProfilePic = handle(async (req) => {
  if (!req.file?.path) throw new HttpError(400, "No file uploaded")
  const { key, url } = await MediaService.uploadProfilePicture(
    req.userId,
    req.file.path,
    req.file.mimetype || "image/jpeg"
  )
  await UsersService.setProfilePicture(req.userId, key)
  return { url }
})

export const removeProfilePic = handle(async (req) => {
  await UsersService.removeProfilePicture(req.userId)
  return { removed: true }
})

export const searchUsers = [
  ...validate([
    query("q")
      .isString()
      .trim()
      .isLength({ min: 1, max: 150 })
      .withMessage("Search query is required"),
  ]),
  handle((req) => UsersService.search(String(req.query.q), req.userId)),
]

export const resolveContact = [
  ...validate([
    body("email").isEmail().withMessage("Email is required to invite someone"),
    body("name").optional().isString().isLength({ max: 100 }),
    body("phone").optional().isString().isLength({ max: 15 }),
  ]),
  handle((req) => UsersService.resolveContact(req.userId, req.body)),
]

export const deleteAccount = handle((req) =>
  UsersService.deleteAccount(req.userId)
)
