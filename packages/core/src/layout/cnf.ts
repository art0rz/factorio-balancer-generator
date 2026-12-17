/** A list of clauses under construction. Literals are non-zero integers; -v means "not v". */
export class Cnf {
  variables = 0;
  readonly clauses: number[][] = [];

  variable(): number {
    return ++this.variables;
  }

  variablesOf(count: number): number[] {
    return Array.from({ length: count }, () => this.variable());
  }

  add(...clause: number[]): void {
    this.clauses.push(clause);
  }

  atMostOne(literals: readonly number[]): void {
    for (let i = 0; i < literals.length; i++) for (let j = i + 1; j < literals.length; j++) this.add(-literals[i], -literals[j]);
  }

  exactlyOne(literals: readonly number[]): void {
    this.add(...literals);
    this.atMostOne(literals);
  }

  /** Sequential counter; `count` must be at least 1. */
  exactly(count: number, literals: readonly number[]): void {
    // atLeast[h] after item j means "at least h + 1 of the first j + 1 literals are true".
    let previous: number[] | null = null;
    for (const literal of literals) {
      const atLeast = this.variablesOf(count);
      for (let h = 0; h < count; h++) {
        const before: number | null = previous && previous[h];
        const below: number | null = h === 0 ? null : previous && previous[h - 1];
        if (h === 0) this.add(-literal, atLeast[0]);
        else if (below) this.add(-literal, -below, atLeast[h]);
        if (before) {
          this.add(-before, atLeast[h]);
          this.add(-atLeast[h], before, literal);
          if (below) this.add(-atLeast[h], before, below);
        } else if (h === 0) this.add(-atLeast[0], literal);
        else this.add(-atLeast[h]);
      }
      if (previous) this.add(-literal, -previous[count - 1]);
      previous = atLeast;
    }
    if (previous) this.add(previous[count - 1]);
    else this.add();
  }
}
