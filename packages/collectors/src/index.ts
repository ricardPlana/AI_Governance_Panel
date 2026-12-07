/**
 * Collectors are namespaced by surface. Several surfaces legitimately export the same concept —
 * `adoptionFacts`, `dayToDateKey`, `CollectResult` — and flattening them would force artificial
 * per-surface prefixes on every function name.
 */
export * as github from './github/index.js';
export * as m365 from './m365/index.js';
export * as foundry from './foundry/index.js';
export * as studio from './studio/index.js';

export { ALL_SURFACES, runCollection } from './run.js';
export type { Outcome, RunOptions, RunResult, SurfaceName } from './run.js';
