import express from "express"
import {
  getFriends,
  getRequests,
  respondToRequest,
  sendRequest,
} from "../controllers/friendController"
import authenticateJWT from "../middlewares/authenticate"

const friendRouter = express.Router()

friendRouter.use(authenticateJWT)

// People with their balances, plus the overall balance for the home screen
friendRouter.get("/", getFriends)
friendRouter.get("/requests", getRequests)
friendRouter.post("/request", sendRequest)
friendRouter.post("/respond", respondToRequest)

export default friendRouter
