import { Request } from "express"
import { body } from "express-validator"
import GroupChatService from "../services/groupChatService"
import GroupService from "../services/groupService"
import { isGroupCreator, isGroupMember } from "../utils/access"
import { handle, HttpError, paging, validate } from "../utils/http"

const requireMember = async (groupId: string, req: Request) => {
  if (!(await isGroupMember(groupId, req.userId))) {
    throw new HttpError(403, "Not allowed")
  }
}

const fields = [
  body("description").optional({ values: "null" }).isString(),
  body("image").optional({ values: "null" }).isString(),
  body("type").optional().isString().isLength({ max: 20 }),
  body("simplifyDebts").optional().isBoolean({ strict: true }),
]

const people = [
  body("members").isArray({ min: 1, max: 100 }).withMessage("Pick someone"),
  body("members.*").isUUID().withMessage("Invalid member"),
]

export const getGroupList = handle((req) => GroupService.list(req.userId))

export const getGroupDetails = handle(async (req) => {
  await requireMember(req.params.id, req)
  return GroupService.details(req.params.id, req.userId)
})

export const createGroup = [
  ...validate([
    body("name")
      .isString()
      .trim()
      .isLength({ min: 1, max: 100 })
      .withMessage("Group name is required"),
    body("members").optional().isArray({ max: 100 }),
    body("members.*").isUUID().withMessage("Invalid member"),
    ...fields,
  ]),
  handle((req) => GroupService.create(req.userId, req.body)),
]

export const updateGroup = [
  ...validate([
    body("name")
      .optional()
      .isString()
      .trim()
      .isLength({ min: 1, max: 100 })
      .withMessage("Group name is required"),
    ...fields,
  ]),
  handle(async (req) => {
    await requireMember(req.body.groupId, req)
    return GroupService.update(req.body.groupId, req.body)
  }),
]

export const addMembers = [
  ...validate(people),
  handle(async (req) => {
    const { groupId, members } = req.body
    await requireMember(groupId, req)
    await GroupService.addMembers(groupId, members, req.userId)
  }),
]

export const removeMembers = [
  ...validate(people),
  handle(async (req) => {
    const { groupId, members } = req.body
    // The creator can remove anyone; other members can only remove themselves.
    const onlySelf = members.every((id: string) => id === req.userId)
    const allowed = onlySelf
      ? await isGroupMember(groupId, req.userId)
      : await isGroupCreator(groupId, req.userId)
    if (!allowed) throw new HttpError(403, "Not allowed")
    await GroupService.removeMembers(groupId, members, req.userId)
  }),
]

export const deleteGroup = handle(async (req) => {
  if (!(await isGroupCreator(req.body.groupId, req.userId))) {
    throw new HttpError(403, "Not allowed")
  }
  await GroupService.remove(req.body.groupId)
})

export const getGroupMessages = handle(async (req) => {
  await requireMember(req.params.id, req)
  const { limit, offset } = paging(req, 50)
  return GroupChatService.getMessages(req.params.id, limit, offset)
})

export const exportGroup = handle(async (req, res) => {
  await requireMember(req.params.id, req)
  const csv = await GroupService.exportCsv(req.params.id, req.userId)
  res.setHeader("Content-Type", "text/csv; charset=utf-8")
  res.setHeader("Content-Disposition", "attachment; filename=group.csv")
  // The marker makes spreadsheet apps read it as UTF-8.
  res.send("﻿" + csv)
})
