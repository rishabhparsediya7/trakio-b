/** Returns the useful part of an unknown error without leaking query details. */
export const errorMessage = (error: unknown): string => {
  let current: unknown = error
  let message = "Unknown error"
  const seen = new Set<unknown>()

  while (current instanceof Error && !seen.has(current)) {
    seen.add(current)
    const firstLine = current.message.trim().split(/\r?\n/, 1)[0]
    // Drizzle's wrapper includes SQL on the first line and parameters below it.
    if (firstLine && !/^Failed query:/i.test(firstLine)) message = firstLine
    else if (/^Failed query:/i.test(firstLine)) message = "Database query failed"
    current = "cause" in current ? current.cause : undefined
  }

  return message
}

/** Logs an operational error as one readable line. */
export const logError = (context: string, error: unknown) => {
  console.error(`${context}: ${errorMessage(error)}`)
}
