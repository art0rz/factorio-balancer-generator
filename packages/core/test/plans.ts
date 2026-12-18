import type { Guarantee, Requirement } from '../src/flow.ts';
import { type NetworkPlan, planNetwork } from '../src/plan.ts';
import { createRng } from '../src/random.ts';
import { synthesizeNetwork } from '../src/synthesize.ts';

const plans = new Map<string, NetworkPlan>();

/** A plan made the way a run makes one, kept for the other tests in the same file. */
export function planFor(inputs: number, outputs: number, requirement: Requirement = 'balanced'): NetworkPlan {
  const key = `${inputs} ${outputs} ${JSON.stringify(requirement)}`;
  let plan = plans.get(key);
  if (!plan) {
    const network = synthesizeNetwork(inputs, outputs, requirement, { seed: 1, timeLimitMs: 1500 });
    plan = planNetwork(network, requirement, createRng(1));
    plans.set(key, plan);
  }
  return plan;
}

const SIZES: [number, number][] = [
  [1, 2],
  [2, 1],
  [2, 2],
  [3, 2],
  [2, 3],
  [3, 3],
  [4, 3],
  [3, 5],
  [4, 4],
  [6, 5],
  [7, 5],
  [5, 8],
  [8, 8],
];
const GUARANTEES: Guarantee[] = ['balanced', 'throughput-unlimited', 'even-outputs'];

/** Small and medium sizes for every guarantee, and a few with even inputs. */
export function samplePlans(): NetworkPlan[] {
  return [
    ...GUARANTEES.flatMap((guarantee) => SIZES.map(([inputs, outputs]) => planFor(inputs, outputs, guarantee))),
    ...[
      [3, 2],
      [4, 3],
      [2, 5],
      [5, 5],
    ].flatMap(([inputs, outputs]) => [
      planFor(inputs, outputs, { guarantee: 'balanced', evenInputs: true }),
      planFor(inputs, outputs, { guarantee: 'throughput-unlimited', evenInputs: true }),
    ]),
  ];
}
