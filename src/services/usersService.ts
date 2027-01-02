import { notBlocked, requireAvailable } from "./relationshipService"
import { and, eq, isNull, or, sql } from "drizzle-orm"
import { db } from "../db"
import {
  budgetReminders,
  categoryChoices,
  categoryLimits,
  deviceTokens,
  expenses,
  friends,
  notifications,
  notificationDeliveries,
  otpTransactions,
  refreshTokens,
  userBalances,
  userFinancialSummary,
  userKeys,
  userPassphrases,
  users,
} from "../db/schema"
import { HttpError } from "../utils/http"
import { containing } from "../utils/text"
import { logError } from "../utils/error"
import MediaService from "./mediaService"
import { getRelations, knownPeople } from "./peopleService"

const contact = {
  id: users.id,
  firstName: users.firstName,
  lastName: users.lastName,
  email: users.email,
  phoneNumber: users.phoneNumber,
  profilePicture: users.profilePicture,
  isPlaceholder: users.isPlaceholder,
}

const splitName = (name: string) => {
  const [firstName = "", ...rest] = name.trim().split(/\s+/)
  return { firstName, lastName: rest.join(" ") }
}

const digits = (phone: string) => phone.replace(/\D/g, "")

class UsersService {
  async getProfile(userId: string) {
    const [user] = await db
      .select({
        id: users.id,
        name: sql<string>`TRIM(${users.firstName} || ' ' || ${users.lastName})`,
        email: users.email,
        phoneNumber: users.phoneNumber,
        profilePicture: users.profilePicture,
        userLoginProvider: users.provider,
        isPremium: users.isPremium,
        createdAt: users.createdAt,
      })
      .from(users)
      .where(eq(users.id, userId))
    if (!user) throw new HttpError(404, "User not found")
    return {
      ...user,
      profilePicture: await MediaService.photoUrl(user.profilePicture),
    }
  }

  async updateProfile(
    userId: string,
    { name, phoneNumber }: { name?: string; phoneNumber?: string }
  ) {
    await db
      .update(users)
      .set({
        ...(name?.trim() && splitName(name)),
        // Email is fixed: changing it would skip email verification.
        phoneNumber,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.id, userId))
  }

  /**
   * Deletes an account. Personal data goes: name, email, phone, photo,
   * password, sessions, devices, friends, notifications and personal expenses.
   * Splits, payments, groups and messages shared with other people stay, shown
   * as "Deleted user", so everyone else's balances still add up.
   */
  async deleteAccount(userId: string) {
    const [user] = await db
      .select({
        email: users.email,
        deletedAt: users.deletedAt,
        profilePicture: users.profilePicture,
      })
      .from(users)
      .where(eq(users.id, userId))
    if (!user || user.deletedAt) throw new HttpError(404, "User not found")

    await db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          firstName: "Deleted",
          lastName: "user",
          // Unique and undeliverable, so the old email can sign up afresh.
          email: `deleted-${userId}@deleted.invalid`,
          phoneNumber: null,
          // Not a bcrypt hash, so no password can ever match it.
          passwordHash: "!deleted",
          profilePicture: null,
          provider: null,
          isEmailVerified: false,
          isPremium: false,
          deletedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        .where(eq(users.id, userId))
      await tx.delete(refreshTokens).where(eq(refreshTokens.userId, userId))
      await tx.delete(deviceTokens).where(eq(deviceTokens.userId, userId))
      await tx
        .delete(notificationDeliveries)
        .where(eq(notificationDeliveries.userId, userId))
      await tx.delete(notifications).where(eq(notifications.userId, userId))
      await tx.delete(expenses).where(eq(expenses.userId, userId))
      await tx.delete(categoryChoices).where(eq(categoryChoices.userId, userId))
      await tx.delete(categoryLimits).where(eq(categoryLimits.userId, userId))
      await tx.delete(budgetReminders).where(eq(budgetReminders.userId, userId))
      await tx
        .delete(userFinancialSummary)
        .where(eq(userFinancialSummary.userId, userId))
      await tx.delete(userPassphrases).where(eq(userPassphrases.userId, userId))
      await tx
        .update(userKeys)
        .set({ encryptedPrivateKey: "", recoveryBackup: null })
        .where(eq(userKeys.userId, userId))
      await tx
        .delete(userBalances)
        .where(
          or(eq(userBalances.userId, userId), eq(userBalances.friendId, userId))
        )
      await tx
        .delete(friends)
        .where(or(eq(friends.userId, userId), eq(friends.friendId, userId)))
      await tx
        .delete(otpTransactions)
        .where(eq(otpTransactions.email, user.email))
    })

    if (user.profilePicture && !/^https?:/i.test(user.profilePicture)) {
      await MediaService.deleteFile(user.profilePicture).catch((error) =>
        logError("Couldn't delete profile picture", error)
      )
    }
  }

  async setProfilePicture(userId: string, key: string) {
    await db
      .update(users)
      .set({ profilePicture: key })
      .where(eq(users.id, userId))
  }

  async removeProfilePicture(userId: string) {
    const [user] = await db
      .select({ photo: users.profilePicture })
      .from(users)
      .where(eq(users.id, userId))
    if (!user) return
    await db
      .update(users)
      .set({ profilePicture: null })
      .where(eq(users.id, userId))
    if (user.photo && !/^https?:/i.test(user.photo)) {
      await MediaService.deleteFile(user.photo).catch((error) =>
        logError("Could not delete profile photo", error)
      )
    }
  }

  /**
   * People you know are found by any part of their name or email. Anyone else
   * only by their full email or phone number, so strangers can't be browsed.
   */
  async search(query: string, userId: string) {
    const text = query.trim()
    const like = containing(text)
    const phone = digits(text)
    const isKnown = sql<boolean>`${users.id} IN (${knownPeople(userId)})`
    const relations = getRelations(userId)
    const rows = await db
      .select({ ...contact, isKnown })
      .from(users)
      .where(
        and(
          sql`${users.id} <> ${userId}`,
          notBlocked(userId, sql`${users.id}`),
          isNull(users.deletedAt),
          or(
            and(
              isKnown,
              or(
                sql`${users.firstName} || ' ' || ${users.lastName} ILIKE ${like}`,
                sql`${users.email} ILIKE ${like}`
              )
            ),
            and(
              eq(users.isPlaceholder, false),
              or(
                sql`LOWER(${users.email}) = ${text.toLowerCase()}`,
                phone.length >= 10
                  ? sql`RIGHT(regexp_replace(${users.phoneNumber}, '\\D', '', 'g'), 10) = ${phone.slice(-10)}`
                  : undefined
              )
            )
          )
        )
      )
      .orderBy(sql`${isKnown} DESC`, users.firstName)
      .limit(20)
    const relation = await relations
    return Promise.all(
      rows.map(async ({ email, phoneNumber, ...row }) => ({
        ...row,
        relation: relation.get(row.id) ?? null,
        // Don't reveal the half of the contact details that wasn't searched.
        email:
          row.isKnown || email.toLowerCase() === text.toLowerCase()
            ? email
            : null,
        profilePicture: await MediaService.photoUrl(row.profilePicture),
      }))
    )
  }

  /**
   * Finds the person behind an email, or adds them as invited so they can be
   * split with before they join. They claim the account when they sign up.
   */
  async resolveContact(
    userId: string,
    params: { name?: string; email: string; phone?: string }
  ) {
    const email = params.email.trim().toLowerCase()
    const phone = params.phone?.trim() || null
    const [existing] = await db
      .select(contact)
      .from(users)
      .where(
        or(
          sql`LOWER(${users.email}) = ${email}`,
          phone ? eq(users.phoneNumber, phone) : undefined
        )
      )
      .orderBy(sql`LOWER(${users.email}) = ${email} DESC`)
      .limit(1)
    if (existing?.id === userId) throw new HttpError(400, "That's you")
    if (existing) {
      await requireAvailable(db, userId, existing.id)
      const { email: theirEmail, phoneNumber, ...person } = existing
      return {
        ...person,
        // Finding someone by phone doesn't reveal their email.
        email: theirEmail.toLowerCase() === email ? theirEmail : null,
        profilePicture: await MediaService.photoUrl(person.profilePicture),
        isNew: false,
      }
    }

    const [created] = await db
      .insert(users)
      .values({
        ...splitName(params.name?.trim() || email.split("@")[0]),
        email,
        phoneNumber: phone,
        passwordHash: "",
        provider: "invited",
        isPlaceholder: true,
      })
      .returning(contact)
    return { ...created, isNew: true }
  }
}

export default new UsersService()
