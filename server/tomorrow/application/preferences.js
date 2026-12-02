// 业务偏好应用服务（L4）：偏好读写的应用入口；HTTP 入口不再直连偏好存储（L3 preferences.js）。
export { listPrefs, upsertPref, deletePref, applyPrefsToDecision } from '../preferences.js';
