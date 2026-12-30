import assert from "node:assert/strict"
import test from "node:test"
import { client, ready, server } from "@serenity-kit/opaque"

test("PIN recovery derives the same export key only with the correct PIN", async () => {
  await ready
  const serverSetup = server.createSetup()
  const userIdentifier = "test-chat-account"
  const password = "482731"
  const registration = client.startRegistration({ password })
  const response = server.createRegistrationResponse({
    serverSetup,
    userIdentifier,
    registrationRequest: registration.registrationRequest,
  })
  const saved = client.finishRegistration({
    password,
    clientRegistrationState: registration.clientRegistrationState,
    registrationResponse: response.registrationResponse,
  })
  const login = (pin: string) => {
    const start = client.startLogin({ password: pin })
    const challenge = server.startLogin({
      serverSetup,
      userIdentifier,
      registrationRecord: saved.registrationRecord,
      startLoginRequest: start.startLoginRequest,
    })
    const result = client.finishLogin({
      password: pin,
      clientLoginState: start.clientLoginState,
      loginResponse: challenge.loginResponse,
    })
    if (!result) return null
    const finished = server.finishLogin({
      serverLoginState: challenge.serverLoginState,
      finishLoginRequest: result.finishLoginRequest,
    })
    assert.equal(finished.sessionKey, result.sessionKey)
    return result.exportKey
  }
  assert.equal(login(password), saved.exportKey)
  assert.equal(login("482732"), null)
})
