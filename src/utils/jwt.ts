import jwt from "jsonwebtoken"
import dotenv from "dotenv"

dotenv.config()

const secret = process.env.JWT_SECRET
if (!secret) {
  // Never fall back to a default: anyone could forge tokens with a known secret.
  throw new Error("JWT_SECRET is not set")
}
const JWT_SECRET: string = secret

export const signAccessToken = (userId: string, expiresInSeconds: number) =>
  jwt.sign({ userId }, JWT_SECRET, { expiresIn: expiresInSeconds })

/** Returns the token's userId. Throws if the token is invalid or expired. */
export const verifyAccessToken = (token: string): string => {
  const decoded = jwt.verify(token, JWT_SECRET) as jwt.JwtPayload
  if (typeof decoded?.userId !== "string") {
    throw new jwt.JsonWebTokenError("Token has no userId")
  }
  return decoded.userId
}
