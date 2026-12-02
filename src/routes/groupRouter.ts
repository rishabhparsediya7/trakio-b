import express from "express"
import {
  addMembers,
  createGroup,
  deleteGroup,
  exportGroup,
  getGroupDetails,
  getGroupList,
  getGroupMessages,
  removeMembers,
  updateGroup,
} from "../controllers/groupController"
import authenticateJWT from "../middlewares/authenticate"

const groupRouter = express.Router()

groupRouter.use(authenticateJWT)

groupRouter.get("/list", getGroupList)
groupRouter.get("/details/:id", getGroupDetails)
groupRouter.post("/create", createGroup)
groupRouter.post("/update", updateGroup)
groupRouter.post("/addMembers", addMembers)
groupRouter.post("/removeMembers", removeMembers)
groupRouter.post("/deleteGroup", deleteGroup)
groupRouter.get("/:id/messages", getGroupMessages)
groupRouter.get("/:id/export", exportGroup)

export default groupRouter
