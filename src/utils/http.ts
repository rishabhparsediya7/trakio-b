import { NextFunction, Request, Response } from "express"
import { ValidationChain, validationResult } from "express-validator"
import { logError } from "./error"

/** An error that is safe to show to the person using the app. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
  }
}

/**
 * Wraps a route: whatever it returns becomes `{ success: true, data }`, an
 * HttpError becomes its own status and message, and anything else is logged and
 * answered with a plain 500 so internals never reach the client.
 */
export const handle =
  (route: (req: Request, res: Response) => Promise<unknown>, status = 200) =>
  async (req: Request, res: Response) => {
    try {
      const data = await route(req, res)
      if (!res.headersSent) {
        res.status(status).json({ success: true, data: data ?? null })
      }
    } catch (error) {
      if (error instanceof HttpError) {
        return res
          .status(error.status)
          .json({ success: false, message: error.message })
      }
      logError(`${req.method} ${req.baseUrl}${req.path} failed`, error)
      if (!res.headersSent) {
        res.status(500).json({ success: false, message: "Something went wrong" })
      }
    }
  }

/** Runs validation rules and answers 400 with the first problem. */
export const validate = (rules: ValidationChain[]) => [
  ...rules,
  (req: Request, res: Response, next: NextFunction) => {
    const errors = validationResult(req)
    if (errors.isEmpty()) return next()
    res.status(400).json({ success: false, message: errors.array()[0].msg })
  },
]

/** Reads ?page and ?limit, with sane bounds. */
export const paging = (req: Request, defaultLimit = 20) => {
  const page = Math.max(1, parseInt(String(req.query.page)) || 1)
  const limit = Math.min(
    100,
    Math.max(1, parseInt(String(req.query.limit)) || defaultLimit)
  )
  return { page, limit, offset: (page - 1) * limit }
}
