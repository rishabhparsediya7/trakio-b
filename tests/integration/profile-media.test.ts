import assert from "node:assert/strict"
import test from "node:test"
import { DeleteObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3"
import { randomUUID } from "node:crypto"
import { testRouteApi } from "../helpers/testRouteApi"

test("profile edit, upload, signed reads and deletion use the account's own media", async (t) => {
  process.env.R2_ACCOUNT_ID = "fixture"
  process.env.R2_ACCESS_KEY_ID = "fixture-key"
  process.env.R2_SECRET_ACCESS_KEY = randomUUID()
  process.env.R2_BUCKET_NAME = "fixture-bucket"
  const { createUser } = await testRouteApi(t, async (app) => {
    app.use("/users", (await import("../../src/routes/usersRouter")).default)
  })
  const { r2Client } = await import("../../src/config/r2")
  const { default: media } = await import("../../src/services/mediaService")
  const { default: users } = await import("../../src/services/usersService")
  const sent = t.mock.method(r2Client, "send", async () => ({}))
  const user = await createUser("Neha")
  const photo = "/users/upload-profile-pic"
  const profile = "/users/update-profile"
  await user.request("PUT", profile, 400, { name: " " })
  await user.request("POST", photo, 400, {})
  await user.request("PUT", profile, 200, {
    name: "Neha Sharma",
    phoneNumber: "+910000000001",
  })

  function file() {
    const form = new FormData()
    form.append(
      "image",
      new Blob(["fixture image"], { type: "image/png" }),
      "avatar.png"
    )
    return form
  }
  const result = await user.request<{ data: { url: string } }>(
    "POST",
    photo,
    200,
    file()
  )
  const url = new URL(result.data.url)
  const key = "users/" + user.id + "/profile"
  assert.ok(url.pathname.endsWith("/" + key))
  assert.equal(url.searchParams.get("X-Amz-Expires"), "3600")
  const uploaded = sent.mock.calls[0].arguments[0]
  assert.ok(uploaded instanceof PutObjectCommand)
  assert.equal(uploaded.input.Key, key)
  assert.equal(uploaded.input.ContentType, "image/png")
  assert.equal(String(uploaded.input.Body), "fixture image")

  type Profile = {
    data: { name: string; phoneNumber: string; profilePicture: string | null }
  }
  const me = (await user.request<Profile>("GET", "/users/me", 200)).data
  assert.equal(me.name, "Neha Sharma")
  assert.equal(me.phoneNumber, "+910000000001")
  assert.equal(new URL(me.profilePicture!).pathname, url.pathname)
  const signing = t.mock.method(media, "getPresignedUrl", async () => {
    throw new Error("Storage unavailable")
  })
  try {
    assert.equal(
      (await user.request<Profile>("GET", "/users/me", 200)).data
        .profilePicture,
      null
    )
  } finally {
    signing.mock.restore()
  }
  await user.request("DELETE", "/users/profile-photo", 200)
  const removedPhoto = sent.mock.calls[1].arguments[0]
  assert.ok(removedPhoto instanceof DeleteObjectCommand)
  assert.equal(removedPhoto.input.Key, key)
  assert.equal(
    (await user.request<Profile>("GET", "/users/me", 200)).data.profilePicture,
    null
  )
  await user.request("DELETE", "/users/profile-photo", 200)
  await users.removeProfilePicture(randomUUID())
  await user.request("POST", photo, 200, file())
  const failedDelete = t.mock.method(media, "deleteFile", async () => {
    throw new Error("Storage cleanup unavailable")
  })
  await user.request("DELETE", "/users/profile-photo", 200)
  assert.deepEqual(failedDelete.mock.calls[0].arguments, [key])
  assert.equal(
    (await user.request<Profile>("GET", "/users/me", 200)).data.profilePicture,
    null
  )
  failedDelete.mock.restore()
  await user.request("POST", photo, 200, file())
  await user.request("DELETE", "/users/me", 200)
  const removed = sent.mock.calls.at(-1)!.arguments[0]
  assert.ok(removed instanceof DeleteObjectCommand)
  assert.equal(removed.input.Key, key)
})
