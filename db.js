const mysql = require('mysql2/promise');
const database = require('./config/database');

module.exports = mysql.createPool({
  ...database,
  connectionLimit: 10,
  dateStrings: true
});
