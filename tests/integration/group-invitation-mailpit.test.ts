import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { createServer } from "node:http"
import test from "node:test"
import express from "express"
import { waitForMail } from "../helpers/mailpit"
import { testDatabase } from "../helpers/testDatabase"
import { testHttpServer } from "../helpers/testHttpServer"

test("creating a group and adding a member deliver invitations to Mailpit", async (t) => {
  const { db, schema, cleanup } = await testDatabase(t)
  const { default: groupRouter } = await import("../../src/routes/groupRouter")
  const { default: usersRouter } = await import("../../src/routes/usersRouter")
  const { initSocket, getIO } = await import("../../src/socket")
  const { signAccessToken } = await import("../../src/utils/jwt")
  const app = express()
  app.use(express.json())
  app.use("/api/group", groupRouter)
  app.use("/api/users", usersRouter)
  const server = createServer(app)
  const api = await testHttpServer(server, cleanup)
  initSocket(server)
  cleanup.push(() => getIO().close())

  const [owner] = await db
    .insert(schema.users)
    .values({
      firstName: "Rahul",
      lastName: "Test",
      email: "owner@example.invalid",
      passwordHash: "disabled",
      isEmailVerified: true,
    })
    .returning({ id: schema.users.id })
  const token = signAccessToken(owner.id, 300)
  const groupName = "Goa & Friends"
  const createdEmail = `created-${randomUUID()}@example.invalid`
  const addedEmail = `added-${randomUUID()}@example.invalid`
  const resolve = (email: string) =>
    api.post<{ data: { id: string; isPlaceholder: boolean } }>(
      "/api/users/resolve-contact",
      { email },
      token
    )

  const { data: first } = await resolve(createdEmail)
  assert.equal(first.isPlaceholder, true)
  const { data: group } = await api.post<{ data: { id: string } }>(
    "/api/group/create",
    { name: groupName, members: [first.id] },
    token
  )
  const firstInvite = await waitForMail(createdEmail)

  const { data: second } = await resolve(addedEmail)
  assert.equal(second.isPlaceholder, true)
  await api.post(
    "/api/group/addMembers",
    {
      groupId: group.id,
      members: [second.id],
    },
    token
  )
  const secondInvite = await waitForMail(addedEmail)

  for (const [email, invitation] of [
    [createdEmail, firstInvite],
    [addedEmail, secondInvite],
  ] as const) {
    assert.deepEqual(
      invitation.To.map(({ Address }) => Address),
      [email]
    )
    assert.equal(invitation.From.Address, "mail@trakio.test")
    assert.equal(
      invitation.Subject,
      `Rahul Test added you to ${groupName} on Trakio`
    )
    assert.match(invitation.Text, /sign up.*with this email address/i)
    assert.ok(invitation.HTML.includes('href="https://trakio.example.invalid"'))
  }
})
