const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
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

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, key] = stored.split(':');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(derived, 'hex'));
}

const defaultDb = {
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
        { name: '25 Diamond', price: 25 },
        { name: '50 Diamond', price: 40 },
        { name: '115 Diamond', price: 90 },
        { name: '240 Diamond', price: 158 },
        { name: '355 Diamond', price: 237 },
        { name: '480 Diamond', price: 316 },
        { name: '505 Diamond', price: 338 },
        { name: '610 Diamond', price: 400 },
        { name: '850 Diamond', price: 558 },
        { name: '1090 Diamond', price: 716 },
        { name: '1240 Diamond', price: 795 },
        { name: '2530 Diamond', price: 1590 },
        { name: '5060 Diamond', price: 3200 },
        { name: '10120 Diamond', price: 6400 }
      ]
    },
    {
      id: 3,
      title: 'Weekly/Monthly',
      type: 'topup',
      icon: 'fa-calendar-check',
      color: 'from-fuchsia-600 to-purple-800',
      packages: [
        { name: 'Weekly', price: 170 },
        { name: 'Monthly', price: 820 }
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
      title: 'Weekly Lite',
      type: 'topup',
      icon: 'fa-bolt',
      color: 'from-blue-500 to-indigo-700',
      packages: [{ name: 'Weekly Lite', price: 50 }]
    },
    {
      id: 6,
      title: 'LEVEL UP PASS',
      type: 'topup',
      icon: 'fa-arrow-trend-up',
      color: 'from-indigo-600 to-purple-900',
      packages: [{ name: 'Full Level Up (1270 Diamond)', price: 420 }]
    }
  ],
  users: [],
  sessions: {},
  orders: [],
  deposits: [],
  codes: []
};

function normalizeDb(raw) {
  const safe = raw && typeof raw === 'object' ? raw : {};
  return {
    notice: typeof safe.notice === 'string' && safe.notice.trim() ? safe.notice.trim() : defaultDb.notice,
    categories: Array.isArray(safe.categories) && safe.categories.length ? safe.categories : defaultDb.categories,
    users: Array.isArray(safe.users) ? safe.users : [],
    sessions: safe.sessions && typeof safe.sessions === 'object' ? safe.sessions : {},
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

function getAuthUser(req, db) {
  const token = req.headers['x-auth-token'];
  if (!token || typeof token !== 'string') return null;
  const userId = db.sessions[token];
  if (!userId) return null;
  return db.users.find(u => u.id === userId) || null;
}

function isAdmin(req) {
  const headerPin = req.headers['x-admin-pin'];
  return typeof headerPin === 'string' && headerPin === ADMIN_PIN;
}

function buildPublicState(db, user) {
  const recentOrders = db.orders.slice(0, 6).map(o => ({
    id: o.id,
    user: o.userName || o.user || 'Customer',
    pkg: o.pkg,
    price: o.price,
    status: o.status
  }));

  return {
    notice: db.notice,
    categories: db.categories,
    recentOrders,
    user: user ? { id: user.id, name: user.name, phone: user.phone, balance: Number(user.balance || 0) } : null,
    myOrders: user ? db.orders.filter(o => o.userId === user.id) : [],
    codes: user ? db.codes.filter(c => !c.userId || c.userId === user.id) : []
  };
}

app.get('/healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ ok: true });
  } catch {
    res.status(500).json({ ok: false });
  }
});

app.get('/api/state', async (req, res) => {
  try {
    const db = await readDb();
    const user = getAuthUser(req, db);
    res.json(buildPublicState(db, user));
  } catch (err) {
    console.error('GET /api/state error:', err);
    res.status(500).json({ error: 'Database read error' });
  }
});

app.post('/api/auth/register', async (req, res) => {
  try {
    const name = String((req.body && req.body.name) || '').trim();
    const phone = String((req.body && req.body.phone) || '').replace(/\s+/g, '');
    const password = String((req.body && req.body.password) || '');

    if (!name || name.length < 2) return res.status(400).json({ error: 'আপনার নাম লিখুন।' });
    if (!/^01\d{9}$/.test(phone)) return res.status(400).json({ error: 'সঠিক ১১ ডিজিটের মোবাইল নম্বর দিন (যেমন: 017xxxxxxxx)।' });
    if (password.length < 4) return res.status(400).json({ error: 'পাসওয়ার্ড কমপক্ষে ৪ অক্ষরের হতে হবে।' });

    const db = await readDb();
    if (db.users.some(u => u.phone === phone)) {
      return res.status(400).json({ error: 'এই নম্বর দিয়ে আগেই অ্যাকাউন্ট খোলা আছে। লগইন করুন।' });
    }

    const newUser = {
      id: Date.now(),
      name,
      phone,
      passwordHash: hashPassword(password),
      balance: 0,
      createdAt: new Date().toLocaleString('en-GB')
    };
    db.users.push(newUser);
    const token = crypto.randomBytes(24).toString('hex');
    db.sessions[token] = newUser.id;
    const saved = await writeDb(db);

    res.json({ ok: true, token, state: buildPublicState(saved, newUser) });
  } catch (err) {
    console.error('POST /api/auth/register error:', err);
    res.status(500).json({ error: 'রেজিস্ট্রেশন ব্যর্থ হয়েছে।' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const phone = String((req.body && req.body.phone) || '').replace(/\s+/g, '');
    const password = String((req.body && req.body.password) || '');

    const db = await readDb();
    const user = db.users.find(u => u.phone === phone);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: 'মোবাইল নম্বর অথবা পাসওয়ার্ড ভুল!' });
    }

    const token = crypto.randomBytes(24).toString('hex');
    db.sessions[token] = user.id;
    const saved = await writeDb(db);

    res.json({ ok: true, token, state: buildPublicState(saved, user) });
  } catch (err) {
    console.error('POST /api/auth/login error:', err);
    res.status(500).json({ error: 'লগইন ব্যর্থ হয়েছে।' });
  }
});

app.post('/api/auth/logout', async (req, res) => {
  try {
    const token = req.headers['x-auth-token'];
    const db = await readDb();
    if (token && db.sessions[token]) {
      delete db.sessions[token];
      await writeDb(db);
    }
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Logout failed' });
  }
});

app.post('/api/orders', async (req, res) => {
  try {
    const db = await readDb();
    const user = getAuthUser(req, db);
    if (!user) return res.status(401).json({ error: 'অর্ডার করতে আগে লগইন বা অ্যাকাউন্ট খুলুন।' });

    const { categoryId, packageIndex, uid, paymentMethod, trx } = req.body || {};
    const cleanUid = String(uid || '').trim();
    const method = paymentMethod === 'wallet' ? 'wallet' : 'bkash';
    const cleanTrx = String(trx || '').trim();

    if (!cleanUid) return res.status(400).json({ error: 'গেমের আইডি কোড (UID) দিন!' });

    const cat = db.categories.find(c => Number(c.id) === Number(categoryId));
    const pkg = cat && Array.isArray(cat.packages) ? cat.packages[Number(packageIndex)] : null;
    if (!pkg) return res.status(400).json({ error: 'প্যাকেজ সঠিক নয়।' });

    const price = Number(pkg.price);
    if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ error: 'দাম সঠিক নয়।' });

    const userRecord = db.users.find(u => u.id === user.id);
    if (!userRecord) return res.status(404).json({ error: 'ইউজার পাওয়া যায়নি।' });

    let status = 'Pending';
    let finalTrx = 'WALLET';

    if (method === 'wallet') {
      const currentBalance = Number(userRecord.balance || 0);
      if (currentBalance < price) {
        return res.status(400).json({ error: `ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই। প্রয়োজন ৳${price}।` });
      }
      userRecord.balance = currentBalance - price;
    } else {
      if (!cleanTrx) return res.status(400).json({ error: 'bKash Transaction ID (TrxID) দিন!' });
      const duplicate = db.orders.some(o => String(o.trx || '').toLowerCase() === cleanTrx.toLowerCase());
      if (duplicate) return res.status(400).json({ error: 'এই TrxID দিয়ে আগেই অর্ডার করা হয়েছে!' });
      finalTrx = cleanTrx;

      db.deposits.unshift({
        id: Date.now(),
        userId: userRecord.id,
        userName: userRecord.name,
        phone: userRecord.phone,
        amount: price,
        trx: cleanTrx,
        status: 'Pending'
      });
    }

    const orderId = Math.floor(736000 + Math.random() * 9000);
    db.orders.unshift({
      id: orderId,
      userId: userRecord.id,
      userName: userRecord.name,
      phone: userRecord.phone,
      serviceTitle: cat.title,
      pkg: pkg.name,
      price,
      uid: cleanUid,
      trx: finalTrx,
      method: method === 'wallet' ? 'Wallet Pay' : 'bKash',
      date: new Date().toLocaleString('en-GB'),
      status
    });

    const saved = await writeDb(db);
    const updatedUser = saved.users.find(u => u.id === user.id) || userRecord;
    res.json({ ok: true, state: buildPublicState(saved, updatedUser) });
  } catch (err) {
    console.error('POST /api/orders error:', err);
    res.status(500).json({ error: 'Order failed' });
  }
});

app.post('/api/deposits', async (req, res) => {
  try {
    const db = await readDb();
    const user = getAuthUser(req, db);
    if (!user) return res.status(401).json({ error: 'অ্যাড মানি করতে আগে লগইন করুন।' });

    const numAmount = Number(req.body && req.body.amount);
    const cleanTrx = String((req.body && req.body.trx) || '').trim();
    if (!Number.isFinite(numAmount) || numAmount <= 0 || !cleanTrx) {
      return res.status(400).json({ error: 'সঠিক টাকার পরিমাণ ও TrxID দিন!' });
    }

    db.deposits.unshift({
      id: Date.now(),
      userId: user.id,
      userName: user.name,
      phone: user.phone,
      amount: numAmount,
      trx: cleanTrx,
      status: 'Pending'
    });

    const saved = await writeDb(db);
    res.json({ ok: true, state: buildPublicState(saved, user) });
  } catch (err) {
    console.error('POST /api/deposits error:', err);
    res.status(500).json({ error: 'Deposit request failed' });
  }
});

app.post('/api/admin/login', async (req, res) => {
  const { pin } = req.body || {};
  if (typeof pin === 'string' && pin === ADMIN_PIN) {
    const db = await readDb();
    return res.json({ ok: true, adminState: db });
  }
  return res.status(401).json({ error: 'Invalid PIN' });
});

app.post('/api/admin/notice', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  const notice = String((req.body && req.body.notice) || '').trim();
  if (!notice) return res.status(400).json({ error: 'Notice cannot be empty' });
  const db = await readDb();
  db.notice = notice;
  const saved = await writeDb(db);
  res.json({ ok: true, adminState: saved });
});

app.post('/api/admin/categories', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  const { type, title, pkgName, price } = req.body || {};
  const cleanTitle = String(title || '').trim();
  const cleanPkg = String(pkgName || '').trim();
  const numPrice = Number(price);
  if (!cleanTitle || !cleanPkg || !Number.isFinite(numPrice) || numPrice <= 0) {
    return res.status(400).json({ error: 'Invalid data' });
  }
  const db = await readDb();
  const existing = db.categories.find(c => String(c.title).toLowerCase() === cleanTitle.toLowerCase());
  if (existing) existing.packages.push({ name: cleanPkg, price: numPrice });
  else {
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
  res.json({ ok: true, adminState: saved });
});

app.put('/api/admin/packages', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  const { categoryId, packageIndex, name, price } = req.body || {};
  const cleanName = String(name || '').trim();
  const numPrice = Number(price);
  if (!cleanName || !Number.isFinite(numPrice) || numPrice <= 0) {
    return res.status(400).json({ error: 'Invalid package data' });
  }
  const db = await readDb();
  const cat = db.categories.find(c => Number(c.id) === Number(categoryId));
  if (!cat || !Array.isArray(cat.packages) || !cat.packages[Number(packageIndex)]) {
    return res.status(404).json({ error: 'Package not found' });
  }
  cat.packages[Number(packageIndex)] = { name: cleanName, price: numPrice };
  const saved = await writeDb(db);
  res.json({ ok: true, adminState: saved });
});

app.delete('/api/admin/categories/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  const db = await readDb();
  db.categories = db.categories.filter(c => Number(c.id) !== Number(req.params.id));
  const saved = await writeDb(db);
  res.json({ ok: true, adminState: saved });
});

app.post('/api/admin/deposits/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  const db = await readDb();
  const dep = db.deposits.find(d => Number(d.id) === Number(req.params.id));
  if (!dep || dep.status !== 'Pending') return res.status(404).json({ error: 'Not found' });
  const approve = Boolean(req.body && req.body.approve);
  dep.status = approve ? 'Approved' : 'Rejected';
  if (approve && dep.userId) {
    const u = db.users.find(x => x.id === dep.userId);
    if (u) u.balance = Number(u.balance || 0) + (Number(dep.amount) || 0);
  }
  const saved = await writeDb(db);
  res.json({ ok: true, adminState: saved });
});

app.post('/api/admin/orders/:id', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  const db = await readDb();
  const ord = db.orders.find(o => Number(o.id) === Number(req.params.id));
  if (!ord || ord.status !== 'Pending') return res.status(404).json({ error: 'Not found' });

  const nextStatus = req.body && req.body.status === 'Completed' ? 'Completed' : 'Rejected';
  if (nextStatus === 'Rejected' && ord.method === 'Wallet Pay' && ord.userId) {
    const u = db.users.find(x => x.id === ord.userId);
    if (u) u.balance = Number(u.balance || 0) + Number(ord.price || 0);
  }
  ord.status = nextStatus;

  const saved = await writeDb(db);
  res.json({ ok: true, adminState: saved });
});

app.post('/api/admin/codes', async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'Unauthorized' });
  const code = String((req.body && req.body.code) || '').trim();
  if (!code) return res.status(400).json({ error: 'Code required' });
  const db = await readDb();
  db.codes.unshift({ code, date: new Date().toLocaleDateString('en-GB') });
  const saved = await writeDb(db);
  res.json({ ok: true, adminState: saved });
});

app.use((req, res) => {
  const indexFile = path.join(publicDir, 'index.html');
  if (fs.existsSync(indexFile)) return res.sendFile(indexFile);
  return res.status(404).send('public/index.html not found');
});

initDb()
  .then(() => {
    app.listen(PORT, () => console.log(`Server running on ${PORT}`));
  })
  .catch(err => {
    console.error('DB init failed:', err);
    process.exit(1);
  });
