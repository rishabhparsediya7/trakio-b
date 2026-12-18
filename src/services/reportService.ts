import fs from "fs"
import path from "path"
import puppeteer from "puppeteer"
import { fileURLToPath } from "url"
import { escapeHtml } from "../utils/text"
import { ZONE } from "../utils/time"
import ExpenseService, { ExpenseFilter } from "./expenseService"
import { getPeople } from "./peopleService"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const template = path.join(__dirname, "..", "templates", "report-template.html")

/** A person's spending as a PDF. */
export const createExpenseReport = async (
  userId: string,
  filter: Omit<ExpenseFilter, "limit" | "offset">
) => {
  const [people, { expenses, total, count }] = await Promise.all([
    getPeople([userId]),
    ExpenseService.list(userId, { ...filter, limit: 5000, offset: 0 }),
  ])
  const date = (value: unknown) =>
    new Date(value as string).toLocaleDateString("en-GB", { timeZone: ZONE })
  const values: Record<string, string> = {
    reportDate: date(Date.now()),
    userName: escapeHtml(people.get(userId)?.name),
    userEmail: escapeHtml(people.get(userId)?.email),
    totalCount: String(count),
    totalAmount: Number(total).toFixed(2),
    expenseRows: expenses
      .map(
        (expense) => `
          <tr>
            <td>${escapeHtml(expense.description)}</td>
            <td>${escapeHtml(
              expense.kind === "split"
                ? `Your share${expense.groupName ? `, ${expense.groupName}` : ""}`
                : expense.paymentMethod
            )}</td>
            <td>${date(expense.expenseDate)}</td>
            <td class="align-right">₹${expense.amount}</td>
          </tr>`
      )
      .join(""),
  }
  const html = fs
    .readFileSync(template, "utf8")
    .replace(/{{(\w+)}}/g, (_, key) => values[key] ?? "")

  const browser = await puppeteer.launch({
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox"],
  })
  try {
    const page = await browser.newPage()
    // The report is plain markup; nothing in it should be able to run.
    await page.setJavaScriptEnabled(false)
    await page.setContent(html, { waitUntil: "networkidle0" })
    return Buffer.from(await page.pdf({ format: "A4", printBackground: true }))
  } finally {
    await browser.close()
  }
}
