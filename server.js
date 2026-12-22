const express = require('express');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const app = express();
const PORT = process.env.PORT || 3000;
const ADMIN_PIN = process.env.ADMIN_PIN || '1234';

app.use(express.json({ limit: '1mb' }));

const candidatePublicDirs = [
  path.join(__dirname, 'public'),
  path.join(__dirname, '..', 'public'),
  __dirname
];

const publicDir = candidatePublicDirs.find(dir => fs.existsSync(path.join(dir, 'index.html'))) || candidatePublicDirs[0];
app.use(express.static(publicDir));

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL ? { rejectUnauthorized: false } : false
});

const defaultDb = {
  balance: 0,
  notice: 'ফ্যামিলির টাকা চুরি করে অর্ডার করলে তার বিরুদ্ধে আইনগত ব্যবস্থা নেওয়া হবে।',
  categories: [
    {
      id: 1,
      title: 'FRIDAY OFFER',
      type: 'special',
      icon: 'fa-fire',
      color: 'from-orange-500 to-red-600',
      packages: [{ name: 'Friday Special 115 Diamond', price: 75 }]
    },
    {
      id: 2,
      title: 'Uid Topup [BD SERVER]',
      type: 'topup',
      icon: 'fa-gem',
      color: 'from-purple-600 to-indigo-800',
      packages: [
        { name: '115 Diamond', price: 79 },
        { name: '240 Diamond', price: 158 }
      ]
    },
    {
      id: 3,
      title: 'Weekly/Monthly',
      type: 'topup',
      icon: 'fa-calendar-check',
      color: 'from-fuchsia-600 to-purple-800',
      packages: [
        { name: 'Weekly', price: 158 },
        { name: 'Monthly', price: 760 }
      ]
    },
    {
      id: 4,
      title: '100 Like Daily',
      type: 'topup',
      icon: 'fa-thumbs-up',
      color: 'from-amber-500 to-orange-700',
      packages: [{ name: '100 Likes', price: 15 }]
    },
    {
      id: 5,
      title: 'Weekly Lite (BD)',
      type: 'topup',
      icon: 'fa-bolt',
      color: 'from-blue-500 to-indigo-700',
      packages: [{ name: 'Weekly Lite', price: 45 }]
    },
    {
      id: 6,
      title: 'LEVEL UP PASS',
      type: 'topup',
      icon: 'fa-arrow-trend-up',
      color: 'from-indigo-600 to-purple-900',
      packages: [{ name: 'Full Level Up (1270 Diamond)', price: 400 }]
    }
  ],
  orders: [
    {
      id: 735897,
      user: 'Ervan Islam YT',
      pkg: 'Weekly',
      price: 158,
      uid: '15599597028',
      trx: 'SEED-735897',
      method: 'bKash',
      date: '21-12-2026 02:45 PM',
      status: 'Completed'
    },
    {
      id: 732551,
      user: 'Ervan Islam YT',
      pkg: 'Full Level Up (1270 Diamond)',
      price: 400,
      uid: '1313753201',
      trx: 'SEED-732551',
      method: 'bKash',
      date: '19-12-2026 05:19 PM',
      status: 'Completed'
    }
  ],
  deposits: [],
  codes: []
};

function normalizeDb(raw) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  return {
    balance: Number.isFinite(Number(safe.balance)) ? Number(safe.balance) : 0,
    notice: typeof safe.notice === 'string' && safe.notice.trim() ? safe.notice.trim() : defaultDb.notice,
    categories: Array.isArray(safe.categories) && safe.categories.length ? safe.categories : defaultDb.categories,
    orders: Array.isArray(safe.orders) ? safe.orders : [],
    deposits: Array.isArray(safe.deposits) ? safe.deposits : [],
    codes: Array.isArray(safe.codes) ? safe.codes : []
  };
}

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS app_state (
      id INT PRIMARY KEY,
      data JSONB NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `);

  const res = await pool.query('SELECT id FROM app_state WHERE id = 1');
  if (res.rowCount === 0) {
    await pool.query('INSERT INTO app_state (id, data) VALUES (1, $1)', [JSON.stringify(defaultDb)]);
  }
}

async function readDb() {
  const res = await pool.query('SELECT data FROM app_state WHERE id = 1');
  if (res.rowCount === 0) {
    await pool.query('INSERT INTO app_state (id, data) VALUES (1, $1)', [JSON.stringify(defaultDb)]);
    return normalizeDb(defaultDb);
  }
  return normalizeDb(res.rows[0].data);
}

async function writeDb(data) {
  const normalized = normalizeDb(data);
  await pool.query(
    'UPDATE app_state SET data = $1, updated_at = CURRENT_TIMESTAMP WHERE id = 1',
    [JSON.stringify(normalized)]
  );
  return normalized;
}

function isAdmin(req) {
  const headerPin = req.headers['x-admin-pin'];
  return typeof headerPin === 'string' && headerPin === ADMIN_PIN;
}

app.get('/healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ ok: true });
  } catch (err) {
    res.status(500).json({ ok: false });
  }
});

app.get('/api/state', async (req, res) => {
  try {
    const db = await readDb();
    res.json(db);
  } catch (err) {
    console.error('GET /api/state error:', err);
    res.status(500).json({ error: 'Database read error' });
  }
});

app.post('/api/orders', async (req, res) => {
  try {
    const { categoryId, packageIndex, uid, trx } = req.body || {};
    const cleanUid = String(uid || '').trim();
    const cleanTrx = String(trx || '').trim();
    if (!cleanUid) return res.status(400).json({ error: 'Player ID required' });
    if (!cleanTrx) return res.status(400).json({ error: 'bKash Transaction ID (TrxID) required' });

    const db = await readDb();
    const cat = db.categories.find(c => Number(c.id) === Number(categoryId));
    const pkg = cat && Array.isArray(cat.packages) ? cat.packages[Number(packageIndex)] : null;
    if (!pkg) return res.status(400).json({ error: 'Invalid package' });

    const price = Number(pkg.price);
    if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'Invalid price' });

    const duplicate = db.orders.some(o => String(o.trx || '').toLowerCase() === cleanTrx.toLowerCase());
    if (duplicate) return res.status(400).json({ error: 'এই TrxID দিয়ে আগেই অর্ডার করা হয়েছে' });

    const orderId = Math.floor(736000 + Math.random() * 9000);
    db.orders.unshift({
      id: orderId,
      user: 'Ervan Islam YT',
      pkg: pkg.name,
      price,
      uid: cleanUid,
      trx: cleanTrx,
      method: 'bKash',
      date: new Date().toLocaleString('en-GB'),
      status: 'Pending'
    });

    db.deposits.unshift({
      id: Date.now(),
      user: 'Ervan Islam YT',
      amount: price,
      trx: cleanTrx,
      orderId,
      status: 'Pending'
    });

    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('POST /api/orders error:', err);
    res.status(500).json({ error: 'Order failed' });
  }
});

app.post('/api/deposits', async (req, res) => {
  try {
    const { amount, trx } = req.body || {};
    const numAmount = Number(amount);
    const cleanTrx = String(trx || '').trim();
    if (!Number.isFinite(numAmount) || numAmount <= 0 || !cleanTrx) {
      return res.status(400).json({ error: 'Invalid deposit details' });
    }

    const db = await readDb();
    db.deposits.unshift({
      id: Date.now(),
      user: 'Ervan Islam YT',
      amount: numAmount,
      trx: cleanTrx,
      status: 'Pending'
    });

    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('POST /api/deposits error:', err);
    res.status(500).json({ error: 'Deposit request failed' });
  }
});

app.post('/api/admin/login', (req, res) => {
  const { pin } = req.body || {};
  if (typeof pin === 'string' && pin === ADMIN_PIN) {
    return res.json({ ok: true });
  }
  return res.status(401).json({ error: 'Invalid PIN' });
});

app.post('/api/admin/notice', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const notice = String((req.body && req.body.notice) || '').trim();
    if (!notice) return res.status(400).json({ error: 'Notice cannot be empty' });

    const db = await readDb();
    db.notice = notice;
    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('POST /api/admin/notice error:', err);
    res.status(500).json({ error: 'Notice update failed' });
  }
});

app.post('/api/admin/categories', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { type, title, pkgName, price } = req.body || {};
    const cleanTitle = String(title || '').trim();
    const cleanPkg = String(pkgName || '').trim();
    const numPrice = Number(price);
    if (!cleanTitle || !cleanPkg || !Number.isFinite(numPrice) || numPrice <= 0) {
      return res.status(400).json({ error: 'Invalid category or package data' });
    }

    const db = await readDb();
    const existing = db.categories.find(c => String(c.title).toLowerCase() === cleanTitle.toLowerCase());
    if (existing) {
      existing.packages.push({ name: cleanPkg, price: numPrice });
    } else {
      db.categories.push({
        id: Date.now(),
        title: cleanTitle,
        type: type === 'special' ? 'special' : 'topup',
        icon: 'fa-star',
        color: 'from-purple-600 to-pink-600',
        packages: [{ name: cleanPkg, price: numPrice }]
      });
    }

    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('POST /api/admin/categories error:', err);
    res.status(500).json({ error: 'Category save failed' });
  }
});

app.put('/api/admin/packages', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const { categoryId, packageIndex, name, price } = req.body || {};
    const cleanName = String(name || '').trim();
    const numPrice = Number(price);
    if (!cleanName || !Number.isFinite(numPrice) || numPrice <= 0) {
      return res.status(400).json({ error: 'Invalid package name or price' });
    }

    const db = await readDb();
    const cat = db.categories.find(c => Number(c.id) === Number(categoryId));
    if (!cat || !Array.isArray(cat.packages) || !cat.packages[Number(packageIndex)]) {
      return res.status(404).json({ error: 'Package not found' });
    }

    cat.packages[Number(packageIndex)] = { name: cleanName, price: numPrice };
    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('PUT /api/admin/packages error:', err);
    res.status(500).json({ error: 'Package update failed' });
  }
});

app.delete('/api/admin/categories/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const db = await readDb();
    db.categories = db.categories.filter(c => Number(c.id) !== Number(req.params.id));
    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('DELETE /api/admin/categories/:id error:', err);
    res.status(500).json({ error: 'Category delete failed' });
  }
});

app.post('/api/admin/deposits/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const db = await readDb();
    const dep = db.deposits.find(d => Number(d.id) === Number(req.params.id));
    if (!dep || dep.status !== 'Pending') {
      return res.status(404).json({ error: 'Pending deposit not found' });
    }

    const approve = Boolean(req.body && req.body.approve);
    dep.status = approve ? 'Approved' : 'Rejected';
    if (approve) {
      db.balance += Number(dep.amount) || 0;
    }

    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('POST /api/admin/deposits/:id error:', err);
    res.status(500).json({ error: 'Deposit update failed' });
  }
});

app.post('/api/admin/orders/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const db = await readDb();
    const ord = db.orders.find(o => Number(o.id) === Number(req.params.id));
    if (!ord || ord.status !== 'Pending') {
      return res.status(404).json({ error: 'Pending order not found' });
    }

    const nextStatus = req.body && req.body.status === 'Completed' ? 'Completed' : 'Rejected';
    ord.status = nextStatus;

    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('POST /api/admin/orders/:id error:', err);
    res.status(500).json({ error: 'Order update failed' });
  }
});

app.post('/api/admin/codes', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  try {
    const code = String((req.body && req.body.code) || '').trim();
    if (!code) return res.status(400).json({ error: 'Code is required' });

    const db = await readDb();
    db.codes.unshift({ code, date: new Date().toLocaleDateString('en-GB') });
    const saved = await writeDb(db);
    res.json({ ok: true, db: saved });
  } catch (err) {
    console.error('POST /api/admin/codes error:', err);
    res.status(500).json({ error: 'Code save failed' });
  }
});

app.use((req, res) => {
  const indexFile = path.join(publicDir, 'index.html');
  if (fs.existsSync(indexFile)) {
    return res.sendFile(indexFile);
  }
  return res.status(404).send('public/index.html not found in repository');
});

initDb()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Server running on ${PORT}`);
    });
  })
  .catch(err => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });
