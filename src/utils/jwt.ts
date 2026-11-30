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

const SIGNUP_PURPOSE = "signup"

/** Details held by the person signing up until they prove they own the email. */
export interface PendingSignup {
  email: string
  firstName: string
  lastName: string
  passwordHash: string
}

// Carries no userId, so it can never pass as an access token.
export const signSignupToken = (signup: PendingSignup) =>
  jwt.sign({ ...signup, purpose: SIGNUP_PURPOSE }, JWT_SECRET, {
    expiresIn: "1h",
  })

/** Returns null if the token is invalid, expired or not a signup token. */
export const verifySignupToken = (token: unknown): PendingSignup | null => {
  try {
    const decoded = jwt.verify(String(token ?? ""), JWT_SECRET) as any
    if (decoded?.purpose !== SIGNUP_PURPOSE) return null
    const { email, firstName, lastName, passwordHash } = decoded
    return { email, firstName, lastName, passwordHash }
  } catch {
    return null
  }
}
