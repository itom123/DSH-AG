// Platform owner replaces this module at compile time after real acceptance.
// No synthetic collector or permissive fallback ships in the client.
export async function createNativeHost() {
  throw Error('native-broker-required')
}
