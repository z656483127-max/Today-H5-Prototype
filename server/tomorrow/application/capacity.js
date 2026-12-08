// 容量与场景应用服务（L4）：容量推断、场景读写与台账；入口只调本服务。
export { createSceneStore, SCENES, SCENE_LABEL, inferCapacity, capacityNoteOf, createCapacityLog } from '../readModels/capacity.js';
