import { describe, expect, test } from "vitest"
import { isWriterUri } from "@/lib/server/mongo"

describe("writer uri", () => {
  test.each([
    ["mongodb://takaweb-writer:secret@mongo:27017/takatime?authSource=admin", true],
    ["mongodb+srv://writer:secret@cluster.example.com/takatime", true],
    ["mongodb://localhost:27017/takatime", true],
    // compose passes this while MONGO_WRITER_PASSWORD is empty
    ["mongodb://takaweb-writer:@mongo:27017/takatime?authSource=admin&directConnection=true", false],
    ["mongodb+srv://writer:@cluster.example.com/takatime", false],
    ["", false],
    [undefined, false],
  ])("%s is usable: %s", (uri, usable) => {
    expect(isWriterUri(uri)).toBe(usable)
  })
})
