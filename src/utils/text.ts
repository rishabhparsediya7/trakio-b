/** For putting user text inside HTML (emails, PDF reports). */
export const escapeHtml = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!
  )

/** One CSV cell. A leading quote stops spreadsheets running it as a formula. */
export const csvCell = (value: unknown) => {
  const text = String(value ?? "")
  const safe =
    /^[=+\-@\t\r]/.test(text) && Number.isNaN(Number(text)) ? `'${text}` : text
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** A "contains" pattern for ILIKE that treats % and _ as plain characters. */
export const containing = (text: string) =>
  `%${text.trim().replace(/[\\%_]/g, "\\$&")}%`
