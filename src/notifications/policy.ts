import type { NotificationChannel } from "./types"

type Policy = {
  label: string
  category: string
  channels: NotificationChannel[]
}
const inbox: NotificationChannel[] = ["in_app", "push", "email"]
const activity: NotificationChannel[] = ["push", "email"]

export const policies: Record<string, Policy> = {
  splink_request: {
    label: "Friend request received",
    category: "Friends",
    channels: inbox,
  },
  splink_response: {
    label: "Friend request accepted",
    category: "Friends",
    channels: inbox,
  },
  group: { label: "Added to group", category: "Groups", channels: activity },
  split_expense: {
    label: "Expense added",
    category: "Expenses",
    channels: activity,
  },
  expense_updated: {
    label: "Expense edited",
    category: "Expenses",
    channels: activity,
  },
  expense_deleted: {
    label: "Expense removed",
    category: "Expenses",
    channels: activity,
  },
  settlement: {
    label: "Payment recorded or removed",
    category: "Payments",
    channels: activity,
  },
  reminder: {
    label: "Payment reminder",
    category: "Reminders",
    channels: inbox,
  },
  chat_message: {
    label: "Direct message",
    category: "Messages",
    channels: ["in_app", "push"],
  },
  group_chat: {
    label: "Group message",
    category: "Messages",
    channels: ["push"],
  },
  budget: {
    label: "Budget threshold reached",
    category: "Budgets",
    channels: activity,
  },
}
export const getPolicy = (event: string) =>
  Object.prototype.hasOwnProperty.call(policies, event)
    ? policies[event]
    : undefined
export type CategoryPreferences = Record<
  string,
  Partial<Record<NotificationChannel, boolean>>
>
