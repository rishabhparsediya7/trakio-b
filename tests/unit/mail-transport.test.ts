import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import test from "node:test"
import nodemailer, { type SendMailOptions } from "nodemailer"
import {
  sendDeleteAccountEmail,
  sendForgotPasswordEmail,
  sendFriendInviteEmail,
  sendGroupInviteEmail,
  sendNotificationEmail,
  sendReminderEmail,
  sendSignupEmail,
  sendSplitInviteEmail,
} from "../../src/utils/sendMail"

test("development captures mail over SMTP and production uses Resend", async (t) => {
  const options: unknown[] = []
  const messages: SendMailOptions[] = []
  t.mock.method(nodemailer, "createTransport", (config: unknown) => {
    options.push(config)
    return {
      async sendMail(mail: SendMailOptions) {
        messages.push(mail)
      },
    }
  })

  process.env.NODE_ENV = "development"
  delete process.env.MAIL_TRANSPORT
  delete process.env.SMTP_HOST
  delete process.env.SMTP_PORT
  process.env.RESEND_FROM_EMAIL = "Trakio <sender@example.invalid>"
  const mailPassword = randomUUID()
  process.env.RESEND_API_KEY = mailPassword
  await sendSignupEmail({ email: "recipient@example.invalid", otp: "123456" })
  assert.deepEqual(options[0], {
    host: "127.0.0.1",
    port: 1025,
    secure: false,
  })
  assert.equal(messages[0].from, "Trakio <mail@trakio.test>")
  assert.match(String(messages[0].text), /123456/)

  process.env.NODE_ENV = "production"
  process.env.MAIL_TRANSPORT = "smtp"
  process.env.SMTP_HOST = "mailpit"
  const invite = {
    email: "invitee@example.invalid",
    inviterName: "Rishabh",
    groupName: "Goa Trip",
    appUrl: "https://trakio.app",
  }
  await sendGroupInviteEmail(invite)
  assert.deepEqual(options[1], { host: "mailpit", port: 1025, secure: false })

  process.env.SMTP_PORT = "2525"
  await sendGroupInviteEmail(invite)
  assert.deepEqual(options[2], { host: "mailpit", port: 2525, secure: false })
  process.env.SMTP_PORT = "not-a-port"
  await assert.rejects(sendGroupInviteEmail(invite), /SMTP_PORT/)
  delete process.env.SMTP_PORT

  delete process.env.MAIL_TRANSPORT
  let status = 200
  let responseBody: object = { id: "test-email" }
  const requests: RequestInit[] = []
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.resend.com/emails")
    requests.push(init)
    return new Response(JSON.stringify(responseBody), { status })
  })
  await sendGroupInviteEmail(invite)
  const payload = JSON.parse(String(requests[0].body))
  assert.equal(payload.from, "Trakio <sender@example.invalid>")
  assert.deepEqual(payload.to, [invite.email])
  assert.ok(payload.html)
  assert.ok(payload.text)
  assert.equal(
    (requests[0].headers as Record<string, string>).Authorization,
    `Bearer ${mailPassword}`
  )

  process.env.MAIL_TRANSPORT = "resend"
  await sendNotificationEmail({
    email: invite.email,
    title: "Reminder",
    body: "Fixture",
    idempotencyKey: "delivery-1",
  })
  assert.equal(
    (requests[1].headers as Record<string, string>)["Idempotency-Key"],
    "delivery-1"
  )
  await sendGroupInviteEmail(invite)
  status = 429
  await assert.rejects(sendGroupInviteEmail(invite), /HTTP 429/)
  status = 200
  responseBody = {}
  await assert.rejects(sendGroupInviteEmail(invite), /no email ID/)

  process.env.MAIL_TRANSPORT = "invalid"
  await assert.rejects(sendGroupInviteEmail(invite), /MAIL_TRANSPORT/)
  delete process.env.RESEND_API_KEY
  process.env.MAIL_TRANSPORT = "resend"
  await assert.rejects(sendGroupInviteEmail(invite), /Resend requires/)
  assert.equal(options.length, 3)
})

test("every email renders escaped HTML and a plain text body", async (t) => {
  process.env.MAIL_TRANSPORT = "smtp"
  const sent: SendMailOptions[] = []
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail: async (mail: SendMailOptions) => {
      sent.push(mail)
    },
  }))
  const email = "recipient@example.invalid"
  const appUrl = "https://trakio.app/?q=%22x%22"
  await sendSignupEmail({ email, otp: "123456" })
  await sendForgotPasswordEmail({ email, otp: "234567" })
  await sendDeleteAccountEmail({ email, otp: "345678" })
  await sendGroupInviteEmail({
    email,
    inviterName: "<Rishabh>",
    groupName: "Trip",
    appUrl,
  })
  await sendSplitInviteEmail({
    email,
    inviterName: "<Rishabh>",
    description: "<Lunch>",
    appUrl,
  })
  await sendReminderEmail({
    email,
    fromName: "<Rishabh>",
    amount: "₹50",
    appUrl,
  })
  await sendFriendInviteEmail({ email, inviterName: "<Rishabh>", appUrl })
  await sendNotificationEmail({
    email,
    title: "<Alert>",
    body: "<Something happened>",
  })
  assert.equal(sent.length, 8)
  for (const mail of sent) {
    assert.ok(String(mail.html).includes("<html"))
    assert.ok(String(mail.text).trim())
    assert.equal(mail.to, email)
  }
  assert.match(String(sent[3].html), /&lt;Rishabh&gt;/)
  assert.doesNotMatch(String(sent[3].html), /<Rishabh>/)
  assert.match(String(sent[7].html), /&lt;Something happened&gt;/)
  assert.doesNotMatch(String(sent[7].html), /<Something happened>/)
})
