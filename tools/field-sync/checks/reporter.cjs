// A Playwright reporter: one line of JSON per test, written as soon as the test is over.
// RESULTS=<file.jsonl> says where, FAULTS_ON=<name> what was planted.
const { appendFileSync } = require('node:fs');
const clean = (s) => (s ?? '').replace(/\u001b\[[0-9;]*m/g, '');
module.exports = class {
  printsToStdio() {
    return true;
  }
  onTestEnd(test, result) {
    const error = result.errors?.[0] ?? result.error;
    appendFileSync(
      process.env.RESULTS,
      `${JSON.stringify({
        faults: process.env.FAULTS_ON ?? '',
        file: test.location.file.replace(/^.*\/e2e\//, ''),
        line: test.location.line,
        test: test.titlePath().slice(3).join(' › '),
        status: result.status,
        s: Math.round(result.duration / 1000),
        ...(error
          ? {
              error: clean(error.message).slice(0, 1500),
              at: clean(error.stack)
                .split('\n')
                .filter((l) => l.includes('/e2e/'))
                .slice(0, 4)
                .map((l) => l.trim().replace(/^.*\/e2e\//, '')),
            }
          : {}),
      })}\n`,
    );
  }
};
