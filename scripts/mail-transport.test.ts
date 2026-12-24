import assert from "node:assert/strict"
import test from "node:test"
import nodemailer, { type SendMailOptions } from "nodemailer"
import { sendGroupInviteEmail, sendSignupEmail } from "../src/utils/sendMail"

test("development captures mail over SMTP and production uses Gmail", async (t) => {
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
  process.env.TRANSPORT_EMAIL = "sender@example.invalid"
  process.env.TRANSPORT_PASSWORD = "test-password"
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

  delete process.env.MAIL_TRANSPORT
  await sendGroupInviteEmail(invite)
  const gmail = {
    service: "Gmail",
    auth: { user: "sender@example.invalid", pass: "test-password" },
  }
  assert.deepEqual(options[2], gmail)
  assert.equal(messages[2].from, "Trakio <sender@example.invalid>")

  process.env.MAIL_TRANSPORT = "gmail"
  await sendGroupInviteEmail(invite)
  assert.deepEqual(options[3], gmail)

  process.env.MAIL_TRANSPORT = "invalid"
  await assert.rejects(sendGroupInviteEmail(invite), /MAIL_TRANSPORT/)
  delete process.env.TRANSPORT_PASSWORD
  process.env.MAIL_TRANSPORT = "gmail"
  await assert.rejects(sendGroupInviteEmail(invite), /Gmail requires/)
  assert.equal(options.length, 4)
})
