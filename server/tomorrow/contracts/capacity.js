// Public capacity vocabulary and copy shared by the note and applied-ladder response formats.
export const CAPACITY_LEVELS = Object.freeze(['enough', 'tight', 'full']);
export const CAPACITY_LABEL = Object.freeze({ enough: '够', tight: '紧', full: '满' });

export const CAPACITY_COPY = Object.freeze({
  fullPrefix: '容量=满 → 形态改「一句话」（',
  fullSuffix: '整合批挂接 #63 selectForm，本模块不改 briefForm.js）',
  originalFormPrefix: '原形态=',
  fullReason: '；容量=满，按一句话给（规则版）',
  tightNote: '容量=紧 → 保持简报形态（不展开；不改 form，整合批挂接 #63）',
  tightReason: '；容量=紧，保持简报（规则版）',
});
export const CAPACITY_NOTE_TARGET = 'briefForm.selectForm';
export const CAPACITY_NOTE_HOOK = 'capacityNoteOf';
