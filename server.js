require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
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

// স্ট্যাটিক ফাইল কোথায় আছে তা স্বয়ংক্রিয়ভাবে ধরা (public ফোল্ডার থাকলে সেটা, না থাকলে রুট)
const publicDir = fs.existsSync(path.join(__dirname, 'public', 'index.html'))
  ? path.join(__dirname, 'public')
  : __dirname;

app.use(express.static(publicDir));

function resolveHtmlFile(filename) {
  const inPublic = path.join(__dirname, 'public', filename);
  if (fs.existsSync(inPublic)) return inPublic;
  return path.join(__dirname, filename);
}

// Health check (cron-job.org এর জন্য)
app.get('/healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ ok: true, db: 'connected' });
  } catch (err) {
    console.error('Health check DB error:', err.message);
    res.status(500).json({ ok: false, error: 'DB unreachable' });
  }
});

// Admin পেজ রাউট
app.get('/admin', (req, res) => {
  res.sendFile(resolveHtmlFile('admin.html'));
});

app.get('/admin.html', (req, res) => {
  res.sendFile(resolveHtmlFile('admin.html'));
});

// Admin PIN যাচাই মিডলওয়্যার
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

// সব অর্ডার দেখার API
app.get('/api/admin/orders', requireAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM orders ORDER BY id DESC LIMIT 100');
    res.json({ orders: result.rows });
  } catch (err) {
    console.error('Orders fetch error:', err.message);
    res.status(500).json({ error: 'Database error' });
  }
});

// অর্ডারের স্ট্যাটাস আপডেট করার API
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

    if (result.rowCount === 0) {
      return res.status(404).json({ error: 'Order not found' });
    }

    res.json({ ok: true, order: result.rows[0] });
  } catch (err) {
    console.error('Order update error:', err.message);
    res.status(500).json({ error: 'Update failed' });
  }
});

// Home page fallback (সব API ও /admin রাউটের নিচে রাখতে হবে)
app.get('*', (req, res) => {
  res.sendFile(resolveHtmlFile('index.html'));
});

async function initDbAndStart() {
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS orders (
        id SERIAL PRIMARY KEY,
        uid TEXT NOT NULL,
        package TEXT NOT NULL,
        amount NUMERIC(10, 2) NOT NULL DEFAULT 0,
        trx_id TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `);

    app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
  } catch (err) {
    console.error('DB init failed:', err.message);
    process.exit(1);
  }
}

initDbAndStart();
