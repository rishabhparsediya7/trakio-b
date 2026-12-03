import express from "express"
import {
  cancelRequest,
  getFriends,
  getRequests,
  getSuggestions,
  inviteByEmail,
  respondToRequest,
  sendRequest,
} from "../controllers/friendController"
import authenticateJWT from "../middlewares/authenticate"

const friendRouter = express.Router()

friendRouter.use(authenticateJWT)

// People with their balances, plus the overall balance for the home screen
friendRouter.get("/", getFriends)
friendRouter.get("/requests", getRequests)
// People you split with or who asked you, who aren't friends yet
friendRouter.get("/suggestions", getSuggestions)
friendRouter.post("/request", sendRequest)
friendRouter.post("/cancel", cancelRequest)
friendRouter.post("/invite", inviteByEmail)
friendRouter.post("/respond", respondToRequest)

export default friendRouter
