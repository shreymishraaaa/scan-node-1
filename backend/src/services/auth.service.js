const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('../config/db');

// Keeps failed-login timing similar when an email is absent or has no password.
const DUMMY_BCRYPT_HASH = '$2b$12$w4zjUxo2UwE2J6LqpswU8eZ2cu96lrD2P6DnjwG6RBxuAbP1dQY6K';

async function findUserForLogin(email) {
  const { rows } = await db.query(
    `SELECT id, name, email, password_hash, role, is_active, created_by, created_at
     FROM users
     WHERE email = $1`,
    [email]
  );
  return rows[0] || null;
}

async function verifyStaffCredentials(email, password, expectedRole) {
  const user = await findUserForLogin(email);
  const passwordMatches = await bcrypt.compare(password, user?.password_hash || DUMMY_BCRYPT_HASH);

  if (!user || !user.is_active || user.role === 'attendee' ||
      (expectedRole && user.role !== expectedRole) || !passwordMatches) {
    return null;
  }
  return user;
}

/** One sign-in for everyone: any active account with a password (super admin, admin, volunteer or attendee).
 * The account's own role decides where the user goes next. */
async function verifyAnyCredentials(email, password) {
  const user = await findUserForLogin(email);
  const passwordMatches = await bcrypt.compare(password, user?.password_hash || DUMMY_BCRYPT_HASH);

  if (!user || !user.is_active || !user.password_hash || !passwordMatches) return null;
  return user;
}

async function verifyAttendeeCredentials(email, password) {
  const user = await findUserForLogin(email);
  const passwordMatches = await bcrypt.compare(password, user?.password_hash || DUMMY_BCRYPT_HASH);

  if (!user || !user.is_active || user.role !== 'attendee' || !user.password_hash || !passwordMatches) {
    return null;
  }
  return user;
}

function issueToken(user) {
  if (!process.env.JWT_SECRET) {
    throw new Error('JWT_SECRET is not configured');
  }
  return jwt.sign(
    { role: user.role },
    process.env.JWT_SECRET,
    { subject: user.id, expiresIn: process.env.JWT_EXPIRES_IN || '8h', issuer: 'scannode' }
  );
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    createdAt: user.created_at,
  };
}

module.exports = { verifyStaffCredentials, verifyAnyCredentials, verifyAttendeeCredentials, issueToken, publicUser };
