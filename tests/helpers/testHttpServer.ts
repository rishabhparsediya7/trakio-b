import assert from "node:assert/strict"
import { once } from "node:events"
import type { Server } from "node:http"

export async function testHttpServer(
  server: Server,
  cleanup: Array<() => Promise<unknown>>
) {
  await once(server.listen(0, "127.0.0.1"), "listening")
  cleanup.push(async () => {
    if (!server.listening) return
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()))
    })
  })

  const address = server.address()
  assert.ok(address && typeof address !== "string", "Expected an HTTP port")
  const baseUrl = `http://127.0.0.1:${address.port}`

  async function request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    {
      body,
      token,
      headers: initialHeaders,
    }: { body?: object; token?: string; headers?: HeadersInit } = {}
  ): Promise<{ status: number; body: T }> {
    const headers = new Headers(initialHeaders)
    const multipart = body instanceof FormData
    if (body && !multipart) headers.set("Content-Type", "application/json")
    if (token) headers.set("Authorization", `Bearer ${token}`)
    const response = await fetch(baseUrl + path, {
      method,
      headers,
      body: multipart ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    return { status: response.status, body: (await response.json()) as T }
  }

  return {
    request,
    async post<T>(path: string, body: object, token?: string): Promise<T> {
      const { status, body: payload } = await request<{
        success: boolean
        message?: string
      }>("POST", path, { body, token })
      assert.equal(
        status,
        200,
        payload.message ?? `POST ${path} returned ${status}`
      )
      assert.equal(payload.success, true, `POST ${path} should succeed`)
      return payload as T
    },
  }
}
