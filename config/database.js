require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });
const { readFileSync } = require('node:fs');
const caPath = process.env.DB_SSL_CA;

module.exports = {
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'eldercare_app',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'eldercare_mis',
  ssl: caPath ? { ca: readFileSync(caPath), rejectUnauthorized: true } : undefined
};
