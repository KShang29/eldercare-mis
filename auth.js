const { createHash, randomBytes, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const deriveKey = promisify(scrypt);
const absentHash = '0'.repeat(32) + ':' + '0'.repeat(128);

function isValidNewPassword(password) {
  return typeof password === 'string' && password.length >= 12 && password.length <= 128;
}

async function hashPassword(password) {
  if (!isValidNewPassword(password)) throw new Error('Use a password between 12 and 128 characters.');
  const salt = randomBytes(16).toString('hex');
  const digest = await deriveKey(password, salt, 64);
  return salt + ':' + digest.toString('hex');
}

async function verifyPassword(password, storedHash) {
  if (typeof password !== 'string' || password.length > 128) return false;
  const [salt, digest] = (storedHash || absentHash).split(':');
  const actual = await deriveKey(password, salt, 64);
  return timingSafeEqual(actual, Buffer.from(digest, 'hex')) && Boolean(storedHash);
}

function equalStrings(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  return timingSafeEqual(createHash('sha256').update(left).digest(), createHash('sha256').update(right).digest());
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => req.session.regenerate((error) => {
    if (error) reject(error);
    else resolve();
  }));
}

module.exports = { hashPassword, verifyPassword, isValidNewPassword, equalStrings, regenerateSession };
