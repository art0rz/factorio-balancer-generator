import { Cadical } from 'cadical-wasm';
import type { Cnf } from './cnf.ts';

export type SatResult =
  { status: 'satisfiable'; isTrue: (variable: number) => boolean } | { status: 'unsatisfiable' } | { status: 'unknown' };

/** Solves a SAT problem, blocking the current thread. The only place that knows which solver is used. */
export async function solveCnf(cnf: Cnf, options: { seed: number; timeLimitMs: number }): Promise<SatResult> {
  const solver = await Cadical.create({ seed: options.seed });
  try {
    solver.addClauses(cnf.clauses);
    const end = performance.now() + options.timeLimitMs;
    solver.setTerminate(() => performance.now() > end);
    const status = solver.solve();
    if (status !== 'satisfiable') return { status };
    const values = new Set<number>();
    for (let variable = 1; variable <= cnf.variables; variable++) if (solver.value(variable)) values.add(variable);
    return { status, isTrue: (variable) => values.has(variable) };
  } finally {
    solver.dispose();
  }
}
