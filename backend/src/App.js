require('dotenv').config();

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const AppError = require('./utils/AppError');
const db = require('./config/db');
const auth = require('./middleware/auth');
const requireRole = require('./middleware/requireRole');
const attendeeAuthController = require('./controllers/attendeeAuth.controller');

const app = express();
const allowedOrigins = (process.env.CLIENT_ORIGIN || process.env.CLIENT_URL || 'http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

app.disable('x-powered-by');
// Behind Render / a load balancer: trust X-Forwarded-For so rate limits see the real client IP.
// TRUST_PROXY = number of proxy hops (e.g. 1) or 'true'. Unset locally.
if (process.env.TRUST_PROXY) {
  const hops = Number(process.env.TRUST_PROXY);
  app.set('trust proxy', Number.isInteger(hops) ? hops : process.env.TRUST_PROXY === 'true');
}
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    // Requests without Origin include server-to-server calls, curl, and health probes.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new AppError(403, 'Origin is not allowed'));
  },
  credentials: true,
}));
app.use(express.json({ limit: '100kb' }));
app.use(cookieParser());
app.use((req, res, next) => {
  const unsafeMethod = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
  const origin = req.get('origin');
  if (unsafeMethod && req.cookies?.token && origin && !allowedOrigins.includes(origin)) {
    return next(new AppError(403, 'Origin is not allowed'));
  }
  return next();
});

app.get('/api/health', (req, res) => {
  res.json({ success: true, message: 'ScanNode API is running' });
});

app.use('/api/auth', require('./routes/auth.routes'));
app.use('/api/attendee-auth', require('./routes/attendeeAuth.routes'));
app.get('/api/me/pass', auth, requireRole('attendee'), attendeeAuthController.myPass);
app.use('/api/admins', require('./routes/admin.routes'));
app.use('/api/volunteers', require('./routes/volunteer.routes'));
app.use('/api/events', require('./routes/event.routes'));
app.use('/api/scan', require('./routes/scan.routes'));
app.use('/api/stats', require('./routes/stats.routes'));
app.use('/api/sheet-live', require('./routes/sheetLive.routes'));
app.use('/api/webhooks', require('./routes/webhooks.routes'));

app.get('/api/health/db', async (req, res) => {
  try {
    const result = await db.query('SELECT NOW()');
    return res.json({ success: true, message: 'Database connected successfully', time: result.rows[0].now });
  } catch (error) {
    return res.status(503).json({ success: false, message: 'Database connection failed' });
  }
});

app.use((req, res) => {
  res.status(404).json({ error: 'Not found' });
});

app.use((err, req, res, next) => {
  const statusCode = err instanceof AppError ? err.statusCode :
    err.code === '23505' ? 409 :
      err.code === '23514' ? 400 :
      err.code === 'LIMIT_FILE_SIZE' ? 413 :
        err.code?.startsWith('LIMIT_') ? 400 :
      err.type === 'entity.parse.failed' ? 400 : 500;
  const message = err instanceof AppError
    ? err.message
    : err.type === 'entity.parse.failed' ? 'Malformed JSON request'
    : err.code === '23514' ? 'Invalid request data'
    : statusCode === 413 ? 'The uploaded file is too large (guest import: 2 MB, Zoho Forms export: 5 MB)'
    : statusCode === 409 ? 'A record with those values already exists'
    : err.code === '42P01' ? 'Database is missing a table: apply the latest SQL files in database/migrations'
    : 'Internal server error';

  if (statusCode >= 500) console.error('Unhandled request error:', err);
  const body = { error: message };
  if (err instanceof AppError && err.details) body.details = err.details;
  res.status(statusCode).json(body);
});

module.exports = app;
