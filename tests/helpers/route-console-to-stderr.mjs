import { Console } from "node:console"

// Node 22's test runner shares each test child's stdout with its serialized
// result protocol. Application logs (especially Unicode status markers) can
// corrupt that stream and report a passing file as a deserialization failure.
const testConsole = new Console({
  stdout: process.stderr,
  stderr: process.stderr,
})
for (const method of ["log", "info", "debug"]) {
  console[method] = testConsole[method].bind(testConsole)
}
