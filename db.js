const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'digital_translate.db');
const db = new DatabaseSync(DB_PATH);

// Initialize tables
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user',
    plan TEXT NOT NULL DEFAULT 'free',
    pro_expires_at TEXT,
    translations_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS license_keys (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT UNIQUE NOT NULL,
    plan TEXT NOT NULL DEFAULT 'pro',
    duration_days INTEGER NOT NULL DEFAULT 30,
    is_used INTEGER NOT NULL DEFAULT 0,
    used_by_user_id INTEGER,
    used_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS translation_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    source_lang TEXT,
    target_lang TEXT,
    engine TEXT,
    created_at TEXT NOT NULL
  );
`);

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

// Seed default Owner account if no owner exists
function seedOwnerAccount() {
  const existingOwner = db.prepare(`SELECT id FROM users WHERE role = 'owner' LIMIT 1`).get();
  if (!existingOwner) {
    const ownerEmail = process.env.OWNER_EMAIL || 'owner@digitaltranslate.com';
    const ownerPassword = process.env.OWNER_PASSWORD || 'Owner@2026';
    const ownerName = process.env.OWNER_NAME || 'Digital Translate Owner';

    db.prepare(`
      INSERT INTO users (name, email, password_hash, role, plan, pro_expires_at, created_at)
      VALUES (?, ?, ?, 'owner', 'pro', 'lifetime', ?)
    `).run(ownerName, ownerEmail.toLowerCase(), hashPassword(ownerPassword), new Date().toISOString());
  }
}

seedOwnerAccount();

function sanitizeUser(row) {
  if (!row) return null;
  let effectivePlan = row.plan;
  if (row.role === 'owner') {
    effectivePlan = 'pro';
  } else if (row.plan === 'pro' && row.pro_expires_at && row.pro_expires_at !== 'lifetime') {
    if (new Date(row.pro_expires_at).getTime() < Date.now()) {
      effectivePlan = 'free';
    }
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    plan: effectivePlan,
    proExpiresAt: row.pro_expires_at,
    translationsCount: row.translations_count || 0,
    createdAt: row.created_at
  };
}

function createUser({ name, email, password }) {
  const normalizedEmail = email.trim().toLowerCase();
  const existing = db.prepare(`SELECT id FROM users WHERE email = ?`).get(normalizedEmail);
  if (existing) {
    throw new Error('อีเมลนี้ถูกใช้งานแล้ว กรุณาเข้าสู่ระบบ');
  }
  const now = new Date().toISOString();
  const info = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, plan, created_at)
    VALUES (?, ?, ?, 'user', 'free', ?)
  `).run(name.trim(), normalizedEmail, hashPassword(password), now);

  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(info.lastInsertRowid);
  return sanitizeUser(user);
}

function authenticateUser(email, password) {
  const normalizedEmail = email.trim().toLowerCase();
  const user = db.prepare(`SELECT * FROM users WHERE email = ?`).get(normalizedEmail);
  if (!user || !verifyPassword(password, user.password_hash)) {
    return null;
  }
  return sanitizeUser(user);
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
  db.prepare(`
    INSERT INTO sessions (token, user_id, expires_at, created_at)
    VALUES (?, ?, ?, ?)
  `).run(token, userId, expiresAt, now.toISOString());
  return token;
}

function getUserByToken(token) {
  if (!token) return null;
  const session = db.prepare(`
    SELECT s.token, s.expires_at, u.*
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token = ?
  `).get(token);

  if (!session) return null;
  if (new Date(session.expires_at).getTime() < Date.now()) {
    db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
    return null;
  }
  return sanitizeUser(session);
}

function deleteSession(token) {
  if (!token) return;
  db.prepare(`DELETE FROM sessions WHERE token = ?`).run(token);
}

function incrementUserTranslations(userId, sl, tl, engine) {
  const now = new Date().toISOString();
  if (userId) {
    db.prepare(`UPDATE users SET translations_count = translations_count + 1 WHERE id = ?`).run(userId);
  }
  db.prepare(`
    INSERT INTO translation_logs (user_id, source_lang, target_lang, engine, created_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(userId || null, sl || '', tl || '', engine || 'google', now);
}

function generateLicenseCode() {
  const seg1 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const seg2 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const seg3 = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `DT-PRO-${seg1}-${seg2}-${seg3}`;
}

function createLicenseKeys(count = 1, durationDays = 30) {
  const safeCount = Math.min(Math.max(parseInt(count, 10) || 1, 1), 20);
  const safeDays = parseInt(durationDays, 10);
  const days = Number.isNaN(safeDays) ? 30 : safeDays;
  const now = new Date().toISOString();
  const created = [];

  const stmt = db.prepare(`
    INSERT INTO license_keys (code, plan, duration_days, is_used, created_at)
    VALUES (?, 'pro', ?, 0, ?)
  `);

  for (let i = 0; i < safeCount; i++) {
    const code = generateLicenseCode();
    stmt.run(code, days, now);
    created.push({ code, durationDays: days, createdAt: now });
  }
  return created;
}

function redeemLicenseKey(userId, code) {
  const cleanCode = String(code || '').trim().toUpperCase();
  if (!cleanCode) throw new Error('กรุณากรอกรหัส License Key');

  const keyRow = db.prepare(`SELECT * FROM license_keys WHERE code = ?`).get(cleanCode);
  if (!keyRow) throw new Error('ไม่พบรหัส License Key นี้ในระบบ');
  if (keyRow.is_used) throw new Error('รหัส License Key นี้ถูกใช้งานไปแล้ว');

  const now = new Date();
  const expiresAt = keyRow.duration_days === 0
    ? 'lifetime'
    : new Date(now.getTime() + keyRow.duration_days * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(`
    UPDATE users SET plan = 'pro', pro_expires_at = ? WHERE id = ?
  `).run(expiresAt, userId);

  db.prepare(`
    UPDATE license_keys SET is_used = 1, used_by_user_id = ?, used_at = ? WHERE id = ?
  `).run(userId, now.toISOString(), keyRow.id);

  const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  return sanitizeUser(updated);
}

function upgradeUserPlan(userId, plan, durationDays = 30) {
  const user = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  if (!user) throw new Error('ไม่พบผู้ใช้งาน');
  if (user.role === 'owner') {
    return sanitizeUser(user);
  }

  let expiresAt = null;
  if (plan === 'pro') {
    expiresAt = durationDays === 0
      ? 'lifetime'
      : new Date(Date.now() + durationDays * 24 * 60 * 60 * 1000).toISOString();
  }

  db.prepare(`UPDATE users SET plan = ?, pro_expires_at = ? WHERE id = ?`).run(plan, expiresAt, userId);
  const updated = db.prepare(`SELECT * FROM users WHERE id = ?`).get(userId);
  return sanitizeUser(updated);
}

function getAdminOverview() {
  const users = db.prepare(`SELECT * FROM users ORDER BY id DESC`).all().map(sanitizeUser);
  const keys = db.prepare(`
    SELECT lk.*, u.email AS used_by_email
    FROM license_keys lk
    LEFT JOIN users u ON u.id = lk.used_by_user_id
    ORDER BY lk.id DESC
    LIMIT 100
  `).all();

  const totalTranslationsRow = db.prepare(`SELECT COUNT(*) AS cnt FROM translation_logs`).get();

  return {
    stats: {
      totalUsers: users.length,
      proUsers: users.filter(u => u.plan === 'pro').length,
      freeUsers: users.filter(u => u.plan === 'free').length,
      totalTranslations: totalTranslationsRow?.cnt || 0,
      unusedKeys: keys.filter(k => !k.is_used).length,
      usedKeys: keys.filter(k => k.is_used).length
    },
    users,
    keys
  };
}

module.exports = {
  db,
  createUser,
  authenticateUser,
  createSession,
  getUserByToken,
  deleteSession,
  incrementUserTranslations,
  createLicenseKeys,
  redeemLicenseKey,
  upgradeUserPlan,
  getAdminOverview
};
