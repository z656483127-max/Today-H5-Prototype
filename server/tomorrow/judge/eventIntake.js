import { decideEventSource } from './eventSource.js';
import { commitEventDecision } from '../../store/eventCommands.js';

export function submitEventSource(source) {
  return commitEventDecision(decideEventSource(source));
}
