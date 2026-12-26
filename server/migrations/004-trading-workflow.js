import { readFileSync } from 'node:fs';

export function addTradingWorkflow(db) {
  db.exec(readFileSync(new URL('./004-trading-workflow.sql', import.meta.url), 'utf8'));
}
