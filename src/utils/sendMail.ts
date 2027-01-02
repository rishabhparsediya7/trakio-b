import nodemailer from "nodemailer"
import pug from "pug"
import { convert } from "html-to-text"
import { fileURLToPath } from "url"
import path from "path"
import { logError } from "./error"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const templateDir = path.join(__dirname, "..", "notifications", "templates")

function renderTemplate(templateName: string, data: Record<string, unknown>) {
  return pug.renderFile(path.join(templateDir, templateName), data)
}

export async function sendNotificationEmail({
  email,
  title,
  body,
  idempotencyKey,
}: {
  email: string
  title: string
  body: string
  idempotencyKey?: string
}) {
  const html = renderTemplate("notification.pug", { title, body })
  return sendEmail(
    {
      to: email,
      subject: title,
      text: convert(html),
      html,
    },
    idempotencyKey
  )
}

async function sendEmail(
  mail: { to: string; subject: string; text: string; html: string },
  idempotencyKey?: string
) {
  const mode =
    process.env.MAIL_TRANSPORT ??
    (process.env.NODE_ENV === "production" ? "resend" : "smtp")

  if (mode === "smtp") {
    const port = Number(process.env.SMTP_PORT || 1025)
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("SMTP_PORT must be an integer between 1 and 65535")
    }
    const transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST || "127.0.0.1",
      port,
      secure: false,
    })
    return transporter.sendMail({ ...mail, from: "Trakio <mail@trakio.test>" })
  }

  if (mode !== "resend") {
    throw new Error("MAIL_TRANSPORT must be smtp or resend")
  }

  const { RESEND_API_KEY: apiKey, RESEND_FROM_EMAIL: from } = process.env
  if (!apiKey?.trim() || !from?.trim()) {
    throw new Error("Resend requires RESEND_API_KEY and RESEND_FROM_EMAIL")
  }

  // c8 attributes the opening lines of this multi-line native fetch call to
  // the child test process even when the request itself is covered.
  /* c8 ignore next 2 */
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      ...(idempotencyKey && { "Idempotency-Key": idempotencyKey }),
    },
    body: JSON.stringify({ ...mail, from, to: [mail.to] }),
    signal: AbortSignal.timeout(15000),
  })
  if (!response.ok) {
    throw new Error(`Resend email delivery failed (HTTP ${response.status})`)
  }
  const result = (await response.json()) as { id?: string }
  if (!result.id) throw new Error("Resend returned no email ID")
  return result
}

async function sendTemplateEmail({
  email,
  subject,
  templateName,
  data,
}: {
  email: string
  subject: string
  templateName: string
  data: any
}) {
  try {
    const html = renderTemplate(templateName, data)

    return await sendEmail({
      to: email,
      subject,
      text: convert(html),
      html,
    })
  } catch (error) {
    logError(`Error sending ${templateName} email`, error)
    throw error
  }
}

export const sendSignupEmail = async ({
  email,
  otp,
}: {
  email: string
  otp: string
}) => {
  return sendTemplateEmail({
    email,
    subject: "Verify your email address",
    templateName: "signup.pug",
    data: { otp },
  })
}

export const sendForgotPasswordEmail = async ({
  email,
  otp,
}: {
  email: string
  otp: string
}) => {
  return sendTemplateEmail({
    email,
    subject: "Password Reset Request",
    templateName: "forgotPassword.pug",
    data: { otp },
  })
}

export const sendDeleteAccountEmail = ({
  email,
  otp,
}: {
  email: string
  otp: string
}) => {
  const html = renderTemplate("deleteAccount.pug", { otp })
  return sendEmail({
    to: email,
    subject: "Your code to delete your Trakio account",
    text: convert(html),
    html,
  })
}

/** A short message with one button. Pug escapes user-provided values. */
const sendNoteEmail = async (mail: {
  email: string
  subject: string
  heading: string
  lines: string[]
  appUrl: string
}) => {
  const html = renderTemplate("note.pug", mail)
  return sendEmail({
    to: mail.email,
    subject: mail.subject,
    text: convert(html),
    html,
  })
}

export const sendGroupInviteEmail = ({
  email,
  inviterName,
  groupName,
  appUrl,
}: {
  email: string
  inviterName: string
  groupName: string
  appUrl: string
}) =>
  sendNoteEmail({
    email,
    appUrl,
    subject: `${inviterName} added you to ${groupName} on Trakio`,
    heading: `${inviterName} added you to ${groupName}`,
    lines: [
      "Sign up for Trakio with this email address to find the group in your Groups tab.",
    ],
  })

export const sendSplitInviteEmail = ({
  email,
  inviterName,
  description,
  appUrl,
}: {
  email: string
  inviterName: string
  description: string
  appUrl: string
}) =>
  sendNoteEmail({
    email,
    appUrl,
    subject: `${inviterName} added you to a split on Trakio`,
    heading: `${inviterName} added you to a shared expense on Trakio`,
    lines: [
      `"${description}"`,
      "Trakio is where friends split bills and settle up. Download the app to see what you owe and settle when you're ready.",
    ],
  })

export const sendReminderEmail = ({
  email,
  fromName,
  amount,
  appUrl,
}: {
  email: string
  fromName: string
  amount: string
  appUrl: string
}) =>
  sendNoteEmail({
    email,
    appUrl,
    subject: `Reminder: you owe ${fromName} ${amount}`,
    heading: `You owe ${fromName} ${amount}`,
    lines: ["Open Trakio to see the details and settle up."],
  })

export const sendFriendInviteEmail = ({
  email,
  inviterName,
  appUrl,
}: {
  email: string
  inviterName: string
  appUrl: string
}) =>
  sendNoteEmail({
    email,
    appUrl,
    subject: `${inviterName} invited you to Trakio`,
    heading: `${inviterName} wants to split expenses with you`,
    lines: [
      "Trakio is where friends split bills and settle up.",
      `Sign up with this email to review your invitation and any previous expenses from ${inviterName}. Accept once to become friends and start sharing expenses.`,
    ],
  })
