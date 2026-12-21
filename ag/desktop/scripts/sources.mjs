// Local test fixtures and build tools. None are embedded in the customer installer.
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'

const qwen = 'https://huggingface.co/Qwen/Qwen3-1.7B-GGUF/resolve/90862c4b9d2787eaed51d12237eafdfe7c5f6077/'
export const fixtures = [
  {
    name: 'python-3.14.7-embed-amd64.zip',
    url: 'https://www.python.org/ftp/python/3.14.7/python-3.14.7-embed-amd64.zip',
    digest: 'd297e5ff019966817ad8502465176139f2d3d840fa4ed84b13bed399a6ab1f15',
    directory: 'python'
  },
  {
    name: 'llama.zip',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13145/llama-b13145-bin-win-cpu-x64.zip',
    digest: '133c17df7c92dca90e69a66f986448286f0fe83f79df602e4fef8f91f4bbb5e8',
    directory: 'llama'
  },
  {
    name: 'pg.tgz',
    url: 'https://registry.npmjs.org/@embedded-postgres/windows-x64/-/windows-x64-17.12.0-beta.19.tgz',
    digest: '7abb702ed3b9b82fe2807e48938f53638ee61f91f9f79454895c28b9205b956a',
    directory: 'pg'
  },
  {
    name: 'qwen-small.gguf',
    url: 'https://huggingface.co/Qwen/Qwen3-0.6B-GGUF/resolve/23749fefcc72300e3a2ad315e1317431b06b590a/Qwen3-0.6B-Q8_0.gguf',
    digest: '9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031'
  },
  {
    name: 'qwen.gguf',
    url: qwen + 'Qwen3-1.7B-Q8_0.gguf',
    digest: '061b54daade076b5d3362dac252678d17da8c68f07560be70818cace6590cb1a'
  },
  {
    name: 'llama.LICENSE',
    url: 'https://raw.githubusercontent.com/ggml-org/llama.cpp/b13145/LICENSE',
    digest: '94f29bbed6a22c35b992c5c6ebf0e7c92f13b836b90f36f461c9cf2f0f1d010d'
  },
  {
    name: 'PostgreSQL.LICENSE',
    url: 'https://raw.githubusercontent.com/postgres/postgres/REL_17_12/COPYRIGHT',
    digest: '3d6af92ff8a4c2cdf69afb1cf44edea727922f5cd0cf8b5f72b11cdecac8fdfd'
  },
  {
    name: 'Qwen.LICENSE',
    url: qwen + 'LICENSE',
    digest: '5de36594c10839788a8c589443a8ef9d8b8d17c65a1b5807206ae037fc36c6bd'
  }
]
export const compiler = {
  name: 'nsis-3.13.zip',
  url: 'https://downloads.sourceforge.net/project/nsis/NSIS%203/3.13/nsis-3.13.zip',
  digest: 'ba63dffc4410ee89193e1cb5a41989991bd77c61068da17e3156d136b7b0b3d8',
  directory: 'nsis-3.13',
  strip: 1
}

export async function hash(file) {
  const digest = createHash('sha256')
  for await (const bytes of createReadStream(file)) digest.update(bytes)
  return digest.digest('hex')
}
