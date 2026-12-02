import { createFakePlannerProvider } from './fakePlanner.js';
import { createPlannerGateway } from './plannerGateway.js';

// Resolve the offline planner only when the selected mode needs it.
let fakeGateway;
export function getFakePlannerGateway() {
  return fakeGateway ||= createPlannerGateway({ provider: createFakePlannerProvider() });
}
