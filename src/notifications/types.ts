export type NotificationChannel = "in_app" | "push" | "email"

export const DEFAULT_NOTIFICATION_CHANNELS: NotificationChannel[] = [
  "in_app",
  "push",
  "email",
]

export function allowedChannels(
  channels: NotificationChannel[],
  recipient: {
    notificationInApp: boolean
    notificationPush: boolean
    notificationEmail: boolean
    isEmailVerified: boolean | null
    isPlaceholder: boolean
  }
): NotificationChannel[] {
  return [...new Set(channels)].filter(
    (channel) =>
      ({
        in_app: recipient.notificationInApp,
        push: recipient.notificationPush,
        email:
          recipient.notificationEmail &&
          recipient.isEmailVerified &&
          !recipient.isPlaceholder,
      })[channel]
  )
}
