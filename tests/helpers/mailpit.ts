import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"

interface MessageSummary {
  ID: string
  Subject: string
  To: Array<{ Address: string }>
}

interface Message extends MessageSummary {
  From: { Address: string }
  Text: string
  HTML: string
}

/** Wait for SMTP delivery, including emails queued after an HTTP response. */
export async function waitForMail(
  recipient: string,
  previousMessageId?: string,
  subject?: string
): Promise<Message> {
  const baseUrl = process.env.MAILPIT_URL
  assert.ok(baseUrl, "Run the integration suites with yarn test:integration")

  const signal = AbortSignal.timeout(10_000)
  async function get<T>(path: string): Promise<T> {
    const response = await fetch(new URL(path, baseUrl), { signal })
    assert.ok(response.ok, `Mailpit API returned HTTP ${response.status}`)
    return (await response.json()) as T
  }

  const query = new URLSearchParams({ query: `to:${recipient}` })
  try {
    while (true) {
      const { messages } = await get<{ messages: MessageSummary[] }>(
        `/api/v1/search?${query}`
      )
      const match = messages.find(
        ({ ID, To, Subject }) =>
          ID !== previousMessageId &&
          (subject === undefined || Subject === subject) &&
          To.some(({ Address }) => Address === recipient)
      )
      if (match) {
        return await get<Message>(
          `/api/v1/message/${encodeURIComponent(match.ID)}`
        )
      }
      await delay(100, undefined, { signal })
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error(
        `Mailpit did not receive an email for ${recipient} within 10 seconds`
      )
    }
    throw error
  }
}

export function readMailOtp(message: Message): string {
  const otp = message.Text.match(/^\s*(\d{6})\s*$/m)?.[1]
  assert.ok(otp, "The email should contain a six-digit code")
  return otp
}
