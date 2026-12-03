import { NextFunction, Request, Response } from "express"
import { verifyAccessToken } from "../utils/jwt"

const authenticateJWT = (req: Request, res: Response, next: NextFunction) => {
  const token = req.header("Authorization")?.replace("Bearer ", "")

  if (!token) {
    return res.status(401).json({
      success: false,
      message: "Access denied. No token provided.",
    })
  }

  try {
    req.userId = verifyAccessToken(token)
  } catch (err) {
    // Expired access token → 401 so the client refreshes and retries.
    if ((err as Error).name === "TokenExpiredError") {
      return res.status(401).json({
        success: false,
        code: "TOKEN_EXPIRED",
        message: "Access token expired.",
      })
    }
    // Tampered / malformed token → 403, no refresh.
    return res.status(403).json({
      success: false,
      message: "Invalid token.",
    })
  }
  next()
}

export default authenticateJWT
