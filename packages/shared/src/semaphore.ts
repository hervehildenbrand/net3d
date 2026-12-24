type Release = () => void

export class Semaphore {
  private inFlight = 0
  private readonly waiters: Array<() => void> = []

  constructor(private readonly maxConcurrent: number) {}

  async acquire(signal: AbortSignal): Promise<Release> {
    signal.throwIfAborted()
    if (this.inFlight < this.maxConcurrent) {
      this.inFlight++
      return this.releaseOnce()
    }

    return new Promise<Release>((resolve, reject) => {
      const onAbort = () => {
        this.waiters.splice(this.waiters.indexOf(grant), 1)
        reject(signal.reason)
      }
      const grant = () => {
        signal.removeEventListener('abort', onAbort)
        resolve(this.releaseOnce())
      }
      this.waiters.push(grant)
      signal.addEventListener('abort', onAbort, { once: true })
    })
  }

  private releaseOnce(): Release {
    let released = false
    return () => {
      if (released) return
      released = true
      const grant = this.waiters.shift()
      if (grant) grant()
      else this.inFlight--
    }
  }
}
