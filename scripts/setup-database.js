const { readFile } = require('node:fs/promises');
const path = require('node:path');
const mysql = require('mysql2/promise');
const config = require('../config/database');
const { hashPassword, isValidNewPassword } = require('../auth');

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && args[0] !== '--demo')) {
    throw new Error('Usage: npm run db:setup -- [--demo]');
  }
  const demo = args.includes('--demo');
  const password = process.env.DEMO_PORTAL_PASSWORD;
  if (demo && !isValidNewPassword(password)) {
    throw new Error('Set DEMO_PORTAL_PASSWORD to 12–128 characters in .env before loading the demo.');
  }

  const directory = path.join(__dirname, '..', 'database');
  const schema = await readFile(path.join(directory, 'schema.sql'), 'utf8');
  const demoSql = demo ? await readFile(path.join(directory, 'demo.sql'), 'utf8') : null;
  const connection = await mysql.createConnection({ ...config, multipleStatements: true });
  const lockName = 'eldercare-setup:' + config.database;
  try {
    const [[lock]] = await connection.execute('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
    if (!lock.acquired) throw new Error('Another setup is running. Try again shortly.');
    const [objects] = await connection.query('SHOW FULL TABLES');
    if (objects.length) throw new Error('Database setup requires an empty database.');
    await connection.query(schema);
    if (demo) {
      await connection.beginTransaction();
      try {
        await connection.query(demoSql);
        const [people] = await connection.query('SELECT personnel_id FROM personnel');
        for (const { personnel_id } of people) {
          await connection.execute(
            'INSERT INTO portal_account (personnel_id, password_hash) VALUES (?, ?)',
            [personnel_id, await hashPassword(password)]
          );
        }
        await connection.commit();
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    }
    console.log(demo ? 'Database initialized with fictional demo records.' : 'Empty database initialized.');
  } finally {
    await connection.end();
  }
}

main().catch((error) => {
  console.error(error.code || error.message);
  process.exitCode = 1;
});
