/**
 * PMA Score Portal — Copyright (c) 2025–2026 Performance Martial Arts. All rights reserved.
 * Sole author: Sean O'Neil. Proprietary; see docs/NOTICE and docs/PROVENANCE.md.
 */
require('dotenv').config();

if (!process.env.SESSION_SECRET || !process.env.SESSION_SECRET.trim()) {
  console.error('FATAL: SESSION_SECRET environment variable is not set. Refusing to start.');
  process.exit(1);
}

const dns = require('dns');
const express = require('express');
const session = require('express-session');
const bodyParser = require('body-parser');
const mysql = require('mysql2');
const MySQLStore = require('express-mysql-session')(session);
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const helmet = require('helmet');
const multer = require('multer');

// Prefer IPv4 first — dual-stack DNS lookups often delay remote DB connects on Windows.
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

const app = express();
app.set('trust proxy', 1); // trust first proxy
app.disable('x-powered-by');

// Force HTTPS in production (needed for Heroku proxy deployments)
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production' && !req.secure) {
    return res.redirect(301, `https://${req.headers.host}${req.originalUrl}`);
  }
  next();
});

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "'unsafe-inline'", "https://cdnjs.cloudflare.com"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:', "https://fonts.gstatic.com"],
        objectSrc: ["'none'"],
        // Warm-Up Area Monitor embeds live scoring apps from Heroku.
        frameSrc: ["'self'", 'blob:', 'https://*.herokuapp.com'],
        childSrc: ["'self'", 'blob:', 'https://*.herokuapp.com'],
        workerSrc: ["'self'", 'blob:'],
        // Same-origin iframe for the Draw Creation modal on /landing.
        frameAncestors: ["'self'"],
        formAction: ["'self'"],
        baseUri: ["'self'"],
        upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
      }
    },
    hsts: process.env.NODE_ENV === 'production'
      ? { maxAge: 31536000, includeSubDomains: true, preload: true }
      : false,
    referrerPolicy: { policy: 'no-referrer' }
  })
);

app.use(bodyParser.urlencoded({ extended: true, limit: '10mb' }));
app.use(bodyParser.json({ limit: '10mb' }));
app.use('/css', express.static(path.join(__dirname, 'css'), {
  setHeaders(res) {
    res.setHeader('Cache-Control', 'no-store');
  }
}));
app.use('/images', express.static(path.join(__dirname, 'images')));
app.use('/js', express.static(path.join(__dirname, 'js'), {
  setHeaders(res) {
    // Avoid stale module graphs after tool updates (esp. embed iframe).
    res.setHeader('Cache-Control', 'no-store');
  }
}));

// multer configuration for file uploads (memory storage, PNG only, 5MB limit)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024 // 5MB
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype === 'image/png') {
      cb(null, true);
    } else {
      cb(new Error('Only PNG images are allowed'));
    }
  }
});





// mysql DB connection pool (auto-reconnects, survives deadlocks)
function buildDbPoolConfig() {
  let host = String(process.env.DB_HOST || '').trim();
  if (host === 'localhost' || host === '::1') host = '127.0.0.1';

  const port = Number(process.env.DB_PORT) || 3306;
  const connectTimeout = Number(process.env.DB_CONNECT_TIMEOUT_MS) || 10000;
  const connectionLimit = Number(process.env.DB_CONNECTION_LIMIT) || 50;
  const isLocalHost = host === '127.0.0.1';
  const sslEnv = String(process.env.DB_SSL || '').trim().toLowerCase();
  const sslEnabled = sslEnv
    ? !['0', 'false', 'off', 'disable', 'disabled'].includes(sslEnv)
    : !isLocalHost; // cloud hosts (e.g. Aiven) almost always require TLS

  const config = {
    host,
    user: process.env.DB_USER,
    password: process.env.DB_PASS,
    database: process.env.DB_NAME,
    port,
    waitForConnections: true,
    connectionLimit,
    queueLimit: 0,
    connectTimeout,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0
  };

  if (sslEnabled) {
    if (process.env.DB_SSL_CA) {
      // Prefer verifying with the provider CA (e.g. Aiven console → ca.pem).
      config.ssl = {
        ca: fs.readFileSync(path.resolve(process.env.DB_SSL_CA)),
        rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED !== 'false'
      };
    } else {
      // Without a CA file, Aiven and similar hosts often fail with
      // "self-signed certificate in certificate chain" under system CAs.
      // Still use TLS; set DB_SSL_CA (or DB_SSL_REJECT_UNAUTHORIZED=true) to verify.
      config.ssl = {
        rejectUnauthorized: process.env.DB_SSL_REJECT_UNAUTHORIZED === 'true'
      };
    }
  }

  return config;
}

const db = mysql.createPool(buildDbPoolConfig());

// verify pool connectivity at startup (non-fatal)
const dbConnectStartedAt = Date.now();
db.getConnection((err, connection) => {
  const elapsedMs = Date.now() - dbConnectStartedAt;
  if (err) {
    console.error(`MySQL initial connection error after ${elapsedMs}ms (will retry on next request):`, err.code || err.message);
  } else {
    console.log(`Connected to MySQL in ${elapsedMs}ms`);
    connection.release();
  }
});

// Helper to insert a log record
function insertLog(userId, interactionLog, ipAddress) {
  const sql = 'INSERT INTO app_log (user_id, log_datetime, interaction_log, ip_address) VALUES (?, NOW(), ?, ?)';
  const logJson = typeof interactionLog === 'string' ? interactionLog : JSON.stringify(interactionLog);
  db.query(sql, [userId || null, logJson, ipAddress || null], (err) => {
    if (err) console.error('Logging error:', err);
  });
}

// mysql session store (reuse the shared pool)
const sessionStore = new MySQLStore({
  expiration: 1000 * 60 * 60 * 24,
  createDatabaseTable: process.env.DB_SESSION_CREATE_TABLE !== 'false',
  clearExpired: true,
  checkExpirationInterval: 15 * 60 * 1000,
  schema: {
    tableName: 'sessions'
  }
}, db);

// session config
app.use(session({
  name: 'portal.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  store: sessionStore,
  rolling: true,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    httpOnly: true,
    maxAge: 1000 * 60 * 60 * 24 // 1 day of inactivity
  }
}));

// CSRF: for authenticated mutating requests, require Origin or Referer to match the request host.
// Public routes (registration, login, signup) are excluded since they don't require a session.
const CSRF_SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CSRF_PUBLIC_PREFIXES = ['/register', '/submit-registration', '/index', '/signup', '/public'];
app.use((req, res, next) => {
  if (CSRF_SAFE_METHODS.has(req.method)) return next();
  if (!req.session || !req.session.loggedIn) return next();
  const isPublic = CSRF_PUBLIC_PREFIXES.some((prefix) => req.path.startsWith(prefix));
  if (isPublic) return next();

  const origin = req.headers['origin'];
  const referer = req.headers['referer'];
  const host = req.headers['host'];

  let sourceHost = null;
  try {
    if (origin && origin !== 'null') sourceHost = new URL(origin).host;
    else if (referer) sourceHost = new URL(referer).host;
  } catch (_) { /* malformed header */ }

  if (!sourceHost || sourceHost !== host) {
    return res.status(403).json({ error: 'Request origin not permitted.' });
  }
  next();
});

// login rate limiter
const loginLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 5,
  message: { error: 'Too many login attempts. Please try again in 10 minutes' },
  skipSuccessfulRequests: true
});

// signup rate limiter
const signupLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 5,
  message: { error: 'Too many registration attempts. Please try again in 10 minutes' },
  skipSuccessfulRequests: true
});

// public interaction log rate limiter
const publicLogLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 100,
  message: 'Too many public log requests. Please try again shortly.'
});

// public event registration API rate limiter
const registrationApiLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 60,
  message: 'Too many registration requests. Please try again shortly.'
});

const registrationSubmitLimiter = rateLimit({
  windowMs: 10 * 60 * 1000, // 10 minutes
  max: 10,
  message: 'Too many registration submissions. Please try again in 10 minutes.'
});

const liveScheduleLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many live schedule requests. Please try again shortly.'
});

function toNullableString(value, maxLength) {
  if (value == null) return null;
  const trimmed = String(value)
    .replace(/\0/g, '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .replace(/[<>'"`;\\]/g, '')
    .trim();
  if (!trimmed) return null;
  return maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

const ALLOWED_ROLES = ['athlete', 'team', 'coach', 'umpire', 'vip', 'medical', 'volunteer'];

const UMPIRE_PREFERRED_ROLE_KEYS = [
  'jury_president',
  'jury_member',
  'it_umpire',
  'center_referee',
  'referee',
  'equipment_verifier'
];

const UMPIRE_PREFERRED_ROLE_LABELS = {
  jury_president: 'Jury President',
  jury_member: 'Jury Member',
  it_umpire: 'IT-Umpire',
  center_referee: 'Center Referee',
  referee: 'Referee',
  equipment_verifier: 'Equipment Verifier'
};

const UMPIRE_CLASS_OPTIONS = ['Class A', 'Class B', 'Class C', 'Class D'];

function normalizeUmpirePreferredRole(value) {
  const key = String(value || '').trim().toLowerCase();
  return UMPIRE_PREFERRED_ROLE_KEYS.includes(key) ? key : null;
}

function normalizeUmpireClass(value) {
  const text = String(value || '').trim();
  return UMPIRE_CLASS_OPTIONS.includes(text) ? text : null;
}

let registrationUmpireColumnsPromise = null;
function ensureRegistrationUmpireColumns() {
  if (!registrationUmpireColumnsPromise) {
    registrationUmpireColumnsPromise = (async () => {
      const columns = await queryAsync(
        `SELECT COLUMN_NAME AS name
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'registration'
           AND COLUMN_NAME IN ('umpire_preferred_role', 'umpire_class', 'height_kg', 'height_cm')`
      );
      const existing = new Set((columns || []).map((row) => String(row.name)));
      if (!existing.has('umpire_preferred_role')) {
        await queryAsync(
          'ALTER TABLE registration ADD COLUMN umpire_preferred_role VARCHAR(64) NULL'
        );
      }
      if (!existing.has('umpire_class')) {
        await queryAsync(
          'ALTER TABLE registration ADD COLUMN umpire_class VARCHAR(16) NULL'
        );
      }
      if (existing.has('height_kg') && !existing.has('height_cm')) {
        await queryAsync(
          'ALTER TABLE registration CHANGE COLUMN height_kg height_cm DECIMAL(10,2) NULL'
        );
      }
    })().catch((err) => {
      registrationUmpireColumnsPromise = null;
      throw err;
    });
  }
  return registrationUmpireColumnsPromise;
}

const ATHLETE_EVENT_FIELDS = [
  'individualPatterns',
  'individualSparring',
  'individualSpecialTechnique',
  'individualPowerTest',
  'teamPatterns',
  'teamSparring',
  'teamSpecialTechnique',
  'teamPowerTest',
  'preArrangedSparring'
];

const ALLOWED_EVENT_TYPE_KEYS = [
  'individual_patterns',
  'individual_sparring',
  'individual_special_technique',
  'individual_power_test',
  'team_patterns',
  'team_sparring',
  'team_special_technique',
  'team_power_test',
  'pre_arranged_sparring'
];

function sanitizeEventTypeKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^a-z0-9_-]/g, '')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 40);
}

function isValidEventTypeKey(key) {
  if (!key) return false;
  if (ALLOWED_EVENT_TYPE_KEYS.includes(key)) return true;
  return /^[a-z0-9][a-z0-9_-]{0,39}$/.test(key);
}

function parseEventEventsValue(value) {
  if (value == null) return null;
  if (Array.isArray(value)) {
    const keys = value
      .map((item) => sanitizeEventTypeKey(item))
      .filter(Boolean);
    const uniqueKeys = [];
    keys.forEach((key) => {
      if (uniqueKeys.indexOf(key) === -1) uniqueKeys.push(key);
    });
    if (uniqueKeys.length === 0) return null;
    const invalid = uniqueKeys.filter((key) => !isValidEventTypeKey(key));
    if (invalid.length > 0) return { error: 'One or more selected events are invalid.' };
    const joined = uniqueKeys.join(';');
    if (joined.length > 1000) return { error: 'Too many events selected. Please remove some and try again.' };
    return joined;
  }

  const trimmed = toNullableString(value, 1000);
  if (!trimmed) return null;
  const keys = trimmed
    .split(';')
    .map((part) => sanitizeEventTypeKey(part))
    .filter(Boolean);
  const uniqueKeys = [];
  keys.forEach((key) => {
    if (uniqueKeys.indexOf(key) === -1) uniqueKeys.push(key);
  });
  if (uniqueKeys.length === 0) return null;
  const invalid = uniqueKeys.filter((key) => !isValidEventTypeKey(key));
  if (invalid.length > 0) return { error: 'One or more selected events are invalid.' };
  const joined = uniqueKeys.join(';');
  if (joined.length > 1000) return { error: 'Too many events selected. Please remove some and try again.' };
  return joined;
}

function parseOtherEventsValue(value) {
  let rawParts = [];
  if (Array.isArray(value)) {
    rawParts = value;
  } else if (value != null && value !== '') {
    rawParts = String(value).split(/[:;]/);
  } else {
    return null;
  }

  const keys = [];
  rawParts.forEach((part) => {
    const key = sanitizeEventTypeKey(part);
    if (!key) return;
    if (ALLOWED_EVENT_TYPE_KEYS.includes(key)) return;
    if (!isValidEventTypeKey(key)) return;
    if (keys.indexOf(key) === -1) keys.push(key);
  });

  if (keys.length === 0) return null;

  const joined = keys.join(':');
  if (joined.length > 1000) {
    return { error: 'Too many additional events selected. Please remove some and try again.' };
  }
  return joined;
}

function parseTeamMemberLastNames(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^\(+/, '')
    .replace(/\)+$/, '')
    .trim();
  const names = cleaned
    .split(/[,;]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (!names.length) {
    return { error: 'Enter team member last names.' };
  }
  const formatted = `(${names.join(', ')})`;
  if (formatted.length > 100) {
    return { error: 'Team member last names are too long. Please shorten them.' };
  }
  return { value: formatted, names };
}

function toNullableDate(value) {
  const trimmed = toNullableString(value);
  if (!trimmed) return null;
  if (!isValidCalendarDate(trimmed)) return null;
  return trimmed;
}

function toNullableDateTime(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date && !isNaN(value.getTime())) return value;
  const raw = String(value).trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return toNullableDate(raw);
  }
  const parsed = new Date(raw.indexOf('T') === -1 ? raw.replace(' ', 'T') : raw);
  if (isNaN(parsed.getTime())) return null;
  return parsed;
}

function isValidCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  if (month < 1 || month > 12 || day < 1) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day;
}

function toNullableDecimal(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  if (Number.isNaN(parsed)) return null;
  return parsed;
}

function toTinyIntFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true' ? 1 : 0;
}

const WAIVER_TEXT_MAX_LENGTH = 50000;

// Preserve newlines/tabs for waiver documents; strip other control chars and nulls.
function toWaiverText(value, maxLength) {
  if (value == null) return null;
  let text = String(value).replace(/\0/g, '');
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  text = text.trim();
  if (!text) return null;
  const limit = maxLength == null ? WAIVER_TEXT_MAX_LENGTH : maxLength;
  return text.slice(0, limit);
}

function parseWaiverFields(body) {
  const waiverText = toWaiverText(body && body.waiverText);
  const waiverRequired = toTinyIntFlag(body && body.waiverRequired);
  if (waiverRequired && !waiverText) {
    return { error: 'Waiver text is required when requiring a waiver for registration.' };
  }
  return { waiverText, waiverRequired: waiverRequired && waiverText ? 1 : 0 };
}

function sortClientEvents(rows) {
  return (rows || []).slice().sort((a, b) => {
    const dateA = a.event_date_start ? new Date(a.event_date_start).getTime() : 0;
    const dateB = b.event_date_start ? new Date(b.event_date_start).getTime() : 0;
    if (dateA !== dateB) return dateA - dateB;
    return String(a.event_name || '').localeCompare(String(b.event_name || ''));
  });
}

function sortRegistrations(rows) {
  return (rows || []).slice().sort((a, b) => {
    const roleCmp = String(a.role || '').localeCompare(String(b.role || ''));
    if (roleCmp) return roleCmp;
    const lastCmp = String(a.last_name || '').localeCompare(String(b.last_name || ''));
    if (lastCmp) return lastCmp;
    return String(a.first_name || '').localeCompare(String(b.first_name || ''));
  });
}

function isEventOpenForRegistration(events, eventId) {
  return (events || []).some((eventRow) => String(eventRow.id) === String(eventId));
}

function fetchPublicRegistrationEvents(callback) {
  const sql = 'CALL sp_pub_view_live_events()';
  db.query(sql, (err, results) => {
    if (err) return callback(err);
    callback(null, results[0] || []);
  });
}

function verifyEventEligibleForPublicRegistration(eventId, callback) {
  const sql = 'SELECT id FROM events WHERE id = ? AND active = 1';
  db.query(sql, [eventId], (err, results) => {
    if (err) return callback(err);
    callback(null, results && results.length > 0);
  });
}

// auth middleware
function requireLogin(req, res, next) {
  if (req.session.loggedIn) {
    next();
  } else {
    res.redirect('/login');
  }
}

function normalizeUserFlag(value) {
  if (value === true || value === 1 || value === '1') return 1;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return value.length && value[0] === 1 ? 1 : 0;
  }
  return Number(value) === 1 ? 1 : 0;
}

function lookupUserFlags(username, clientId, callback) {
  const emptyFlags = { principleUser: 0 };
  if (!username) {
    callback(emptyFlags);
    return;
  }

  // Admin accounts can log into any client; their users row may not share that client_id.
  // Prefer an exact client match, otherwise fall back to the admin/username account flag.
  const sql = `
    SELECT principle_user, admin_flag, client_id
    FROM users
    WHERE username = ?
      AND (client_id = ? OR admin_flag = 1 OR client_id = '0' OR client_id = 0)
    ORDER BY
      CASE WHEN client_id = ? THEN 0 ELSE 1 END,
      admin_flag DESC,
      principle_user DESC
    LIMIT 1
  `;

  db.query(sql, [username, clientId, clientId], (err, rows) => {
    if (err) {
      console.error(err);
      callback(emptyFlags);
      return;
    }
    if (!rows[0]) {
      callback(emptyFlags);
      return;
    }
    callback({
      principleUser: normalizeUserFlag(rows[0].principle_user)
    });
  });
}

function lookupPrincipleUser(username, clientId, callback) {
  lookupUserFlags(username, clientId, (flags) => {
    callback(flags.principleUser);
  });
}

app.use('/html/pricing', express.static(path.join(__dirname, 'html', 'pricing')));
app.use('/html/payments', requireLogin, express.static(path.join(__dirname, 'html', 'payments')));
app.use('/html/release_notes', requireLogin, express.static(path.join(__dirname, 'html', 'release_notes')));





// basic routes
app.get('/', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  });
  res.sendFile(path.join(__dirname, 'html', 'index.html'));
});

app.get('/login', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  });
  if (req.session.loggedIn) {
    res.redirect('/landing');
  } else {
    res.sendFile(path.join(__dirname, 'html', 'login.html'));
  }
});

app.post('/index', loginLimiter, (req, res) => {
  const { client, username, password } = req.body;

  const sql = 'CALL sp_auth_login(?, ?)'; // only client, username

  db.query(sql, [client, username], async (err, results) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'A database error occurred. Please try again shortly.' });
    }

    if (!results[0].length) {
      return res.status(401).json({ error: 'Invalid credentials for this client' });
    }

    const user = results[0][0];

    const match = await bcrypt.compare(password, user.password_hash || user.password);
    if (!match) {
      return res.status(401).json({ error: 'Invalid credentials for this client' });
    }

    const finishLogin = (flags, preferredLanguage) => {
      const language = preferredLanguage || 'en';
      req.session.regenerate((regenErr) => {
        if (regenErr) {
          console.error('session regenerate failed:', regenErr);
          return res.status(500).json({ error: 'Login failed. Please try again.' });
        }
        req.session.loggedIn = true;
        req.session.clientId = user.client_id;
        // Store the client name provided during login for display purposes
        req.session.clientName = client;
        req.session.username = username;
        req.session.principleUser = flags.principleUser;
        req.session.preferredLanguage = language;

        req.session.save((saveErr) => {
          if (saveErr) {
            console.error('session save failed:', saveErr);
            return res.status(500).json({ error: 'Login failed. Please try again.' });
          }
          insertLog(username, { action: 'login', client: client, username: username }, req.ip);
          res.json({ success: true, redirect: '/landing', preferredLanguage: language });
        });
      });
    };

    // Always resolve user flags from the users table so admin accounts
    // (which can authenticate into any client) are evaluated correctly.
    lookupUserFlags(username, user.client_id, (flags) => {
      getClientPreferredLanguage(user.client_id)
        .then((preferredLanguage) => finishLogin(flags, preferredLanguage))
        .catch((langErr) => {
          console.error(langErr);
          finishLogin(flags, 'en');
        });
    });
  });
});

app.get('/signup', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  });
  res.sendFile(path.join(__dirname, 'html', 'signup.html'));
});

const RESERVED_USERNAMES = new Set(['admin', 'administrator']);

app.post('/signup', signupLimiter, async (req, res) => {
  const { client, username, password } = req.body;

  if (RESERVED_USERNAMES.has(String(username || '').trim().toLowerCase())) {
    return res.status(400).json({ error: 'That username is invalid. Please choose a different one.' });
  }

  if (!password || String(password).length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }

  try {
    const hashedPassword = await bcrypt.hash(password, 10);

    const sql = 'CALL sp_admin_register_user(?, ?, ?)';
    db.query(sql, [client, username, hashedPassword], (err, result) => {
      if (err) {
        console.error(err);
        return res.status(500).json({ error: 'A database error occurred. Please try again shortly.' });
      }
      insertLog(username, { action: 'signup', client: client, username: username }, req.ip);
      res.json({ success: true, redirect: '/html/registration_successful.html' });
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'An error occurred during registration. Please try again shortly.' });
  }
});

// One-time admin password reset. Disabled unless ADMIN_RESET_TOKEN is set in .env.
// Usage: POST /admin-reset with JSON { "token": "<ADMIN_RESET_TOKEN>", "password": "<new password>" }
// Remove ADMIN_RESET_TOKEN from .env after use.
app.post('/admin-reset', async (req, res) => {
  const resetToken = process.env.ADMIN_RESET_TOKEN;
  if (!resetToken || !resetToken.trim()) {
    return res.status(404).json({ error: 'Not found.' });
  }
  const { token, password } = req.body;
  if (!token || token !== resetToken) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  if (!password) {
    return res.status(400).json({ error: 'Password required.' });
  }
  try {
    const hash = await bcrypt.hash(String(password), 10);
    db.query(
      `INSERT INTO users (username, password, client_id, admin_flag, principle_user, date_added)
       VALUES (?, ?, '1', 1, 1, NOW())`,
      ['admin', hash],
      (err, result) => {
        if (err) {
          console.error('admin-reset db error:', err);
          return res.status(500).json({ error: 'Database error.' });
        }
        insertLog('admin', { action: 'admin-reset', note: 'admin user created via reset endpoint', insertId: result.insertId }, req.ip);
        res.json({ success: true, insertId: result.insertId, message: 'Admin user created. Update the id if needed, then remove ADMIN_RESET_TOKEN from .env.' });
      }
    );
  } catch (err) {
    console.error('admin-reset error:', err);
    res.status(500).json({ error: 'Server error.' });
  }
});

app.get('/landing', requireLogin, (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0'
  });
  res.sendFile(path.join(__dirname, 'html', 'landing.html'));
});

app.get('/division-advanced', requireLogin, requireAdvancedPage, (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'division-advanced.html'));
});

app.get('/html/registration_successful.html', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'registration_successful.html'));
});

app.get('/registration', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'registration.html'));
});

app.get('/registration/:eventId', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'registration.html'));
});

app.get('/live-schedule', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'live-schedule.html'));
});

app.get('/live-schedule/:clientId/:eventId', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'live-schedule.html'));
});

app.get('/umpire-management', requireLogin, requireAdvancedPage, (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'umpire-management.html'));
});

app.get('/warmup-monitor', function(req, res, next) {
  if (publicLiveScoreRing(req)) return next();
  requireLogin(req, res, function() {
    requireAdvancedPage(req, res, next);
  });
}, (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'warmup-monitor.html'));
});

app.get('/digital-id/:clientId/:eventId', (req, res) => {
  res.set({
    'Cache-Control': 'no-store, no-cache, must-revalidate, private',
    Pragma: 'no-cache',
    Expires: '0',
    'X-Robots-Tag': 'noindex, nofollow, noarchive'
  });
  res.sendFile(path.join(__dirname, 'html', 'digital-id.html'));
});

app.get('/privacy', (req, res) => {
  res.sendFile(path.join(__dirname, 'html', 'privacy.html'));
});

app.get('/terms', (req, res) => {
  res.sendFile(path.join(__dirname, 'html', 'terms.html'));
});

app.get('/logout', (req, res) => {
  const username = req.session.username || null;
  const clientName = req.session.clientName || null;
  insertLog(username, { action: 'logout', client: clientName }, req.ip);
  req.session.destroy(() => {
    res.redirect('/');
  });
});





// api routes for grid data
app.get('/api/grid-data', requireLogin, (req, res) => {
  const clientId = req.session.clientId;

  const sql = 'CALL sp_pub_grid_appinstances(?)';
  db.query(sql, [clientId], (err, results) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Database error' });
    }
    res.json(results[0]); // assuming single result set
  });
});

const PORTAL_LANG_CODES = ['en', 'es', 'fr', 'it', 'ja', 'pl', 'nl', 'ms', 'ru', 'am'];

function normalizePortalLanguage(value) {
  const code = String(value || '').trim().toLowerCase();
  return PORTAL_LANG_CODES.includes(code) ? code : null;
}

let clientsPreferredLanguagePromise = null;
function ensureClientsPreferredLanguageColumn() {
  if (!clientsPreferredLanguagePromise) {
    clientsPreferredLanguagePromise = (async () => {
      const columns = await queryAsync(
        `SELECT COLUMN_NAME AS name
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'clients'
           AND COLUMN_NAME = 'preferred_language'`
      );
      if (!(columns || []).length) {
        await queryAsync(
          "ALTER TABLE clients ADD COLUMN preferred_language VARCHAR(8) NULL DEFAULT 'en'"
        );
      }
    })().catch((err) => {
      clientsPreferredLanguagePromise = null;
      throw err;
    });
  }
  return clientsPreferredLanguagePromise;
}

let eventsResultsVisibleColumnPromise = null;
function ensureEventsResultsVisibleColumn() {
  if (!eventsResultsVisibleColumnPromise) {
    eventsResultsVisibleColumnPromise = (async () => {
      const columns = await queryAsync(
        `SELECT COLUMN_NAME AS name
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'events'
           AND COLUMN_NAME = 'results_visible'`
      );
      if (!(columns || []).length) {
        await queryAsync(
          'ALTER TABLE events ADD COLUMN results_visible TINYINT(1) NOT NULL DEFAULT 0'
        );
      }
    })().catch((err) => {
      eventsResultsVisibleColumnPromise = null;
      throw err;
    });
  }
  return eventsResultsVisibleColumnPromise;
}

function getClientPreferredLanguage(clientId) {
  return ensureClientsPreferredLanguageColumn().then(() => {
    if (clientId == null || clientId === '') return 'en';
    return queryAsync(
      'SELECT preferred_language FROM clients WHERE id = ? LIMIT 1',
      [clientId]
    ).then((rows) => {
      const code = normalizePortalLanguage(rows && rows[0] && rows[0].preferred_language);
      return code || 'en';
    });
  });
}

function setClientPreferredLanguage(clientId, language) {
  const code = normalizePortalLanguage(language);
  if (!code) {
    return Promise.reject(Object.assign(new Error('Invalid language'), { status: 400 }));
  }
  if (clientId == null || clientId === '') {
    return Promise.reject(Object.assign(new Error('Client required'), { status: 400 }));
  }
  return ensureClientsPreferredLanguageColumn().then(() =>
    queryAsync(
      'UPDATE clients SET preferred_language = ? WHERE id = ?',
      [code, clientId]
    ).then(() => code)
  );
}

// profile endpoint to return current client's profile info
app.get('/api/profile', requireLogin, (req, res) => {
  const username = req.session.username || null;
  const clientId = req.session.clientId;

  lookupUserFlags(username, clientId, (flags) => {
    req.session.principleUser = flags.principleUser;
    getClientPreferredLanguage(clientId)
      .then((preferredLanguage) => {
        res.json({
          clientName: req.session.clientName || null,
          clientId: clientId || null,
          username: username,
          principleUser: flags.principleUser,
          timezone: req.session.timezone || null,
          preferredLanguage: preferredLanguage
        });
      })
      .catch((err) => {
        console.error(err);
        res.json({
          clientName: req.session.clientName || null,
          clientId: clientId || null,
          username: username,
          principleUser: flags.principleUser,
          timezone: req.session.timezone || null,
          preferredLanguage: 'en'
        });
      });
  });
});

function isValidIanaTimeZone(value) {
  if (!value || typeof value !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch (_) {
    return false;
  }
}

app.post('/api/profile/timezone', requireLogin, (req, res) => {
  const timezone = toNullableString(req.body && req.body.timezone, 64);
  if (!timezone || !isValidIanaTimeZone(timezone)) {
    return res.status(400).json({ error: 'A valid IANA timezone is required.' });
  }
  req.session.timezone = timezone;
  res.json({ ok: true, timezone });
});

app.post('/api/profile/language', requireLogin, (req, res) => {
  const language = normalizePortalLanguage(req.body && req.body.language);
  if (!language) {
    return res.status(400).json({ error: 'A valid language code is required.' });
  }
  setClientPreferredLanguage(req.session.clientId, language)
    .then((code) => {
      req.session.preferredLanguage = code;
      res.json({ ok: true, language: code });
    })
    .catch((err) => {
      console.error(err);
      const status = err && err.status ? err.status : 500;
      res.status(status).json({
        error: status === 400 ? err.message : 'Unable to save language preference.'
      });
    });
});

// Public event registration — stateless; no session data stored per user
app.get('/api/registration/events', registrationApiLimiter, (req, res) => {
  fetchPublicRegistrationEvents((err, events) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to load events. Please try again shortly.' });
    }
    res.json(events);
  });
});

app.get('/api/registration/teams', registrationApiLimiter, (req, res) => {
  const sql = `
    SELECT category, name FROM (
      SELECT
        'country' AS category,
        COALESCE(NULLIF(TRIM(common_name), ''), name) AS name,
        sort_order
      FROM teams_country
      WHERE active = 1
      UNION ALL
      SELECT 'club' AS category, name, sort_order FROM teams_club WHERE active = 1
      UNION ALL
      SELECT 'province' AS category, name, sort_order FROM teams_province WHERE active = 1
    ) AS teams
    ORDER BY
      CASE category
        WHEN 'country' THEN 1
        WHEN 'club' THEN 2
        WHEN 'province' THEN 3
        ELSE 4
      END,
      sort_order,
      name
  `;

  db.query(sql, (err, rows) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to load teams. Please try again shortly.' });
    }

    const clubs = [];
    const provinces = [];
    const countries = [];
    (rows || []).forEach((row) => {
      const name = String(row.name || '').trim();
      if (!name) return;
      if (row.category === 'club') clubs.push(name);
      else if (row.category === 'province') provinces.push(name);
      else if (row.category === 'country') countries.push(name);
    });

    res.json({ clubs, provinces, countries });
  });
});

app.get('/api/registration/events/:id/poster', registrationApiLimiter, (req, res) => {
  const eventId = req.params.id;
  
  const sql = 'SELECT event_poster FROM events WHERE id = ?';
  db.query(sql, [eventId], (err, results) => {
    if (err) {
      console.error(err);
      return res.status(500).send('Error loading poster');
    }
    
    if (!results || results.length === 0 || !results[0].event_poster) {
      return res.status(404).send('Poster not found');
    }

    // Registration page appends ?v=CRC32 so poster updates bust browser cache.
    res.set('Content-Type', 'image/png');
    res.set('Cache-Control', 'public, max-age=86400');
    res.send(results[0].event_poster);
  });
});

app.get('/api/registration/events/:id/waiver', registrationApiLimiter, (req, res) => {
  const eventId = toNullableString(req.params.id, 45);
  if (!eventId) {
    return res.status(400).json({ error: 'Event id is required.' });
  }

  verifyEventEligibleForPublicRegistration(eventId, (err, isEligible) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to load waiver. Please try again shortly.' });
    }
    if (!isEligible) {
      return res.status(404).json({ error: 'Waiver not found.' });
    }

    const sql = `
      SELECT
        waiver_text,
        CASE
          WHEN waiver_required = 1 AND LENGTH(TRIM(COALESCE(waiver_text, ''))) > 0 THEN 1
          ELSE 0
        END AS waiver_required
      FROM events
      WHERE id = ?
    `;
    db.query(sql, [eventId], (queryErr, results) => {
      if (queryErr) {
        console.error(queryErr);
        return res.status(500).json({ error: 'Unable to load waiver. Please try again shortly.' });
      }
      if (!results || !results.length) {
        return res.status(404).json({ error: 'Waiver not found.' });
      }

      const row = results[0];
      const waiverText = row.waiver_text || null;
      if (!waiverText || !String(waiverText).trim()) {
        return res.status(404).json({ error: 'Waiver not found.' });
      }

      res.json({
        waiverText: String(waiverText),
        waiverRequired: Number(row.waiver_required) === 1
      });
    });
  });
});

const { createStore: createDivisionStore } = require('./lib/division-tool/store');
const { buildPdfFilesFromState } = require('./lib/division-tool/draws-pdf');
const { buildAllResultsPdf } = require('./lib/division-tool/results-pdf');
const { ALL_DRAWS_PDF_FILENAME, ALL_RESULTS_PDF_FILENAME } = require('./lib/division-tool/constants');
const registrationDivisionStore = createDivisionStore(db);

function catalogHasDrawAthletes(drawsState) {
  return !!(drawsState && Array.isArray(drawsState.catalog)
    && drawsState.catalog.some((entry) => Number(entry.athlete_count || 0) > 0));
}

function safeResultsPdfFilename(eventName, fallback) {
  const cleaned = String(eventName || '')
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .slice(0, 100)
    .trim();
  const base = cleaned || String(fallback || 'results');
  return base.toLowerCase().endsWith('.pdf') ? base : `${base}.pdf`;
}

function loadPublicRegistrationEventMeta(eventId, callback) {
  ensureEventsResultsVisibleColumn()
    .then(() => {
      const sql = `
        SELECT id, client_id, event_name, results_visible,
               DATE_FORMAT(event_date_end, '%Y-%m-%d') AS event_date_end
        FROM events
        WHERE id = ?
          AND active = 1
        LIMIT 1
      `;
      db.query(sql, [eventId], (err, results) => {
        if (err) return callback(err);
        if (!results || !results.length) return callback(null, null);
        const row = results[0];
        callback(null, {
          id: String(row.id),
          clientId: String(row.client_id || '').trim(),
          eventName: row.event_name || '',
          eventDateEnd: row.event_date_end || null,
          resultsVisible: Number(row.results_visible) === 1
        });
      });
    })
    .catch((ensureErr) => callback(ensureErr));
}

app.get('/api/registration/events/:id/resources', registrationApiLimiter, async (req, res) => {
  const eventId = toNullableString(req.params.id, 45);
  if (!eventId) {
    return res.status(400).json({ error: 'Event id is required.' });
  }

  loadPublicRegistrationEventMeta(eventId, async (err, eventMeta) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to load event resources. Please try again shortly.' });
    }
    if (!eventMeta || !eventMeta.clientId) {
      return res.status(404).json({ error: 'Event not found.' });
    }

    try {
      const loaded = await registrationDivisionStore.loadDraws(eventId, eventMeta.clientId);
      const hasDraws = catalogHasDrawAthletes(loaded && loaded.state);
      const schedule = await registrationDivisionStore.loadPublicSchedule(eventMeta.clientId, eventId);
      const hasSchedule = !!(schedule && schedule.state);
      let hasResults = false;
      if (eventMeta.resultsVisible) {
        const resultsMeta = await registrationDivisionStore.getDrawResultsMeta(eventId, eventMeta.clientId);
        hasResults = !!(resultsMeta && Number(resultsMeta.resultCount) > 0);
      }

      res.json({
        eventId: eventMeta.id,
        clientId: eventMeta.clientId,
        hasDraws,
        hasSchedule,
        hasResults,
        drawsPdfUrl: hasDraws
          ? `/api/registration/events/${encodeURIComponent(eventMeta.id)}/draws.pdf`
          : null,
        digitalIdUrl: hasDraws
          ? `/digital-id/${encodeURIComponent(eventMeta.clientId)}/${encodeURIComponent(eventMeta.id)}`
          : null,
        liveScheduleUrl: hasSchedule
          ? `/live-schedule/${encodeURIComponent(eventMeta.clientId)}/${encodeURIComponent(eventMeta.id)}`
          : null,
        resultsPdfUrl: hasResults
          ? `/api/registration/events/${encodeURIComponent(eventMeta.id)}/results.pdf`
          : null,
        eventDateEnd: eventMeta.eventDateEnd || null,
        liveScoreRings: hasDraws && liveScoresStillVisible(eventMeta.eventDateEnd)
          ? liveScoreRingLinks(eventMeta.id, parseScheduleRingCount(schedule && schedule.state))
          : []
      });
    } catch (loadErr) {
      console.error(loadErr);
      res.status(500).json({ error: 'Unable to load event resources. Please try again shortly.' });
    }
  });
});

app.get('/api/registration/events/:id/draws.pdf', registrationApiLimiter, (req, res) => {
  const eventId = toNullableString(req.params.id, 45);
  if (!eventId) {
    return res.status(400).json({ error: 'Event id is required.' });
  }

  loadPublicRegistrationEventMeta(eventId, async (err, eventMeta) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to load draws. Please try again shortly.' });
    }
    if (!eventMeta || !eventMeta.clientId) {
      return res.status(404).json({ error: 'Draws not found.' });
    }

    try {
      const loaded = await registrationDivisionStore.loadDraws(eventId, eventMeta.clientId);
      const drawsState = loaded && loaded.state;
      if (!catalogHasDrawAthletes(drawsState)) {
        return res.status(404).json({ error: 'Draws not found.' });
      }

      const pdfFiles = await buildPdfFilesFromState(drawsState, { eventName: eventMeta.eventName || '' });
      const pdfBuffer = pdfFiles && pdfFiles[ALL_DRAWS_PDF_FILENAME];
      if (!pdfBuffer || !pdfBuffer.length) {
        return res.status(404).json({ error: 'Draws not found.' });
      }

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${ALL_DRAWS_PDF_FILENAME}"`);
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.send(pdfBuffer);
    } catch (pdfErr) {
      console.error(pdfErr);
      res.status(500).json({ error: 'Unable to build draws PDF. Please try again shortly.' });
    }
  });
});

app.get('/api/registration/events/:id/results.pdf', registrationApiLimiter, (req, res) => {
  const eventId = toNullableString(req.params.id, 45);
  if (!eventId) {
    return res.status(400).json({ error: 'Event id is required.' });
  }

  loadPublicRegistrationEventMeta(eventId, async (err, eventMeta) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to load results. Please try again shortly.' });
    }
    if (!eventMeta || !eventMeta.clientId || !eventMeta.resultsVisible) {
      return res.status(404).json({ error: 'Results not found.' });
    }

    try {
      const results = await registrationDivisionStore.loadDrawResults(eventId, eventMeta.clientId);
      if (!results || !results.length) {
        return res.status(404).json({ error: 'Results not found.' });
      }

      const pdfBuffer = await buildAllResultsPdf(results, { eventName: eventMeta.eventName || '' });
      if (!pdfBuffer || !pdfBuffer.length) {
        return res.status(404).json({ error: 'Results not found.' });
      }

      const filename = safeResultsPdfFilename(
        eventMeta.eventName ? `${eventMeta.eventName}_results` : ALL_RESULTS_PDF_FILENAME,
        `event_${eventId}_results`
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${filename.replace(/"/g, '')}"`);
      res.setHeader('Cache-Control', 'private, max-age=60');
      res.send(pdfBuffer);
    } catch (pdfErr) {
      console.error(pdfErr);
      res.status(500).json({ error: 'Unable to build results PDF. Please try again shortly.' });
    }
  });
});

app.post('/api/registration/submit', registrationSubmitLimiter, (req, res) => {
  const body = req.body || {};
  const eventId = toNullableString(body.eventId, 45);
  const role = toNullableString(body.role, 45);
  const firstName = toNullableString(body.firstName, 100);
  let lastName = toNullableString(body.lastName, 100);

  if (!eventId) {
    return res.status(400).json({ error: 'Please select an event.' });
  }
  if (!role || !ALLOWED_ROLES.includes(role.toLowerCase())) {
    return res.status(400).json({ error: 'Please select a valid role.' });
  }
  if (!firstName || !lastName) {
    return res.status(400).json({ error: 'First name and last name are required.' });
  }

  const roleKey = role.toLowerCase();
  const isAthlete = roleKey === 'athlete';
  const isTeam = roleKey === 'team';
  const contactEmail = toNullableString(body.contactEmail, 100);
  if (!contactEmail || !isValidEmail(contactEmail)) {
    return res.status(400).json({ error: 'A valid email address is required.' });
  }
  let dob = null;
  let rank = null;
  let gender = null;
  let weightKg = null;
  let heightCm = null;
  let teamNameOrCountry = null;
  let umpirePreferredRole = null;
  let umpireClass = null;
  const eventFlags = {};
  let otherEvents = null;

  function yearsAgoDate(years) {
    const date = new Date();
    date.setFullYear(date.getFullYear() - Number(years));
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  if (isAthlete) {
    dob = toNullableDate(body.dob);
    if (!dob) {
      return res.status(400).json({ error: 'Please enter a valid date of birth. The day, month, or year is not correct.' });
    }

    rank = toNullableString(body.rank, 8);
    if (!rank) {
      return res.status(400).json({ error: 'Rank is required.' });
    }

    gender = toNullableString(body.gender, 1);
    if (!gender || !['M', 'F', 'm', 'f'].includes(gender)) {
      return res.status(400).json({ error: 'Gender is required.' });
    }
    gender = gender.toUpperCase();

    weightKg = toNullableDecimal(body.weightKg);
    heightCm = toNullableDecimal(body.heightCm);
    if (weightKg == null || heightCm == null) {
      return res.status(400).json({ error: 'Weight and height are required.' });
    }

    teamNameOrCountry = toNullableString(body.teamNameOrCountry, 100);
    if (!teamNameOrCountry) {
      return res.status(400).json({ error: 'Team name or country is required.' });
    }

    ATHLETE_EVENT_FIELDS.forEach((field) => {
      eventFlags[field] = toTinyIntFlag(body[field]);
    });
    // Team division events are registered via the team role only.
    ['teamPatterns', 'teamSparring', 'teamSpecialTechnique', 'teamPowerTest', 'preArrangedSparring']
      .forEach((field) => { eventFlags[field] = 0; });

    const parsedOtherEvents = parseOtherEventsValue(body.otherEvents);
    if (parsedOtherEvents && parsedOtherEvents.error) {
      return res.status(400).json({ error: parsedOtherEvents.error });
    }
    otherEvents = parsedOtherEvents || null;

    const hasSelectedEvent = ATHLETE_EVENT_FIELDS.some((field) => eventFlags[field] === 1)
      || !!otherEvents;
    if (!hasSelectedEvent) {
      return res.status(400).json({ error: 'Please select at least one event.' });
    }
  } else if (isTeam) {
    gender = toNullableString(body.gender, 1);
    if (!gender || !['M', 'F', 'X', 'm', 'f', 'x'].includes(gender)) {
      return res.status(400).json({ error: 'Gender is required (m, f, or mixed).' });
    }
    gender = gender.toUpperCase();

    const ageRange = String(body.ageRange || '').trim().toLowerCase();
    const ageYears = { 'pre-junior': 13, junior: 16, adult: 25 }[ageRange];
    if (!ageYears) {
      return res.status(400).json({ error: 'Age range is required (pre-junior, junior, or adult).' });
    }
    dob = yearsAgoDate(ageYears);

    const rankBand = String(body.rankBand || '').trim().toLowerCase();
    if (rankBand === 'gup') rank = '1st gup';
    else if (rankBand === 'dan') rank = '1st dan';
    else {
      return res.status(400).json({ error: 'Rank is required (gup or dan).' });
    }

    teamNameOrCountry = firstName;
    weightKg = null;
    heightCm = null;

    ATHLETE_EVENT_FIELDS.forEach((field) => {
      eventFlags[field] = toTinyIntFlag(body[field]);
    });
    ['individualPatterns', 'individualSparring', 'individualSpecialTechnique', 'individualPowerTest']
      .forEach((field) => { eventFlags[field] = 0; });

    const parsedTeamOtherEvents = parseOtherEventsValue(body.otherEvents);
    if (parsedTeamOtherEvents && parsedTeamOtherEvents.error) {
      return res.status(400).json({ error: parsedTeamOtherEvents.error });
    }
    otherEvents = parsedTeamOtherEvents || null;

    const hasSelectedTeamEvent = ['teamPatterns', 'teamSparring', 'teamSpecialTechnique', 'teamPowerTest', 'preArrangedSparring']
      .some((field) => eventFlags[field] === 1) || !!otherEvents;
    if (!hasSelectedTeamEvent) {
      return res.status(400).json({ error: 'Please select at least one event.' });
    }

    const membersParsed = parseTeamMemberLastNames(lastName);
    if (membersParsed.error) {
      return res.status(400).json({ error: membersParsed.error });
    }
    // first_name = team name; last_name = "(member, member, ...)"
    lastName = membersParsed.value;
  } else if (roleKey === 'coach' || roleKey === 'umpire') {
    dob = toNullableDate(body.dob);
    if (!dob) {
      return res.status(400).json({ error: 'Please enter a valid date of birth. The day, month, or year is not correct.' });
    }

    rank = toNullableString(body.rank, 8);
    if (!rank) {
      return res.status(400).json({ error: 'Rank is required.' });
    }

    gender = toNullableString(body.gender, 1);
    if (!gender || !['M', 'F', 'm', 'f'].includes(gender)) {
      return res.status(400).json({ error: 'Gender is required.' });
    }
    gender = gender.toUpperCase();

    teamNameOrCountry = toNullableString(body.teamNameOrCountry, 100);
    if (!teamNameOrCountry) {
      return res.status(400).json({ error: 'Team name or country is required.' });
    }

    if (roleKey === 'umpire') {
      umpirePreferredRole = normalizeUmpirePreferredRole(body.umpirePreferredRole);
      if (!umpirePreferredRole) {
        return res.status(400).json({ error: 'Preferred role is required.' });
      }
      umpireClass = normalizeUmpireClass(body.umpireClass);
      if (!umpireClass) {
        return res.status(400).json({ error: 'Umpire class is required.' });
      }
    }

    ATHLETE_EVENT_FIELDS.forEach((field) => {
      eventFlags[field] = 0;
    });
  } else {
    ATHLETE_EVENT_FIELDS.forEach((field) => {
      eventFlags[field] = 0;
    });
  }

  verifyEventEligibleForPublicRegistration(eventId, (err, isEligible) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to verify event. Please try again shortly.' });
    }

    if (!isEligible) {
      return res.status(400).json({ error: 'Selected event is not open for registration.' });
    }

    const waiverSql = `
      SELECT
        waiver_text,
        CASE
          WHEN LENGTH(TRIM(COALESCE(waiver_text, ''))) > 0 THEN 1
          ELSE 0
        END AS waiver_required
      FROM events
      WHERE id = ?
    `;

    db.query(waiverSql, [eventId], (waiverErr, waiverRows) => {
      if (waiverErr) {
        console.error(waiverErr);
        return res.status(500).json({ error: 'Unable to verify event waiver. Please try again shortly.' });
      }

      const waiverRow = waiverRows && waiverRows[0];
      const waiverRequired = waiverRow && Number(waiverRow.waiver_required) === 1;
      const clientAccepted = toTinyIntFlag(body.waiverAccepted) === 1;

      if (waiverRequired && !clientAccepted) {
        return res.status(400).json({ error: 'You must accept the event waiver before registering.' });
      }

      const waiverAccepted = waiverRequired && clientAccepted ? 1 : 0;

      // Teams compete — store as athlete so they are included in competition tooling
      const storedRole = isTeam ? 'athlete' : roleKey;

      const sql = 'INSERT INTO registration (event_id, active, role, contact_email, first_name, last_name, dob, `rank`, gender, weight_kg, height_cm, team_name_or_country, individual_patterns, individual_sparring, individual_special_technique, individual_power_test, team_patterns, team_sparring, team_special_technique, team_power_test, pre_arranged_sparring, other_events, waiver_accepted, waiver_accepted_at, umpire_preferred_role, umpire_class) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';

      const params = [
        eventId,
        '1',
        storedRole,
        contactEmail,
        firstName,
        lastName,
        dob,
        rank,
        gender,
        weightKg,
        heightCm,
        teamNameOrCountry,
        eventFlags.individualPatterns,
        eventFlags.individualSparring,
        eventFlags.individualSpecialTechnique,
        eventFlags.individualPowerTest,
        eventFlags.teamPatterns,
        eventFlags.teamSparring,
        eventFlags.teamSpecialTechnique,
        eventFlags.teamPowerTest,
        eventFlags.preArrangedSparring,
        otherEvents,
        waiverAccepted,
        waiverAccepted ? new Date() : null,
        umpirePreferredRole,
        umpireClass
      ];

      ensureRegistrationUmpireColumns().then(() => {
        db.query(sql, params, (insertErr, insertResult) => {
          if (insertErr) {
            console.error(insertErr);
            const sqlMessage = String(insertErr.sqlMessage || '').toLowerCase();
            if (insertErr.code === 'ER_TRUNCATED_WRONG_VALUE' && sqlMessage.includes('dob')) {
              return res.status(400).json({ error: 'Please enter a valid date of birth. The day, month, or year is not correct.' });
            }
            return res.status(500).json({ error: 'Unable to save registration. Please try again shortly.' });
          }

          insertLog(null, {
            action: 'event_registration_submit',
            page: 'registration',
            eventId: eventId,
            role: storedRole,
            registrationSourceRole: roleKey,
            registrationId: insertResult.insertId || null,
            waiverAccepted: waiverAccepted
          }, req.ip);

          res.json({
            success: true,
            registrationId: insertResult.insertId || null
          });
        });
      }).catch((ensureErr) => {
        console.error(ensureErr);
        res.status(500).json({ error: 'Unable to save registration. Please try again shortly.' });
      });
    });
  });
});

// Public interaction logs are limited to unauthenticated entry pages.
app.post('/api/public-log', publicLogLimiter, (req, res) => {
  const interaction = req.body.interaction || {};
  const publicPages = ['index', 'login', 'signup', 'registration_successful', 'registration', 'live-schedule', 'pricing', 'payments'];

  if (!publicPages.includes(interaction.page)) {
    return res.status(403).json({ error: 'Public logging is not allowed for this page' });
  }

  insertLog(null, interaction, req.ip);
  res.json({ ok: true });
});

// API endpoint to log authenticated client-side interactions
app.post('/api/log', requireLogin, (req, res) => {
  const interaction = req.body.interaction || {};
  insertLog(req.session.username, interaction, req.ip);
  res.json({ ok: true });
});

// API endpoint to list release notes HTML files
app.get('/api/release-notes-list', requireLogin, (req, res) => {
  const notesDir = path.join(__dirname, 'html', 'release_notes');
  fs.readdir(notesDir, (err, files) => {
    if (err) {
      return res.json([]);
    }
    const htmlFiles = files.filter(f => f.endsWith('.html'));
    res.json(htmlFiles);
  });
});

// API endpoint to list events owned by the authenticated client
app.get('/api/client-events', requireLogin, (req, res) => {
  const clientId = req.session.clientId;
  const sql = 'SELECT id, active, event_name, event_date_start, event_date_end, registration_open_date, registration_close_date, event_location, event_events, event_link, event_contact, LENGTH(event_poster) > 0 AS has_poster, waiver_required, waiver_text, results_visible FROM events WHERE client_id = ?';

  ensureEventsResultsVisibleColumn()
    .then(() => {
      db.query(sql, [clientId], (err, results) => {
        if (err) {
          console.error(err);
          return res.status(500).json({ error: 'Unable to load events. Please try again shortly.' });
        }
        res.json(sortClientEvents(results));
      });
    })
    .catch((ensureErr) => {
      console.error(ensureErr);
      res.status(500).json({ error: 'Unable to load events. Please try again shortly.' });
    });
});

// API endpoint to toggle whether saved results are visible on the public event tile
app.post('/api/client-events/:eventId/results-visibility', requireLogin, (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  const body = req.body || {};
  const rawValue = Object.prototype.hasOwnProperty.call(body, 'resultsVisible')
    ? body.resultsVisible
    : body.visible;
  const validValue = rawValue === true || rawValue === false
    || rawValue === 1 || rawValue === 0
    || rawValue === '1' || rawValue === '0'
    || rawValue === 'true' || rawValue === 'false';
  if (!validValue) {
    return res.status(400).json({ error: 'Please provide a valid results visibility setting.' });
  }
  const resultsVisible = toTinyIntFlag(rawValue);

  ensureEventsResultsVisibleColumn().then(() => {
    verifyClientOwnsEvent(clientId, eventId, (verifyErr, ownsEvent) => {
      if (verifyErr) {
        console.error(verifyErr);
        return res.status(500).json({ error: 'Unable to verify event ownership. Please try again shortly.' });
      }
      if (!ownsEvent) {
        return res.status(403).json({ error: 'You do not have permission to edit this event.' });
      }

      db.query(
        'UPDATE events SET results_visible = ? WHERE id = ? AND client_id = ?',
        [resultsVisible, eventId, clientId],
        (updateErr) => {
          if (updateErr) {
            console.error(updateErr);
            return res.status(500).json({ error: 'Unable to update results visibility. Please try again shortly.' });
          }

          insertLog(req.session.username, {
            action: 'event_results_visibility',
            page: 'landing',
            eventId: eventId,
            resultsVisible: resultsVisible
          }, req.ip);

          res.json({ success: true, resultsVisible: resultsVisible });
        }
      );
    });
  }).catch((ensureErr) => {
    console.error(ensureErr);
    res.status(500).json({ error: 'Unable to update results visibility. Please try again shortly.' });
  });
});

// API endpoint to update an event owned by the authenticated client
app.post('/api/client-events/:eventId', requireLogin, upload.single('eventPoster'), (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  const body = req.body || {};
  
  const eventName = toNullableString(body.eventName, 100);
  const eventDateStart = toNullableDate(body.eventDateStart);
  const eventDateEnd = toNullableDate(body.eventDateEnd);
  const registrationOpenDate = toNullableDate(body.registrationOpenDate);
  const registrationCloseDate = toNullableDate(body.registrationCloseDate);
  const eventLocation = toNullableString(body.eventLocation, 100);
  const eventLink = toNullableString(body.eventLink, 255);
  const eventContact = toNullableString(body.eventContact, 100);
  const parsedWaiver = parseWaiverFields(body);
  if (parsedWaiver.error) {
    return res.status(400).json({ error: parsedWaiver.error });
  }
  const waiverText = parsedWaiver.waiverText;
  const waiverRequired = parsedWaiver.waiverRequired;
  
  let parsedEventEvents;
  try {
    parsedEventEvents = parseEventEventsValue(body.eventEvents ? JSON.parse(body.eventEvents) : null);
  } catch (e) {
    parsedEventEvents = parseEventEventsValue(body.eventEvents);
  }
  if (parsedEventEvents && parsedEventEvents.error) {
    return res.status(400).json({ error: parsedEventEvents.error });
  }
  const eventEvents = parsedEventEvents;
  
  if (!eventName) {
    return res.status(400).json({ error: 'Event name is required.' });
  }
  if (!eventDateStart) {
    return res.status(400).json({ error: 'Event start date is required.' });
  }
  if (!eventDateEnd) {
    return res.status(400).json({ error: 'Event end date is required.' });
  }
  if (!registrationOpenDate) {
    return res.status(400).json({ error: 'Registration open date is required.' });
  }
  if (!registrationCloseDate) {
    return res.status(400).json({ error: 'Registration close date is required.' });
  }
  if (!eventLocation) {
    return res.status(400).json({ error: 'Event location is required.' });
  }
  
  const verifySQL = 'SELECT id FROM events WHERE id = ? AND client_id = ?';
  db.query(verifySQL, [eventId, clientId], (err, eventResults) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to verify event ownership. Please try again shortly.' });
    }
    
    if (!eventResults || eventResults.length === 0) {
      return res.status(403).json({ error: 'You do not have permission to edit this event.' });
    }
    
    const eventPoster = req.file ? req.file.buffer : null;
    
    let sql, params;
    if (eventPoster) {
      sql = 'UPDATE events SET active = 0, event_name = ?, event_date_start = ?, event_date_end = ?, registration_open_date = ?, registration_close_date = ?, event_location = ?, event_events = ?, event_link = ?, event_contact = ?, event_poster = ?, waiver_required = ?, waiver_text = ? WHERE id = ? AND client_id = ?';
      params = [eventName, eventDateStart, eventDateEnd, registrationOpenDate, registrationCloseDate, eventLocation, eventEvents, eventLink, eventContact, eventPoster, waiverRequired, waiverText, eventId, clientId];
    } else {
      sql = 'UPDATE events SET active = 0, event_name = ?, event_date_start = ?, event_date_end = ?, registration_open_date = ?, registration_close_date = ?, event_location = ?, event_events = ?, event_link = ?, event_contact = ?, waiver_required = ?, waiver_text = ? WHERE id = ? AND client_id = ?';
      params = [eventName, eventDateStart, eventDateEnd, registrationOpenDate, registrationCloseDate, eventLocation, eventEvents, eventLink, eventContact, waiverRequired, waiverText, eventId, clientId];
    }
    
    db.query(sql, params, (updateErr) => {
      if (updateErr) {
        console.error(updateErr);
        return res.status(500).json({ error: 'Unable to update event. Please try again shortly.' });
      }
      
      insertLog(req.session.username, {
        action: 'event_update_request',
        page: 'landing',
        eventName: eventName,
        eventId: eventId
      }, req.ip);
      
      res.json({
        success: true,
        message: 'Event updated successfully. It will be reviewed and reactivated, usually within 24-48 hours.'
      });
    });
  });
});

const REGISTRATION_EVENT_FLAG_COLUMNS = [
  'individual_patterns',
  'individual_sparring',
  'individual_special_technique',
  'individual_power_test',
  'team_patterns',
  'team_sparring',
  'team_special_technique',
  'team_power_test',
  'pre_arranged_sparring'
];

function pickRegistrationField(body, snake, camel) {
  if (!body) return undefined;
  if (Object.prototype.hasOwnProperty.call(body, snake)) return body[snake];
  if (camel && Object.prototype.hasOwnProperty.call(body, camel)) return body[camel];
  return undefined;
}

function parseOrganizerRegistrationBody(body) {
  const source = body || {};
  const roleRaw = toNullableString(pickRegistrationField(source, 'role'), 45);
  const role = roleRaw ? roleRaw.toLowerCase() : null;
  if (!role || !ALLOWED_ROLES.includes(role)) {
    return { error: 'Please select a valid role.' };
  }
  const storedRole = role === 'team' ? 'athlete' : role;

  const firstName = toNullableString(pickRegistrationField(source, 'first_name', 'firstName'), 100);
  const lastName = toNullableString(pickRegistrationField(source, 'last_name', 'lastName'), 100);
  const contactEmail = toNullableString(pickRegistrationField(source, 'contact_email', 'contactEmail'), 100);

  if (!firstName || !lastName) {
    return { error: 'First name and last name are required.' };
  }
  if (!contactEmail || !isValidEmail(contactEmail)) {
    return { error: 'A valid email address is required.' };
  }

  let gender = toNullableString(pickRegistrationField(source, 'gender'), 1);
  if (gender) {
    gender = gender.toUpperCase();
    if (!['M', 'F', 'X'].includes(gender)) {
      return { error: 'Gender must be M, F, or X.' };
    }
  }

  const parsedOtherEvents = parseOtherEventsValue(
    pickRegistrationField(source, 'other_events', 'otherEvents')
  );
  if (parsedOtherEvents && parsedOtherEvents.error) {
    return { error: parsedOtherEvents.error };
  }

  const eventFlags = {};
  REGISTRATION_EVENT_FLAG_COLUMNS.forEach((column) => {
    const camel = column.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
    eventFlags[column] = toTinyIntFlag(pickRegistrationField(source, column, camel));
  });

  const waiverAccepted = toTinyIntFlag(
    pickRegistrationField(source, 'waiver_accepted', 'waiverAccepted')
  );
  let waiverAcceptedAt = null;
  if (waiverAccepted) {
    waiverAcceptedAt = toNullableDateTime(
      pickRegistrationField(source, 'waiver_accepted_at', 'waiverAcceptedAt')
    ) || new Date();
  }

  let umpirePreferredRole = null;
  let umpireClass = null;
  if (role === 'umpire') {
    umpirePreferredRole = normalizeUmpirePreferredRole(
      pickRegistrationField(source, 'umpire_preferred_role', 'umpirePreferredRole')
    );
    if (!umpirePreferredRole) {
      return { error: 'Preferred role is required.' };
    }
    umpireClass = normalizeUmpireClass(
      pickRegistrationField(source, 'umpire_class', 'umpireClass')
    );
    if (!umpireClass) {
      return { error: 'Umpire class is required.' };
    }
  }

  return {
    role: storedRole,
    contactEmail,
    firstName,
    lastName,
    dob: toNullableDate(pickRegistrationField(source, 'dob')),
    rank: toNullableString(pickRegistrationField(source, 'rank'), 8),
    gender,
    weightKg: toNullableDecimal(pickRegistrationField(source, 'weight_kg', 'weightKg')),
    heightCm: toNullableDecimal(pickRegistrationField(source, 'height_cm', 'heightCm')),
    teamNameOrCountry: toNullableString(
      pickRegistrationField(source, 'team_name_or_country', 'teamNameOrCountry'),
      100
    ),
    eventFlags,
    otherEvents: parsedOtherEvents || null,
    waiverAccepted,
    waiverAcceptedAt,
    umpirePreferredRole,
    umpireClass
  };
}

function organizerRegistrationWriteParams(parsed) {
  return [
    parsed.role,
    parsed.contactEmail,
    parsed.firstName,
    parsed.lastName,
    parsed.dob,
    parsed.rank,
    parsed.gender,
    parsed.weightKg,
    parsed.heightCm,
    parsed.teamNameOrCountry,
    parsed.eventFlags.individual_patterns,
    parsed.eventFlags.individual_sparring,
    parsed.eventFlags.individual_special_technique,
    parsed.eventFlags.individual_power_test,
    parsed.eventFlags.team_patterns,
    parsed.eventFlags.team_sparring,
    parsed.eventFlags.team_special_technique,
    parsed.eventFlags.team_power_test,
    parsed.eventFlags.pre_arranged_sparring,
    parsed.otherEvents,
    parsed.waiverAccepted,
    parsed.waiverAcceptedAt,
    parsed.umpirePreferredRole || null,
    parsed.umpireClass || null
  ];
}

function parseRegistrationId(raw) {
  const id = Number(raw);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

function verifyClientOwnsEvent(clientId, eventId, callback) {
  const verifySQL = 'SELECT id FROM events WHERE id = ? AND client_id = ?';
  db.query(verifySQL, [eventId, clientId], (err, eventResults) => {
    if (err) {
      callback(err);
      return;
    }
    callback(null, !!(eventResults && eventResults.length > 0));
  });
}

// API endpoint to get registrations for a specific event owned by the authenticated client
app.get('/api/client-events/:eventId/registrations', requireLogin, (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;

  verifyClientOwnsEvent(clientId, eventId, (err, ownsEvent) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to verify event ownership. Please try again shortly.' });
    }

    if (!ownsEvent) {
      return res.status(403).json({ error: 'You do not have permission to view registrations for this event.' });
    }

    const sql = 'SELECT id, role, contact_email, first_name, last_name, dob, `rank`, gender, weight_kg, height_cm, team_name_or_country, individual_patterns, individual_sparring, individual_special_technique, individual_power_test, team_patterns, team_sparring, team_special_technique, team_power_test, pre_arranged_sparring, other_events, waiver_accepted, waiver_accepted_at, umpire_preferred_role, umpire_class FROM registration WHERE event_id = ?';

    ensureRegistrationUmpireColumns().then(() => {
      db.query(sql, [eventId], (queryErr, results) => {
        if (queryErr) {
          console.error(queryErr);
          return res.status(500).json({ error: 'Unable to load registrations. Please try again shortly.' });
        }
        res.json(sortRegistrations(results));
      });
    }).catch((ensureErr) => {
      console.error(ensureErr);
      res.status(500).json({ error: 'Unable to load registrations. Please try again shortly.' });
    });
  });
});

app.post('/api/client-events/:eventId/registrations', requireLogin, (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  const parsed = parseOrganizerRegistrationBody(req.body);
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  verifyClientOwnsEvent(clientId, eventId, (err, ownsEvent) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to verify event ownership. Please try again shortly.' });
    }

    if (!ownsEvent) {
      return res.status(403).json({ error: 'You do not have permission to add registrations for this event.' });
    }

    const sql = 'INSERT INTO registration (event_id, active, role, contact_email, first_name, last_name, dob, `rank`, gender, weight_kg, height_cm, team_name_or_country, individual_patterns, individual_sparring, individual_special_technique, individual_power_test, team_patterns, team_sparring, team_special_technique, team_power_test, pre_arranged_sparring, other_events, waiver_accepted, waiver_accepted_at, umpire_preferred_role, umpire_class) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
    const params = [eventId, '1'].concat(organizerRegistrationWriteParams(parsed));

    ensureRegistrationUmpireColumns().then(() => {
      db.query(sql, params, (insertErr, insertResult) => {
        if (insertErr) {
          console.error(insertErr);
          return res.status(500).json({ error: 'Unable to save registration. Please try again shortly.' });
        }

        insertLog(req.session.username, {
          action: 'organizer_registration_create',
          page: 'landing',
          eventId: eventId,
          registrationId: insertResult.insertId || null
        }, req.ip);

        res.json({
          success: true,
          id: insertResult.insertId || null
        });
      });
    }).catch((ensureErr) => {
      console.error(ensureErr);
      res.status(500).json({ error: 'Unable to save registration. Please try again shortly.' });
    });
  });
});

app.put('/api/client-events/:eventId/registrations/:registrationId', requireLogin, (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  const registrationId = parseRegistrationId(req.params.registrationId);
  if (!registrationId) {
    return res.status(400).json({ error: 'Invalid registration.' });
  }

  const parsed = parseOrganizerRegistrationBody(req.body);
  if (parsed.error) {
    return res.status(400).json({ error: parsed.error });
  }

  verifyClientOwnsEvent(clientId, eventId, (err, ownsEvent) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to verify event ownership. Please try again shortly.' });
    }

    if (!ownsEvent) {
      return res.status(403).json({ error: 'You do not have permission to update registrations for this event.' });
    }

    const sql = 'UPDATE registration SET role = ?, contact_email = ?, first_name = ?, last_name = ?, dob = ?, `rank` = ?, gender = ?, weight_kg = ?, height_cm = ?, team_name_or_country = ?, individual_patterns = ?, individual_sparring = ?, individual_special_technique = ?, individual_power_test = ?, team_patterns = ?, team_sparring = ?, team_special_technique = ?, team_power_test = ?, pre_arranged_sparring = ?, other_events = ?, waiver_accepted = ?, waiver_accepted_at = ?, umpire_preferred_role = ?, umpire_class = ? WHERE id = ? AND event_id = ?';
    const params = organizerRegistrationWriteParams(parsed).concat([registrationId, eventId]);

    ensureRegistrationUmpireColumns().then(() => {
      db.query(sql, params, (updateErr, updateResult) => {
        if (updateErr) {
          console.error(updateErr);
          return res.status(500).json({ error: 'Unable to update registration. Please try again shortly.' });
        }

        if (!updateResult || updateResult.affectedRows === 0) {
          return res.status(404).json({ error: 'Registration not found for this event.' });
        }

        insertLog(req.session.username, {
          action: 'organizer_registration_update',
          page: 'landing',
          eventId: eventId,
          registrationId: registrationId
        }, req.ip);

        res.json({ success: true, id: registrationId });
      });
    }).catch((ensureErr) => {
      console.error(ensureErr);
      res.status(500).json({ error: 'Unable to update registration. Please try again shortly.' });
    });
  });
});

app.delete('/api/client-events/:eventId/registrations/:registrationId', requireLogin, (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  const registrationId = parseRegistrationId(req.params.registrationId);
  if (!registrationId) {
    return res.status(400).json({ error: 'Invalid registration.' });
  }

  verifyClientOwnsEvent(clientId, eventId, (err, ownsEvent) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to verify event ownership. Please try again shortly.' });
    }

    if (!ownsEvent) {
      return res.status(403).json({ error: 'You do not have permission to delete registrations for this event.' });
    }

    const sql = 'DELETE FROM registration WHERE id = ? AND event_id = ?';
    db.query(sql, [registrationId, eventId], (deleteErr, deleteResult) => {
      if (deleteErr) {
        console.error(deleteErr);
        return res.status(500).json({ error: 'Unable to delete registration. Please try again shortly.' });
      }

      if (!deleteResult || deleteResult.affectedRows === 0) {
        return res.status(404).json({ error: 'Registration not found for this event.' });
      }

      insertLog(req.session.username, {
        action: 'organizer_registration_delete',
        page: 'landing',
        eventId: eventId,
        registrationId: registrationId
      }, req.ip);

      res.json({ success: true });
    });
  });
});

// API endpoint to create a new event request
app.post('/api/client-events', requireLogin, upload.single('eventPoster'), (req, res) => {
  const clientId = req.session.clientId;
  const body = req.body || {};
  
  const eventName = toNullableString(body.eventName, 100);
  const eventDateStart = toNullableDate(body.eventDateStart);
  const eventDateEnd = toNullableDate(body.eventDateEnd);
  const registrationOpenDate = toNullableDate(body.registrationOpenDate);
  const registrationCloseDate = toNullableDate(body.registrationCloseDate);
  const eventLocation = toNullableString(body.eventLocation, 100);
  const eventLink = toNullableString(body.eventLink, 255);
  const eventContact = toNullableString(body.eventContact, 100);
  const parsedWaiver = parseWaiverFields(body);
  if (parsedWaiver.error) {
    return res.status(400).json({ error: parsedWaiver.error });
  }
  const waiverText = parsedWaiver.waiverText;
  const waiverRequired = parsedWaiver.waiverRequired;
  
  let parsedEventEvents;
  try {
    parsedEventEvents = parseEventEventsValue(body.eventEvents ? JSON.parse(body.eventEvents) : null);
  } catch (e) {
    parsedEventEvents = parseEventEventsValue(body.eventEvents);
  }
  if (parsedEventEvents && parsedEventEvents.error) {
    return res.status(400).json({ error: parsedEventEvents.error });
  }
  const eventEvents = parsedEventEvents;
  
  // Validate required fields
  if (!eventName) {
    return res.status(400).json({ error: 'Event name is required.' });
  }
  if (!eventDateStart) {
    return res.status(400).json({ error: 'Event start date is required.' });
  }
  if (!eventDateEnd) {
    return res.status(400).json({ error: 'Event end date is required.' });
  }
  if (!registrationOpenDate) {
    return res.status(400).json({ error: 'Registration open date is required.' });
  }
  if (!registrationCloseDate) {
    return res.status(400).json({ error: 'Registration close date is required.' });
  }
  if (!eventLocation) {
    return res.status(400).json({ error: 'Event location is required.' });
  }
  
  const eventPoster = req.file ? req.file.buffer : null;
  
  const sql = 'INSERT INTO events (active, client_id, event_name, event_date_start, event_date_end, registration_open_date, registration_close_date, event_location, event_events, event_link, event_contact, event_poster, waiver_required, waiver_text) VALUES (0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
  
  const params = [
    clientId,
    eventName,
    eventDateStart,
    eventDateEnd,
    registrationOpenDate,
    registrationCloseDate,
    eventLocation,
    eventEvents,
    eventLink,
    eventContact,
    eventPoster,
    waiverRequired,
    waiverText
  ];
  
  db.query(sql, params, (err, result) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to create event. Please try again shortly.' });
    }
    
    insertLog(req.session.username, {
      action: 'event_creation_request',
      page: 'landing',
      eventName: eventName,
      eventId: result.insertId || null
    }, req.ip);
    
    res.json({
      success: true,
      eventId: result.insertId || null,
      message: 'Event created successfully. It will be reviewed and activated, usually within 24-48 hours.'
    });
  });
});









const {
  registerDivisionAdvancedRoutes,
  createRequirePrincipleUser
} = require('./lib/division-tool/routes');
const { registerLiveScheduleRoutes } = require('./lib/division-tool/live-schedule-routes');
const {
  displayDurationMinutes,
  createEmptyScheduleState,
  clampScheduleToBounds
} = require('./lib/division-tool/schedule');

const requirePrincipleUser = createRequirePrincipleUser(lookupUserFlags);

// Page-level organizer gate: redirects to /landing instead of returning JSON 403.
function requireAdvancedPage(req, res, next) {
  if (Number(req.session.principleUser) === 1) return next();
  lookupUserFlags(req.session.username, req.session.clientId, (flags) => {
    req.session.principleUser = flags.principleUser;
    if (Number(flags.principleUser) === 1) return next();
    res.redirect('/landing');
  });
}

registerDivisionAdvancedRoutes(app, db, {
  requireLogin,
  requirePrincipleUser,
  lookupUserFlags,
  lookupPrincipleUser
});

registerLiveScheduleRoutes(app, db, {
  requireLogin,
  requirePrincipleUser,
  liveScheduleLimiter,
  lookupUserFlags
});

function calendarYmd(value) {
  const match = String(value || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return null;
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function daysAfterEventEnd(endValue, now) {
  const end = calendarYmd(endValue);
  if (!end) return null;
  const today = now || new Date();
  const endUtc = Date.UTC(end.year, end.month - 1, end.day);
  const todayUtc = Date.UTC(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((todayUtc - endUtc) / 86400000);
}

function liveScoresStillVisible(endValue, now) {
  const daysAfter = daysAfterEventEnd(endValue, now);
  if (daysAfter == null) return true;
  return daysAfter <= 1;
}

function liveScoreRingLinks(eventId, ringCount) {
  const count = Math.max(0, Math.min(32, Math.floor(Number(ringCount) || 0)));
  const links = [];
  for (let ring = 1; ring <= count; ring += 1) {
    links.push({
      ringNumber: ring,
      url: '/warmup-monitor?eventId=' + encodeURIComponent(eventId) + '&ring=' + ring
    });
  }
  return links;
}

function publicLiveScoreRing(req) {
  const eventId = String((req.query && req.query.eventId) || '').trim();
  const ring = Math.floor(Number(req.query && req.query.ring));
  if (!eventId || !Number.isInteger(ring) || ring < 1 || ring > 32) return null;
  return { eventId: eventId, ring: ring };
}

function parseScheduleRingCount(stateJson) {
  let state = stateJson;
  if (typeof state === 'string') {
    try {
      state = JSON.parse(state);
    } catch (err) {
      return 0;
    }
  }
  if (!state || typeof state !== 'object') return 0;
  const n = Number(state.ring_count);
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.max(1, Math.min(32, Math.floor(n)));
}

function clampUmpireRingCount(value) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1) return 0;
  return Math.max(1, Math.min(32, n));
}

async function upsertScheduleRingCount(clientId, eventId, ringCount) {
  const n = clampUmpireRingCount(ringCount);
  if (n < 1) throw new Error('Ring count must be between 1 and 32.');
  const schedRows = await queryAsync(
    'SELECT state_json FROM schedules WHERE client_id = ? AND event_id = ? LIMIT 1',
    [clientId, eventId]
  );
  let state = schedRows && schedRows[0]
    ? parseJsonObject(schedRows[0].state_json)
    : null;
  if (!state || typeof state !== 'object' || Array.isArray(state) || !Object.keys(state).length) {
    state = createEmptyScheduleState([], n);
  } else {
    state.ring_count = n;
  }
  state = clampScheduleToBounds(state);
  const json = JSON.stringify(state);
  await queryAsync(
    `INSERT INTO schedules (client_id, event_id, format_version, state_json)
     VALUES (?, ?, ?, CAST(? AS JSON))
     ON DUPLICATE KEY UPDATE
       state_json = VALUES(state_json),
       format_version = VALUES(format_version),
       updated_at = CURRENT_TIMESTAMP`,
    [clientId, eventId, state.format_version || 5, json]
  );
  return parseScheduleRingCount(state);
}

function buildUmpireScheduleOverlay(stateJson) {
  const state = parseJsonObject(stateJson);
  if (!state || typeof state !== 'object') return null;
  const ringCount = parseScheduleRingCount(state);
  if (ringCount < 1) return null;
  const catalogById = {};
  (Array.isArray(state.catalog) ? state.catalog : []).forEach((entry) => {
    if (entry && entry.id != null) catalogById[String(entry.id)] = entry;
  });
  const days = Array.isArray(state.days) && state.days.length
    ? state.days
    : [{ name: 'Day 1', start_time: '08:00', end_time: '18:00' }];
  const rings = {};
  for (let ring = 1; ring <= ringCount; ring += 1) rings[String(ring)] = [];
  Object.entries(state.placements || {}).forEach(([id, placement]) => {
    if (!placement || typeof placement !== 'object') return;
    const entry = catalogById[String(id)];
    if (!entry) return;
    const ring = (Number(placement.ring_index) || 0) + 1;
    if (!rings[String(ring)]) return;
    const start = Math.max(0, Number(placement.start_offset_minutes) || 0);
    const duration = displayDurationMinutes(entry, state.match_durations || {}, state.buffer_durations || {});
    rings[String(ring)].push({
      name: String(entry.division_name || entry.id || 'Division'),
      start,
      end: start + Math.max(0, duration),
      dayIndex: Math.max(0, Number(placement.day_index) || 0)
    });
  });
  Object.keys(rings).forEach((key) => {
    rings[key].sort((a, b) => {
      if (a.dayIndex !== b.dayIndex) return a.dayIndex - b.dayIndex;
      return a.start - b.start;
    });
  });
  return {
    timezone: typeof state.timezone === 'string' ? state.timezone : null,
    activeDayIndex: Math.max(0, Number(state.active_day_index) || 0),
    days: days.map((day, index) => ({
      name: String((day && day.name) || ('Day ' + (index + 1))),
      start_time: String((day && day.start_time) || '08:00'),
      end_time: String((day && day.end_time) || '18:00')
    })),
    rings
  };
}

const UMPIRE_SLOT_KEYS = [
  'jury_president',
  'jury_member',
  'it_umpire',
  'umpire_1',
  'umpire_2',
  'umpire_3',
  'umpire_4',
  'umpire_5',
  'equipment_verifier_1',
  'equipment_verifier_2'
];
const UMPIRE_SLOT_CAPACITY = 3;

function queryAsync(sql, params) {
  return new Promise((resolve, reject) => {
    db.query(sql, params || [], (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

let umpireAssignmentsTablePromise = null;
function ensureUmpireAssignmentsTable() {
  if (!umpireAssignmentsTablePromise) {
    umpireAssignmentsTablePromise = queryAsync(`
      CREATE TABLE IF NOT EXISTS umpire_assignments (
        client_id VARCHAR(64) NOT NULL,
        event_id VARCHAR(64) NOT NULL,
        format_version INT NOT NULL DEFAULT 1,
        state_json JSON NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        PRIMARY KEY (client_id, event_id)
      )
    `).catch((err) => {
      umpireAssignmentsTablePromise = null;
      throw err;
    });
  }
  return umpireAssignmentsTablePromise;
}

function emptyUmpireRingAssignments() {
  const row = {};
  UMPIRE_SLOT_KEYS.forEach((key) => {
    row[key] = [null, null, null];
  });
  return row;
}

function parseUmpireSlotIds(value) {
  if (value == null || value === '') return [];
  if (Array.isArray(value)) return value;
  return [value];
}

function sanitizeUmpireAssignments(raw, ringCount, validUmpireIds) {
  const next = {};
  const used = new Set();
  const src = raw && typeof raw === 'object' ? raw : {};
  const n = Math.max(0, Number(ringCount) || 0);
  for (let ring = 1; ring <= n; ring += 1) {
    const key = String(ring);
    const rowSrc = src[key] && typeof src[key] === 'object' ? src[key] : {};
    const row = emptyUmpireRingAssignments();
    UMPIRE_SLOT_KEYS.forEach((slotKey) => {
      const seats = new Array(UMPIRE_SLOT_CAPACITY).fill(null);
      parseUmpireSlotIds(rowSrc[slotKey]).forEach((item, index) => {
        if (index >= UMPIRE_SLOT_CAPACITY) return;
        const id = item == null || item === '' ? '' : String(item);
        if (!id || !validUmpireIds.has(id) || used.has(id)) return;
        seats[index] = id;
        used.add(id);
      });
      row[slotKey] = seats;
    });
    next[key] = row;
  }
  return next;
}

function parseJsonObject(value) {
  if (value == null || value === '') return {};
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    value = value.toString('utf8');
  }
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch (err) {
      return {};
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value;
}

app.get('/api/umpire-management/events/:eventId', requireLogin, requirePrincipleUser, async (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  try {
    const eventResults = await queryAsync(
      'SELECT id, event_name, event_date_start FROM events WHERE id = ? AND client_id = ?',
      [eventId, clientId]
    );
    if (!eventResults || eventResults.length === 0) {
      return res.status(403).json({ error: 'You do not have permission to manage umpires for this event.' });
    }

    const eventRow = eventResults[0];
    await ensureRegistrationUmpireColumns();
    const umpireRows = await queryAsync(
      `SELECT id, first_name, last_name, contact_email, dob, \`rank\`, gender, team_name_or_country,
              umpire_preferred_role, umpire_class
       FROM registration
       WHERE event_id = ? AND LOWER(role) = 'umpire'
       ORDER BY last_name, first_name`,
      [eventId]
    );

    const schedRows = await queryAsync(
      'SELECT state_json FROM schedules WHERE client_id = ? AND event_id = ? LIMIT 1',
      [clientId, eventId]
    );
    const scheduleState = schedRows && schedRows[0] ? schedRows[0].state_json : null;
    const ringCount = parseScheduleRingCount(scheduleState);
    const scheduleOverlay = buildUmpireScheduleOverlay(scheduleState);

    const validIds = new Set((umpireRows || []).map((row) => String(row.id)));
    let assignments = sanitizeUmpireAssignments({}, ringCount, validIds);
    try {
      await ensureUmpireAssignmentsTable();
      const assignmentRows = await queryAsync(
        'SELECT state_json FROM umpire_assignments WHERE client_id = ? AND event_id = ? LIMIT 1',
        [clientId, eventId]
      );
      const stored = assignmentRows && assignmentRows[0]
        ? parseJsonObject(assignmentRows[0].state_json)
        : {};
      const rawAssignments = stored.assignments && typeof stored.assignments === 'object' && !Array.isArray(stored.assignments)
        ? stored.assignments
        : stored;
      assignments = sanitizeUmpireAssignments(rawAssignments, ringCount, validIds);
    } catch (assignErr) {
      console.error(assignErr);
    }

    res.json({
      event: {
        id: String(eventRow.id),
        name: eventRow.event_name || '',
        dateStart: eventRow.event_date_start || null
      },
      umpires: umpireRows || [],
      ringCount,
      assignments,
      scheduleOverlay
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Unable to load umpire management data. Please try again shortly.' });
  }
});

app.put('/api/umpire-management/events/:eventId/assignments', requireLogin, requirePrincipleUser, async (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  try {
    const eventResults = await queryAsync(
      'SELECT id FROM events WHERE id = ? AND client_id = ?',
      [eventId, clientId]
    );
    if (!eventResults || eventResults.length === 0) {
      return res.status(403).json({ error: 'You do not have permission to manage umpires for this event.' });
    }

    const umpireRows = await queryAsync(
      `SELECT id FROM registration WHERE event_id = ? AND LOWER(role) = 'umpire'`,
      [eventId]
    );
    const schedRows = await queryAsync(
      'SELECT state_json FROM schedules WHERE client_id = ? AND event_id = ? LIMIT 1',
      [clientId, eventId]
    );
    const ringCount = schedRows && schedRows[0]
      ? parseScheduleRingCount(schedRows[0].state_json)
      : 0;
    const validIds = new Set((umpireRows || []).map((row) => String(row.id)));
    const assignments = sanitizeUmpireAssignments(req.body && req.body.assignments, ringCount, validIds);

    await ensureUmpireAssignmentsTable();
    const json = JSON.stringify({ format_version: 2, assignments });
    await queryAsync(
      `INSERT INTO umpire_assignments (client_id, event_id, state_json)
       VALUES (?, ?, CAST(? AS JSON))
       ON DUPLICATE KEY UPDATE
         state_json = VALUES(state_json),
         updated_at = CURRENT_TIMESTAMP`,
      [String(clientId), String(eventId), json]
    );
    res.json({ ok: true, assignments });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Unable to save umpire assignments. Please try again shortly.' });
  }
});

app.put('/api/umpire-management/events/:eventId/rings', requireLogin, requirePrincipleUser, async (req, res) => {
  const clientId = req.session.clientId;
  const eventId = req.params.eventId;
  try {
    const eventResults = await queryAsync(
      'SELECT id FROM events WHERE id = ? AND client_id = ?',
      [eventId, clientId]
    );
    if (!eventResults || eventResults.length === 0) {
      return res.status(403).json({ error: 'You do not have permission to manage umpires for this event.' });
    }
    const ringCount = await upsertScheduleRingCount(clientId, eventId, req.body && req.body.ringCount);
    res.json({ ok: true, ringCount });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || 'Unable to update ring count. Please try again shortly.' });
  }
});

function isItfCombinedAppType(typeName) {
  const text = String(typeName || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_')
    .replace(/\s+/g, '_');
  if (text.includes('itf_combined')) return true;
  return text.includes('itf') && text.includes('combined');
}

function pickWarmupScheduleEvent(items, preferredEventId) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return null;
  const preferred = String(preferredEventId || '').trim();
  if (preferred) {
    const match = list.find((item) => String(item.eventId) === preferred);
    if (match) return match;
  }
  const now = Date.now();
  const withDates = list
    .map((item) => ({
      item,
      startMs: item.eventDateStart ? new Date(item.eventDateStart).getTime() : NaN
    }))
    .filter((row) => Number.isFinite(row.startMs));
  const upcoming = withDates
    .filter((row) => row.startMs >= now - (12 * 60 * 60 * 1000))
    .sort((a, b) => a.startMs - b.startMs);
  if (upcoming.length) return upcoming[0].item;
  const past = withDates.sort((a, b) => b.startMs - a.startMs);
  if (past.length) return past[0].item;
  return list.slice().sort((a, b) => {
    const ua = a.updatedAt ? new Date(a.updatedAt).getTime() : 0;
    const ub = b.updatedAt ? new Date(b.updatedAt).getTime() : 0;
    return ub - ua;
  })[0];
}

async function loadWarmupRingInstances(clientId, preferredEventId) {
  const rows = await queryAsync(
    `SELECT ai.id, ai.app_instance_name, ai.app_url, ait.app_instance_type_name
     FROM app_instances ai
     LEFT JOIN app_instance_type ait ON ait.id = ai.app_instance_type_id
     WHERE ai.client_id = ?
       AND ai.active = 1
     ORDER BY ai.app_instance_name ASC, ai.id ASC`,
    [String(clientId)]
  );
  const apps = (rows || [])
    .filter((row) => isItfCombinedAppType(row.app_instance_type_name))
    .map((row) => ({
      id: row.id,
      name: row.app_instance_name || `instance-${row.id}`,
      appUrl: row.app_url || '',
      typeName: row.app_instance_type_name || ''
    }))
    .filter((row) => row.appUrl);

  const saved = await registrationDivisionStore.listSavedSchedules(clientId);
  const chosen = pickWarmupScheduleEvent(saved, preferredEventId);
  let ringCount = apps.length;
  let event = null;
  if (chosen) {
    const loaded = await registrationDivisionStore.loadPublicSchedule(clientId, chosen.eventId);
    const state = loaded && loaded.state && typeof loaded.state === 'object' ? loaded.state : null;
    const fromSchedule = parseScheduleRingCount(state);
    if (fromSchedule) ringCount = fromSchedule;
    event = loaded && loaded.event
      ? loaded.event
      : {
          id: String(chosen.eventId),
          clientId: String(clientId || ''),
          name: chosen.eventName || `event ${chosen.eventId}`
        };
  }
  if (!ringCount) ringCount = Math.max(1, apps.length);

  const instances = [];
  for (let i = 0; i < ringCount; i += 1) {
    const app = apps[i] || null;
    instances.push({
      id: app ? app.id : null,
      name: app ? app.name : null,
      appUrl: app ? app.appUrl : '',
      typeName: app ? app.typeName : '',
      ringNumber: i + 1,
      ringLabel: `Ring ${i + 1}`
    });
  }

  return {
    clientId: String(clientId || ''),
    event,
    ringCount,
    instances
  };
}

function sendPublicLiveScoreRings(req, res) {
  const requested = publicLiveScoreRing(req);
  if (!requested) {
    return res.status(400).json({ error: 'Event and ring are required.' });
  }
  loadPublicRegistrationEventMeta(requested.eventId, async (err, eventMeta) => {
    if (err) {
      console.error(err);
      return res.status(500).json({ error: 'Unable to load warm-up monitor rings.' });
    }
    if (!eventMeta || !eventMeta.clientId) {
      return res.status(404).json({ error: 'Event not found.' });
    }
    try {
      const draws = await registrationDivisionStore.loadDraws(requested.eventId, eventMeta.clientId);
      if (!catalogHasDrawAthletes(draws && draws.state) || !liveScoresStillVisible(eventMeta.eventDateEnd)) {
        return res.json({ event: { id: eventMeta.id, name: eventMeta.eventName }, ringCount: 0, instances: [] });
      }
      const data = await loadWarmupRingInstances(eventMeta.clientId, requested.eventId);
      const instances = data.instances.filter((inst) => inst.ringNumber === requested.ring);
      res.json({
        event: data.event || { id: eventMeta.id, name: eventMeta.eventName },
        ringCount: instances.length,
        instances
      });
    } catch (loadErr) {
      console.error(loadErr);
      res.status(500).json({ error: 'Unable to load warm-up monitor rings.' });
    }
  });
}

app.get('/api/warmup-monitor/rings', (req, res, next) => {
  if (publicLiveScoreRing(req)) return sendPublicLiveScoreRings(req, res);
  requireLogin(req, res, () => requirePrincipleUser(req, res, next));
}, async (req, res) => {
  try {
    const data = await loadWarmupRingInstances(req.session.clientId, req.query.eventId);
    res.json(data);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Unable to load warm-up monitor rings.' });
  }
});

// Global Express error handler — returns JSON instead of crashing
app.use((err, req, res, next) => {
  console.error('Unhandled Express error:', err);
  res.status(500).json({ error: 'An unexpected server error occurred. Please try again shortly.' });
});

// Prevent process crashes from unhandled errors
process.on('uncaughtException', (err) => {
  console.error('Uncaught exception (process kept alive):', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection (process kept alive):', reason);
});

const PORT = process.env.PORT || 5000;
ensureRegistrationUmpireColumns().catch((err) => {
  console.error('Unable to ensure registration umpire columns:', err);
});
ensureEventsResultsVisibleColumn().catch((err) => {
  console.error('Unable to ensure events results visibility column:', err);
});
const server = app.listen(PORT, () => console.log(`Server running on port ${PORT}`));
server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Stop the other Node process (or change PORT) and try again.`);
    process.exit(1);
  }
  console.error('Server failed to start:', err);
  process.exit(1);
});