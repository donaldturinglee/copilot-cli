import { createHash } from 'crypto'

export function verifyBinarySha256(
  binary: Buffer,
  expectedHexDigest: string,
): boolean {
  const actual = createHash('sha256').update(binary).digest('hex')
  return actual.toLowerCase() === expectedHexDigest.trim().toLowerCase()
}
