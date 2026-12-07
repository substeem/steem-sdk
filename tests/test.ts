import { base58Tests } from './base58.js'
import { buildExportTests } from './buildExports.js'
import { zeroBufferTests } from './zeroBufferTest.js'
import { goldenVectorTests } from './goldenVectorTests.js'
import { operationTests } from './operationTests.js'
import { coverageTests } from './coverageTests.js'
import { feedTests } from './feedTests.js'
import { forgeTests } from './forgeTests.js'
import { rcTests } from './rcTests.js'

await base58Tests()
await buildExportTests()
await zeroBufferTests()
await goldenVectorTests()
await operationTests()
await coverageTests()
await feedTests()
await forgeTests()
await rcTests()
