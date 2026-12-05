// Prints steps and PASS/FAIL as they happen so a hung scenario still shows how far it got.
export interface Check {
  name: string;
  ok: boolean;
  detail?: unknown;
}

export class Report {
  checks: Check[] = [];
  steps: string[] = [];
  constructor(public title: string) {}

  step(msg: string) {
    this.steps.push(msg);
    console.log(`  · ${msg}`);
  }

  check(name: string, ok: boolean, detail?: unknown) {
    this.checks.push({ name, ok, detail });
    console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${!ok && detail !== undefined ? ` -> ${JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }

  get ok() {
    return this.checks.length > 0 && this.checks.every((c) => c.ok);
  }
}

export function expectEq(r: Report, name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  r.check(name, ok, ok ? undefined : { expected, actual });
}
