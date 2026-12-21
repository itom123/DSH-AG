'use strict'
const { createHash } = require('node:crypto')
const { openSync, readSync, closeSync } = require('node:fs')

// Recheck immutable lab inputs on admission without retaining a binary
// image or reusing a path-only cache across launches.
module.exports = function digestFile(file) {
  const hash = createHash('sha256')
  const chunk = Buffer.alloc(65536)
  const fd = openSync(file, 'r')
  try {
    let n
    while ((n = readSync(fd, chunk, 0, chunk.length, null))) hash.update(chunk.subarray(0, n))
    return hash.digest('hex')
  } finally {
    closeSync(fd)
  }
}
