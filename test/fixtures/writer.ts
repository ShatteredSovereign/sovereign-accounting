// Child process used by the concurrency and crash tests. Usage: node writer.ts <books> <mode> <count> <tag>
import { Books } from '../../src/core/index.ts';

const [path = '', mode = 'post', countText = '1', tag = 'w'] = process.argv.slice(2);
const books = Books.open(path, { busyTimeoutMs: 20_000 });
const src = 'S-0001';
const draft = (i: number) => ({
  date: '2025-01-03', memo: `${tag} ${i}`,
  lines: [{ account: '6100', amountCents: 100n }, { account: '1000', amountCents: -100n }], cites: [{ source: src }],
});

if (mode === 'post') {
  for (let i = 0; i < Number(countText); i++) {
    const p = books.propose(draft(i), 'bot');
    const ref = `proposal:${p.id}`;
    books.sign({ subject: ref, role: 'approver', statement: 'ok', contentHash: books.subject(ref).contentHash }, 'alex');
    books.post(p.id, 'alex');
  }
  books.close();
} else if (mode === 'crash-mid-batch') {
  books.batch(() => {
    for (let i = 0; i < Number(countText); i++) books.propose(draft(i), 'bot');
    process.kill(process.pid, 'SIGKILL');
  });
}
