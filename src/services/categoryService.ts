import { and, eq, sql } from "drizzle-orm"
import { CATEGORIES, CategoryName } from "../category/examples"
import { matchKeywords } from "../category/keywords"
import { askModel } from "../category/model"
import { db } from "../db"
import { category, categoryChoices } from "../db/schema"
import { logError } from "../utils/error"

/** Saving an expense never waits longer than this for a guess. */
const PATIENCE = 1500
const MAX_REMEMBERED = 500

/** Where a category sits in every list. Unknown names go before Others. */
export const categoryOrder = (name: string) => {
  const at = (CATEGORIES as readonly string[]).indexOf(name)
  return at < 0 ? CATEGORIES.length - 1.5 : at
}

/** "Boat ride (2)" and "boat ride" are the same note. */
export const noteKey = (note: string) =>
  note
    .toLowerCase()
    .replace(/[\d\p{P}\p{S}\s]+/gu, " ")
    .trim()
    .slice(0, 200)

const inTime = <T>(work: Promise<T>) =>
  new Promise<T | null>((resolve, reject) => {
    const timer = setTimeout(() => resolve(null), PATIENCE)
    work.then(resolve, reject).finally(() => clearTimeout(timer))
  })

class CategoryService {
  private names?: Promise<Map<string, number>>
  /** Recent guesses, so the same note isn't worked out twice. */
  private recent = new Map<string, CategoryName | null>()

  /** Every category, in the order the app shows them. */
  async list() {
    const rows = await db.select().from(category)
    return rows.sort(
      (a, b) => categoryOrder(a.name) - categoryOrder(b.name) || a.id - b.id
    )
  }

  /**
   * What an expense is probably for: what this person chose last time, then
   * words that give it away, then the model. Null when nothing is clear.
   */
  async guess(userId: string, note: string): Promise<number | null> {
    const key = noteKey(note)
    if (!key) return null
    const [choice] = await db
      .select({ categoryId: categoryChoices.categoryId })
      .from(categoryChoices)
      .where(
        and(eq(categoryChoices.userId, userId), eq(categoryChoices.note, key))
      )
    if (choice) return choice.categoryId
    const name = await this.read(note)
    return name ? this.idOf(name) : null
  }

  /** For saving without a category: a guess, or Others when it isn't clear. */
  async resolve(userId: string, note: string) {
    try {
      return (
        (await inTime(this.guess(userId, note))) ?? (await this.idOf("Others"))
      )
    } catch (error) {
      // A guess is a nicety; the expense matters more.
      logError("Category guess failed", error)
      return null
    }
  }

  /** Remembers a category someone picked by hand, for the same note later. */
  async remember(userId: string, note: string, categoryId: number) {
    const key = noteKey(note)
    if (!key) return
    try {
      await db
        .insert(categoryChoices)
        .values({ userId, note: key, categoryId })
        .onConflictDoUpdate({
          target: [categoryChoices.userId, categoryChoices.note],
          set: { categoryId, updatedAt: sql`now()` },
        })
    } catch (error) {
      logError("Couldn't remember a category", error)
    }
  }

  private async read(note: string) {
    const known = this.recent.get(note)
    if (known !== undefined) return known
    const name = matchKeywords(note) ?? (await askModel(note))
    // A null can mean the model is still loading, so it isn't kept.
    if (name) {
      if (this.recent.size >= MAX_REMEMBERED) {
        this.recent.delete(this.recent.keys().next().value!)
      }
      this.recent.set(note, name)
    }
    return name
  }

  private async idOf(name: CategoryName) {
    this.names ??= db
      .select()
      .from(category)
      .then((rows) => new Map(rows.map((row) => [row.name, row.id])))
    try {
      return (await this.names).get(name) ?? null
    } catch (error) {
      this.names = undefined
      throw error
    }
  }
}

export default new CategoryService()
