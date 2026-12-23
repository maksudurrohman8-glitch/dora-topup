const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;

if (!process.env.DATABASE_URL) {
  console.error('DB init failed: DATABASE_URL is missing');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false },
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

const publicDir = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;

app.use(express.static(publicDir));

function resolveHtmlFile(filename) {
  const inPublic = path.join(__dirname, 'public', filename);
  if (fs.existsSync(inPublic)) return inPublic;
  return path.join(__dirname, filename);
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, originalHash] = String(stored || '').split(':');
  if (!salt || !originalHash) return false;
  const candidate = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHash, 'hex');
  if (candidate.length !== original.length) return false;
  return crypto.timingSafeEqual(candidate, original);
}

function signSession(payload) {
  const secret = process.env.SESSION_SECRET || process.env.ADMIN_PIN || 'change-this-secret';
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function verifySession(token) {
  try {
    const secret = process.env.SESSION_SECRET || process.env.ADMIN_PIN || 'change-this-secret';
    const [data, sig] = String(token || '').split('.');
    if (!data || !sig) return null;
    const expected = crypto.createHmac('sha256', secret).update(data).digest('base64url');
    if (sig !== expected) return null;
    return JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
}

function requireUser(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const user = verifySession(token);
  if (!user || !user.id) {
    return res.status(401).json({ error: 'লগইন প্রয়োজন' });
  }
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  const pin = req.headers['x-admin-pin'];
  const correctPin = process.env.ADMIN_PIN;
  if (!correctPin) {
    return res.status(500).json({ error: 'ADMIN_PIN is not configured on server' });
  }
  if (!pin || pin !== correctPin) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// Health check
app.get('/healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ ok: true, db: 'connected' });
  } catch (err) {
    res.status(500).json({ ok: false, error: 'DB unreachable' });
  }
});

// Admin routes
app.get('/admin', (req, res) => {
  res.sendFile(resolveHtmlFile('admin.html'));
});

app.get('/admin.html', (req, res) => {
  res.sendFile(resolveHtmlFile('admin.html'));
});

// User Register
app.post('/api/auth/register', async (req, res) => {
  try {
    const { name, email, phone, password } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password || String(password).length < 4) {
      return res.status(400).json({ error: 'ইমেইল এবং কমপক্ষে ৪ অক্ষরের পাসওয়ার্ড দিন' });
    }

    const exists = await pool.query('SELECT id FROM users WHERE email = $1', [cleanEmail]);
    if (exists.rowCount > 0) {
      return res.status(409).json({ error: 'এই ইমেইলে ইতিমধ্যে অ্যাকাউন্ট আছে' });
    }

    const passwordHash = hashPassword(String(password));
    const result = await pool.query(
      `INSERT INTO users (name, email, phone, password_hash, balance)
       VALUES ($1, $2, $3, $4, 0)
       RETURNING id, name, email, phone, balance`,
      [String(name || 'Customer').trim(), cleanEmail, String(phone || '').trim(), passwordHash]
    );

    const user = result.rows[0];
    const token = signSession({ id: user.id, email: user.email });
    res.status(201).json({ ok: true, token, user });
  } catch (err) {
    console.error('Register error:', err.message);
    res.status(500).json({ error: 'রেজিস্ট্রেশন ব্যর্থ হয়েছে' });
  }
});

// User Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!cleanEmail || !password) {
      return res.status(400).json({ error: 'ইমেইল ও পাসওয়ার্ড দিন' });
    }

    const result = await pool.query(
      'SELECT id, name, email, phone, password_hash, balance FROM users WHERE email = $1',
      [cleanEmail]
    );

    if (result.rowCount === 0) {
      return res.status(401).json({ error: 'ইমেইল বা পাসওয়ার্ড ভুল' });
    }

    const user = result.rows[0];
    if (!verifyPassword(String(password), user.password_hash)) {
      return res.status(401).json({ error: 'ইমেইল বা পাসওয়ার্ড ভুল' });
    }

    const token = signSession({ id: user.id, email: user.email });
    res.json({
      ok: true,
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        balance: user.balance,
      },
    });
  } catch (err) {
    console.error('Login error:', err.message);
    res.status(500).json({ error: 'লগইন ব্যর্থ হয়েছে' });
  }
});

// Current User Profile
app.get('/api/auth/me', requireUser, async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT id, name, email, phone, balance FROM users WHERE id = $1',
      [req.user.id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'User not found' });
    res.json({ user: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// Packages & Offers List
app.get('/api/packages', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM packages WHERE is_active = TRUE ORDER BY is_offer DESC, price ASC, id ASC'
    );
    res.json({ packages: result.rows });
  } catch (err) {
    console.error('Packages fetch error:', err.message);
    res.status(500).json({ error: 'প্যাকেজ লোড করা যায়নি' });
  }
});

// Create Order
app.post('/api/orders', async (req, res) => {
  try {
    const { package_id, uid, payment_method, trx_id, email } = req.body;
    if (!package_id || !uid) {
      return res.status(400).json({ error: 'প্যাকেজ এবং Player UID আবশ্যক' });
    }

    const pkgRes = await pool.query('SELECT * FROM packages WHERE id = $1', [package_id]);
    if (pkgRes.rowCount === 0) {
      return res.status(404).json({ error: 'প্যাকেজ পাওয়া যায়নি' });
    }
    const pkg = pkgRes.rows[0];

    const orderRes = await pool.query(
      `INSERT INTO orders (uid, package, amount, payment_method, trx_id, customer_email, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'pending')
       RETURNING *`,
      [
        String(uid).trim(),
        pkg.title,
        pkg.price,
        String(payment_method || 'bKash').trim(),
        String(trx_id || '').trim(),
        String(email || '').trim().toLowerCase(),
      ]
    );

    res.status(201).json({ ok: true, order: orderRes.rows[0] });
  } catch (err) {
    console.error('Order create error:', err.message);
    res.status(500).json({ error: 'অর্ডার জমা দেওয়া যায়নি' });
  }
});

// Admin: Add Package/Offer
app.post('/api/admin/packages', requireAdmin, async (req, res) => {
  try {
    const { game, title, price, is_offer } = req.body;
    if (!title || price === undefined) {
      return res.status(400).json({ error: 'Title এবং price দিন' });
    }
    const result = await pool.query(
      `INSERT INTO packages (game, title, price, is_offer, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING *`,
      [String(game || 'Free Fire').trim(), String(title).trim(), Number(price), Boolean(is_offer)]
    );
    res.status(201).json({ ok: true, package: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'প্যাকেজ যোগ করা যায়নি' });
  }
});

// Admin: List Orders
app.get('/api/admin/orders', requireAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM orders ORDER BY id DESC LIMIT 100');
    res.json({ orders: result.rows });
  } catch (err) {
    res.status(500).json({ error: 'Database error' });
  }
});

// Admin: Update Order Status
app.patch('/api/admin/orders/:id', requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;
    const allowed = ['pending', 'completed', 'rejected'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ error: 'Invalid status' });
    }
    const result = await pool.query(
      'UPDATE orders SET status = $1 WHERE id = $2 RETURNING *',
      [status, id]
    );
    if (result.rowCount === 0) return res.status(404).json({ error: 'Order not found' });
    res.json({ ok: true, order: result.rows[0] });
  } catch (err) {
    res.status(500).json({ error: 'Update failed' });
  }
});

// Home page fallback
app.get('*', (req, res) => {
  res.sendFile(resolveHtmlFile('index.html'));
});

async function seedPackagesIfEmpty() {
  const countRes = await pool.query('SELECT COUNT(*)::int AS cnt FROM packages');
  if (countRes.rows[0].cnt > 0) return;

  const defaults = [
    ['Free Fire', 'Weekly Membership Offer', 155, true],
    ['Free Fire', 'Monthly Membership Offer', 760, true],
    ['Free Fire', '115 Diamonds', 85, false],
    ['Free Fire', '240 Diamonds', 170, false],
    ['Free Fire', '610 Diamonds', 430, false],
    ['Free Fire', '1240 Diamonds', 860, false],
  ];

  for (const [game, title, price, isOffer] of defaults) {
    await pool.query(
      'INSERT INTO packages (game, title, price, is_offer, is_active) VALUES ($1, $2, $3, $4, TRUE)',
      [game, title, price, isOffer]
    );
  }
}

async function initDbAndStart() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        phone TEXT,
        password_hash TEXT NOT NULL,
        balance NUMERIC(10, 2) NOT NULL DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS packages (
        id SERIAL PRIMARY KEY,
        game TEXT NOT NULL DEFAULT 'Free Fire',
        title TEXT NOT NULL,
        price NUMERIC(10, 2) NOT NULL DEFAULT 0,
        is_offer BOOLEAN NOT NULL DEFAULT FALSE,
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        uid TEXT NOT NULL,
        package TEXT NOT NULL,
        amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
        payment_method TEXT DEFAULT 'bKash',
        trx_id TEXT,
        customer_email TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    await seedPackagesIfEmpty();

    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  } catch (err) {
    console.error('DB init failed:', err.message);
    process.exit(1);
  }
}

initDbAndStart();
