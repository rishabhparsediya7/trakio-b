import assert from "node:assert/strict"
import { EventEmitter, once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import nodemailer, { type SendMailOptions } from "nodemailer"
import { testDatabase } from "../helpers/testDatabase"

test("group emails are sent only for newly added placeholders", async (t) => {
  const { db, schema, cleanup } = await testDatabase(t)
  const { initSocket, getIO } = await import("../../src/socket")
  const { default: groups } = await import("../../src/services/groupService")
  const { default: people } = await import("../../src/services/usersService")
  initSocket(createServer())
  cleanup.push(() => getIO().close())

  const sent: SendMailOptions[] = []
  const deliveries = new EventEmitter()
  const failures = t.mock.method(console, "error", () => {})
  t.mock.method(
    nodemailer,
    "createTransport",
    () =>
      ({
        async sendMail(mail: SendMailOptions) {
          sent.push(mail)
          deliveries.emit("attempt")
          if (mail.to === "unreachable@example.invalid") {
            throw new Error("Simulated SMTP failure")
          }
        },
      }) as unknown as ReturnType<typeof nodemailer.createTransport>
  )
  const waitForAttempts = async (count: number) => {
    const signal = AbortSignal.timeout(3000)
    while (sent.length < count) {
      await once(deliveries, "attempt", { signal })
    }
  }

  const [creator, member, outsider] = await db
    .insert(schema.users)
    .values(
      ["Rishabh", "Rahul", "Aman"].map((firstName) => ({
        firstName,
        lastName: "Test",
        email: firstName.toLowerCase() + "@example.invalid",
        passwordHash: "disabled",
        isEmailVerified: true,
      }))
    )
    .returning()
  const placeholder = (email: string) =>
    people.resolveContact(creator.id, { email })
  const neha = await placeholder("neha@example.invalid")
  const mira = await placeholder("mira@example.invalid")
  const cancelled = await placeholder("cancelled@example.invalid")
  assert.equal(sent.length, 0, "selecting a contact sends no group invitation")

  const group = await groups.create(creator.id, {
    name: "Goa & Friends",
    members: [member.id, neha.id, neha.id],
  })
  await waitForAttempts(1)
  assert.deepEqual(
    sent.map((mail) => mail.to),
    ["neha@example.invalid"]
  )
  assert.match(sent[0].subject!, /Rishabh Test added you to Goa & Friends/)
  assert.match(String(sent[0].text), /sign up.*with this email address/i)
  assert.match(String(sent[0].html), /Goa &amp; Friends/)
  assert.equal((await groups.details(group.id, neha.id)).leftAt, null)

  await assert.rejects(
    groups.addMembers(group.id, [cancelled.id], outsider.id),
    { status: 403 }
  )
  await Promise.all([
    groups.addMembers(group.id, [neha.id, mira.id], member.id),
    groups.addMembers(group.id, [mira.id], member.id),
  ])
  await waitForAttempts(2)
  assert.deepEqual(
    sent.map((mail) => mail.to),
    ["neha@example.invalid", "mira@example.invalid"]
  )
  assert.match(sent[1].subject!, /Rahul Test added you to Goa & Friends/)
  assert.equal((await groups.details(group.id, mira.id)).leftAt, null)

  const unreachable = await placeholder("unreachable@example.invalid")
  const another = await placeholder("another@example.invalid")
  await groups.addMembers(
    group.id,
    [mira.id, unreachable.id, another.id],
    creator.id
  )
  await waitForAttempts(4)
  assert.deepEqual(sent.map((mail) => mail.to).sort(), [
    "another@example.invalid",
    "mira@example.invalid",
    "neha@example.invalid",
    "unreachable@example.invalid",
  ])
  assert.equal((await groups.details(group.id, unreachable.id)).leftAt, null)
  assert.ok(
    failures.mock.calls.some(
      ({ arguments: args }) =>
        typeof args[0] === "string" &&
        args[0].startsWith("Group invitation email failed:")
    )
  )
})
