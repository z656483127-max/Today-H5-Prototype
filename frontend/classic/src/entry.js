import { createTM } from './core/index.js';
import { registerTodaySchedule } from './modules/today-schedule/index.js';

const TM = createTM();
window.TM = TM;
registerTodaySchedule(TM);
TM.boot();
