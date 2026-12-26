import nodemailer from "nodemailer"
import pug from "pug"
import { convert } from "html-to-text"
import { fileURLToPath } from "url"
import path from "path"
import { escapeHtml } from "./text"
import { logError } from "./error"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

async function sendEmail(mail: nodemailer.SendMailOptions) {
  const mode =
    process.env.MAIL_TRANSPORT ??
    (process.env.NODE_ENV === "production" ? "gmail" : "smtp")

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

  if (mode !== "gmail") {
    throw new Error("MAIL_TRANSPORT must be smtp or gmail")
  }

  const { TRANSPORT_EMAIL: user, TRANSPORT_PASSWORD: pass } = process.env
  if (!user || !pass) {
    throw new Error("Gmail requires TRANSPORT_EMAIL and TRANSPORT_PASSWORD")
  }

  const transporter = nodemailer.createTransport({
    service: "Gmail",
    auth: { user, pass },
  })
  return transporter.sendMail({ ...mail, from: `Trakio <${user}>` })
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
    const templatePath = path.join(__dirname, "..", "views", templateName)
    const html = pug.renderFile(templatePath, data)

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
  const html = `
    <div style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 480px; margin: 0 auto; color: #16141F;">
      <h2 style="color:#16141F;">Delete your Trakio account</h2>
      <p style="font-size:16px;">Enter this code on the delete account page to confirm:</p>
      <p style="font-size:32px; font-weight:700; letter-spacing:6px;">${escapeHtml(otp)}</p>
      <p style="font-size:14px; color:#5A5668;">Deleting can't be undone. If you didn't ask for this, ignore this email and your account stays as it is.</p>
    </div>`
  return sendEmail({
    to: email,
    subject: "Your code to delete your Trakio account",
    text: convert(html),
    html,
  })
}

/** A short message with one button. All values are user text, so escape them. */
const sendNoteEmail = async (mail: {
  email: string
  subject: string
  heading: string
  lines: string[]
  appUrl: string
}) => {
  const html = `
    <div style="font-family: -apple-system, Segoe UI, Roboto, sans-serif; max-width: 480px; margin: 0 auto; color: #16141F;">
      <h2 style="color:#2438E0;">${escapeHtml(mail.heading)}</h2>
      ${mail.lines.map((line) => `<p style="font-size:16px;">${escapeHtml(line)}</p>`).join("")}
      <a href="${escapeHtml(mail.appUrl)}" style="display:inline-block; margin-top:12px; background:#2438E0; color:#fff; padding:12px 20px; border-radius:10px; text-decoration:none; font-weight:600;">Open Trakio</a>
      <p style="font-size:12px; color:#5A5668; margin-top:24px;">If you didn't expect this, you can ignore this email.</p>
    </div>`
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
