import test from "node:test"
import assert from "node:assert/strict"
import {
  allowedChannels,
  DEFAULT_NOTIFICATION_CHANNELS,
} from "../../src/notifications/types"

test("notification delivery respects opt-in, verification and explicit exclusions", () => {
  const user = {
    notificationInApp: true,
    notificationPush: true,
    notificationEmail: false,
    isEmailVerified: true,
    isPlaceholder: false,
  }
  assert.deepEqual(allowedChannels(DEFAULT_NOTIFICATION_CHANNELS, user), [
    "in_app",
    "push",
  ])
  const optedIn = { ...user, notificationEmail: true, notificationPush: false }
  assert.deepEqual(allowedChannels(DEFAULT_NOTIFICATION_CHANNELS, optedIn), [
    "in_app",
    "email",
  ])
  assert.deepEqual(allowedChannels(["push", "email"], optedIn), ["email"])
  assert.deepEqual(
    allowedChannels(["email"], { ...optedIn, isEmailVerified: false }),
    []
  )
  assert.deepEqual(
    allowedChannels(["email"], { ...optedIn, isPlaceholder: true }),
    []
  )
  assert.deepEqual(
    allowedChannels(DEFAULT_NOTIFICATION_CHANNELS, {
      ...user,
      notificationInApp: false,
      notificationPush: false,
    }),
    []
  )
})
