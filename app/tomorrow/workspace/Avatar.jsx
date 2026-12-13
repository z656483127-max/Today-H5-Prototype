import { useSyncExternalStore } from 'react';
import './avatar.css';

// Cosmetic controls apply to every mounted avatar, including a hidden chat draft.
export const colors = ['黎明蓝', '紫', '粉', '橙', '绿', '青', '棕'];
const initial = { size: 80, color: 0 };
let appearance = initial;
const listeners = new Set();
function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function useAppearance() {
  return useSyncExternalStore(subscribe, () => appearance, () => initial);
}
export function changeAppearance(patch) {
  appearance = { ...appearance, ...patch };
  for (const listener of listeners) listener();
}

export default function Avatar({ size = 80, state = 'idle' }) {
  const { size: scale } = useAppearance();
  const width = size * scale / 80;
  return <span className="pc-avatar" aria-hidden="true" data-state={state}>
    <svg viewBox="0 0 100 100" width={width} height={width}/>
    <span className="pc-glow"/>
    <span className="pc-orb">
      <img src="/assets/ob-2239d67fc50e0d4b.png" alt=""/>
      <span className="pc-eyes"><i/><i/></span>
    </span>
  </span>;
}
