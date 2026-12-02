import {randomUUID} from 'node:crypto';

// Provider item IDs are opaque. Only issue compact IDs suitable for Tomorrow message keys.
export class ClientTurns {
  providerTurns = new Map();
  active = null;
  latestFinal = null;
  sequence = 0;

  input(providerId, startsUtterance = false) {
    const key = typeof providerId === 'string' && providerId ? providerId : null;
    const known = key && this.providerTurns.get(key);
    if (known) return known;
    if (!key && this.active && (!this.active.final || !startsUtterance)) return this.active;
    // Some ASR packets acquire a provider ID only after the first speech event.
    if (key && this.active && !this.active.key && !this.active.final) {
      this.active.key = key;
    } else {
      this.active = {id: 'v-' + randomUUID(), key, order: ++this.sequence, final: false, used: false};
    }
    if (key) this.providerTurns.set(key, this.active);
    return this.active;
  }

  finish(providerId) {
    const turn = this.input(providerId);
    if (turn.final) return null;
    turn.final = true;
    if (this.latestFinal && turn.order < this.latestFinal.order) return null;
    this.latestFinal = turn;
    return turn;
  }

  consume(id) {
    const turn = this.latestFinal;
    if (!turn || turn.id !== id) return 'voice.unknown_turn';
    if (turn.used) return 'voice.turn_consumed';
    turn.used = true;
    return null;
  }
}
