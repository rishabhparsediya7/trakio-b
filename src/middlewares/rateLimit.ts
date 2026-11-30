import { NextFunction, Request, Response } from "express"

/**
 * Small in-memory limiter keyed by the email in the request body. It caps OTP
 * guessing and OTP email floods. Counts are per process and reset on restart;
 * move to a shared store if the API runs on more than one instance.
 */
export const limitByEmail = (max: number, windowMs: number) => {
  const hits = new Map<string, { count: number; resetAt: number }>()

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now()
    if (hits.size > 10000) {
      for (const [key, hit] of hits) if (hit.resetAt <= now) hits.delete(key)
    }

    const email = String(req.body?.email ?? "")
      .trim()
      .toLowerCase()
    const hit = hits.get(email)
    if (!hit || hit.resetAt <= now) {
      hits.set(email, { count: 1, resetAt: now + windowMs })
      return next()
    }
    hit.count += 1
    if (hit.count > max) {
      return res.status(429).json({
        success: false,
        message: "Too many attempts. Please try again later.",
      })
    }
    next()
  }
}
