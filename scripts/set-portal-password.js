const { Writable } = require('node:stream');
const readline = require('node:readline/promises');
const pool = require('../db');
const { hashPassword } = require('../auth');

async function readPassword(question) {
  const silentOutput = new Writable({ write(chunk, encoding, done) { done(); } });
  const terminal = readline.createInterface({ input: process.stdin, output: silentOutput, terminal: true });
  try {
    process.stdout.write(question);
    return await terminal.question('', { signal: AbortSignal.timeout(120_000) });
  } finally {
    terminal.close();
    process.stdout.write('\n');
  }
}

async function main() {
  const [email] = process.argv.slice(2);
  if (!email || !process.stdin.isTTY) {
    throw new Error('Run npm run account:set -- person@example.test in an interactive terminal.');
  }
  const [people] = await pool.execute('SELECT personnel_id FROM personnel WHERE personnel_email = ?', [email.trim()]);
  if (!people.length) throw new Error('Create the personnel record and assign its roles in the manager workspace first.');
  const password = await readPassword('New portal password (12–128 characters): ');
  const confirmation = await readPassword('Repeat portal password: ');
  if (password !== confirmation) throw new Error('The passwords do not match.');
  const passwordHash = await hashPassword(password);
  await pool.execute(
    'INSERT INTO portal_account (personnel_id, password_hash) VALUES (?, ?) ON DUPLICATE KEY UPDATE password_hash = ?',
    [people[0].personnel_id, passwordHash, passwordHash]
  );
  console.log('Portal password saved.');
}

main().catch((error) => {
  console.error(error.code || error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
