// The host listening and the document loading are necessary but insufficient.
// Each top-level navigation needs a fresh acknowledgement from its own preload.
export class WorkbenchLoad {
  #document = 0
  #timer?: ReturnType<typeof setTimeout>
  #opened = false
  #closed = false
  #resolve!: (ok: boolean) => void
  readonly initial = new Promise<boolean>(resolve => {
    this.#resolve = resolve
  })
  #display: (visible: boolean) => void
  #lost: () => void
  constructor(display: (visible: boolean) => void, lost: () => void) {
    this.#display = display
    this.#lost = lost
  }
  get current() {
    return this.#document
  }
  get ready() {
    return this.#opened && !this.#closed && !this.#timer
  }
  begin() {
    if (this.#closed) return
    ++this.#document
    this.#display(false)
    // Redirects or repeated reloads must not extend the deadline indefinitely.
    this.#timer ??= setTimeout(() => {
      this.close()
      if (this.#opened) this.#lost()
    }, 20_000)
  }
  mounted(document: unknown) {
    if (this.#closed || !this.#timer || this.#document !== document) return
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#opened = true
    this.#resolve(true)
    this.#display(true)
  }
  close() {
    this.#closed = true
    clearTimeout(this.#timer)
    this.#timer = undefined
    this.#resolve(false)
  }
}
