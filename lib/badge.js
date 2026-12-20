// Explorer and the helper must never own the same number at the same time.
// A ticket also prevents an old placement result from changing a newer count.
export class Badge {
  constructor(refresh) {
    this.refresh = refresh
    this.ticket = 0
    this.mode = 'off'
    this.count = 0
    this.available = true
  }

  switchTo(mode, count = this.count) {
    if (mode === this.mode && count === this.count) return
    clearTimeout(this.timeout)
    this.mode = mode
    this.count = count
    const ticket = ++this.ticket
    // An unavailable or starting helper must not swallow the native count.
    if (mode === 'draw' || mode === 'stop') {
      this.timeout = setTimeout(() => this.feedback(ticket, false), 2500)
      this.timeout.unref()
    }
  }

  plan(cfg, view, total) {
    const n = cfg.badge ? total : 0
    const old = this.mode
    const ownerChanged = this.owner !== view.client
    this.owner = view.client
    if (!n) this.switchTo('off', 0)
    else if (!this.available) this.switchTo('native', n)
    else if (view.taskbarApi || !cfg.sharpBadge) {
      // Wait for the old helper surface to disappear before enabling native.
      this.switchTo(old === 'draw' || old === 'stop' ? 'stop' : 'native', n)
    } else if (old === 'probe' || old === 'native') {
      // Keep native while placement is unavailable. The helper only probes.
      this.switchTo('probe', n)
    } else if (old === 'clear') {
      if (!ownerChanged && view.cleared === this.ticket && !view.nativeBusy) this.switchTo('draw', n)
      else this.switchTo('clear', n)
    } else {
      this.switchTo(view.nativeBusy ? 'clear' : 'draw', n)
    }
    return {
      badgeTicket: this.ticket,
      sharpCount: ['draw', 'probe', 'clear'].includes(this.mode) ? n : 0,
      probeOnly: this.mode === 'probe' || this.mode === 'clear',
      stopBadge: this.mode === 'stop',
    }
  }

  client(id) {
    if (id !== this.owner) return { native: false }
    return {
      native: this.mode === 'native' || this.mode === 'probe',
      clear: this.mode === 'clear' ? this.ticket : 0,
    }
  }

  worker(available) {
    if (this.available === available) return
    this.available = available
    if (this.count) this.refresh()
  }

  feedback(ticket, ready) {
    if (ticket !== this.ticket || typeof ready !== 'boolean') return
    if (this.mode === 'draw' && ready) {
      clearTimeout(this.timeout)
      return
    }
    if (this.mode === 'draw' && !ready) this.switchTo('probe')
    else if (this.mode === 'probe' && ready) this.switchTo('clear')
    else if (this.mode === 'stop' && !ready) this.switchTo('native')
    else return
    this.refresh()
  }

  dispose() {
    clearTimeout(this.timeout)
  }
}
