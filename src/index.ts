import { startDeliveryWorker } from "./notifications/worker"
import cors from "cors"
import dotenv from "dotenv"
import express from "express"
import { createServer } from "http"
import { sql } from "drizzle-orm"
import { db } from "./db"
import socketModule from "./socket" // 👈 this is your socket.ts
import usersRouter from "./routes/usersRouter"
import authRouter from "./routes/authRouter"
import groupRouter from "./routes/groupRouter"
import expenseRouter from "./routes/expenseRouter"
import chatRouter from "./features/chat/router"
import splitRouter from "./routes/splitRouter"
import friendRouter from "./routes/friendRouter"
import activityRouter from "./routes/activityRouter"
import notificationRouter from "./routes/notificationRouter"
import accountRouter from "./routes/accountRouter"
import { warmUpModel } from "./category/model"
import path from "path"
import { fileURLToPath } from "url"

dotenv.config()

const app = express()
export const httpServer = createServer(app) // 👈 use this instead of app.listen()
const PORT = process.env.PORT || 3000

// Middleware
app.use(cors())
app.use(express.json())

// Postgres sends timestamps as "2026-12-03 10:00:00.12+00", which some phones
// can't read. Every JSON reply sends them as ISO 8601 instead.
const PG_TIMESTAMP =
  /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?([+-]\d{2}(:?\d{2})?)?$/
app.set("json replacer", (_key: string, value: unknown) => {
  if (typeof value !== "string" || !PG_TIMESTAMP.test(value)) return value
  const iso = value
    .replace(" ", "T")
    .replace(/([+-]\d{2})(:?(\d{2}))?$/, (_m, h, _c, m) => `${h}:${m ?? "00"}`)
  const date = new Date(/[+-]\d{2}:\d{2}$/.test(iso) ? iso : `${iso}Z`)
  return Number.isNaN(date.getTime()) ? value : date.toISOString()
})

// Routes
app.use("/api/auth", authRouter)
app.use("/api/users", usersRouter)
app.use("/api/group", groupRouter)
app.use("/api/expense", expenseRouter)
app.use("/api/chat", chatRouter)
app.use("/api/split", splitRouter)
app.use("/api/friends", friendRouter)
app.use("/api/activity", activityRouter)
app.use("/api/notifications", notificationRouter)
app.use("/api/account", accountRouter)

// The web page Google Play links to, for deleting an account without the app.
const views = path.join(path.dirname(fileURLToPath(import.meta.url)), "views")
app.get("/delete-account", (_req, res) => {
  res.sendFile(path.join(views, "deleteAccount.html"))
})

app.get("/", async (req, res) => {
  res.status(200).json({ message: "Welcome to the Master Server" })
})

app.get("/readyz", async (_req, res) => {
  try {
    await db.execute(sql`select 1`)
    res.json({
      status: "ready",
      revision: process.env.RELEASE_REVISION ?? "local",
    })
  } catch {
    res.status(503).json({ status: "unavailable" })
  }
})

// 🔌 Initialize Socket.IO
socketModule.initSocket(httpServer)

// Start server
httpServer.listen(PORT, () => {
  console.log(`🚀 Server running at http://localhost:${PORT}`)
  httpServer.once("close", startDeliveryWorker())
  warmUpModel()
})
