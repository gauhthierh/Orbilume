'use strict';
class RunControl {
  constructor(onState = () => {}) {
    this.controller = new AbortController();
    this.requested = false;
    this.release = null;
    this.paused = null;
    this.onState = onState;
  }
  get signal() { return this.controller.signal; }
  pause() {
    if (this.signal.aborted || this.requested) return;
    this.requested = true;
    this.onState('pausing');
  }
  resume() {
    if (!this.requested) return;
    this.requested = false;
    this.releasePause();
    this.onState('running');
  }
  stop() {
    this.controller.abort();
    this.requested = false;
    this.releasePause();
  }
  releasePause() {
    this.release?.();
    this.release = null;
    this.paused = null;
  }
  async checkpoint() {
    this.signal.throwIfAborted();
    while (this.requested) {
      if (!this.paused) {
        this.paused = new Promise(resolve => { this.release = resolve; });
        this.onState('paused');
      }
      await this.paused;
      this.signal.throwIfAborted();
    }
  }
}
function isCancellation(signal, error) {
  return Boolean(signal?.aborted && (error === signal.reason || error?.name === 'AbortError' || error?.code === 'USER_CANCELLED'));
}
module.exports = { RunControl, isCancellation };
