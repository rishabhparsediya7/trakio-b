import assert from "node:assert/strict"
import test from "node:test"
import { getTableConfig } from "drizzle-orm/pg-core"
import { directChatPins } from "../../src/db/schema"

test("direct chat pins are unique per pair and follow their users and message", () => {
  const config = getTableConfig(directChatPins)
  assert.deepEqual(
    config.primaryKeys[0].columns.map((column) => column.name),
    ["first_user_id", "second_user_id"]
  )
  assert.deepEqual(
    config.foreignKeys.map((key) => {
      const { columns, foreignColumns } = key.reference()
      return [columns[0].name, foreignColumns[0].name]
    }),
    [
      ["first_user_id", "id"],
      ["second_user_id", "id"],
      ["message_id", "id"],
      ["pinned_by", "id"],
    ]
  )
  assert.ok(config.foreignKeys.every((key) => key.onDelete === "cascade"))
})
