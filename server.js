require('dotenv').config();
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');

const app = express();
const PORT = process.env.PORT || 8080;

const MONGODB_URI = process.env.MONGODB_URI;
const JWT_SECRET = process.env.JWT_SECRET;
const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASS = process.env.ADMIN_PASS;
const ADMIN_PANEL_FILE = process.env.ADMIN_PANEL_FILE || 'dsbd-secret-panel-8492.html';

if (!MONGODB_URI || !JWT_SECRET || !ADMIN_USER || !ADMIN_PASS) {
  console.error('Missing required env vars: MONGODB_URI, JWT_SECRET, ADMIN_USER, ADMIN_PASS');
  process.exit(1);
}

app.use(cors());
app.use(express.json({ limit: '1mb' }));

// Block direct public access to admin.html if anyone requests it
app.get('/admin.html', (req, res) => {
  res.status(404).send('Not Found');
});

// Serve hidden admin panel on its dedicated secret URL
const adminRoutePath = `/${ADMIN_PANEL_FILE}`;
app.get(adminRoutePath, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', ADMIN_PANEL_FILE));
});

// Serve public storefront assets (excluding admin.html)
app.use(
  express.static(path.join(__dirname, 'public'), {
    index: 'index.html',
    setHeaders: (res, filePath) => {
      if (path.basename(filePath) === 'admin.html') {
        res.status(404);
      }
    }
  })
);

// Schemas
const packageSchema = new mongoose.Schema(
  {
    category: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    price: { type: Number, required: true, min: 1 }
  },
  { timestamps: true }
);

const orderSchema = new mongoose.Schema(
  {
    orderCode: { type: String, required: true, unique: true },
    clientId: { type: String, required: true, index: true },
    packageId: { type: mongoose.Schema.Types.ObjectId, ref: 'Package' },
    packageName: { type: String, required: true },
    price: { type: Number, required: true, min: 1 },
    playerId: { type: String, required: true, trim: true },
    paymentMethod: { type: String, enum: ['Wallet', 'bKash'], required: true },
    senderNumber: { type: String, default: '' },
    trxId: { type: String, default: '' },
    status: {
      type: String,
      enum: ['Pending', 'Processing', 'Completed', 'Rejected'],
      default: 'Pending'
    }
  },
  { timestamps: true }
);

const walletRequestSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, index: true },
    amount: { type: Number, required: true, min: 10 },
    senderNumber: { type: String, required: true, trim: true },
    trxId: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ['Pending', 'Completed', 'Rejected'],
      default: 'Pending'
    }
  },
  { timestamps: true }
);

const walletAccountSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, unique: true },
    balance: { type: Number, default: 0, min: 0 }
  },
  { timestamps: true }
);

const Package = mongoose.model('Package', packageSchema);
const Order = mongoose.model('Order', orderSchema);
const WalletRequest = mongoose.model('WalletRequest', walletRequestSchema);
const WalletAccount = mongoose.model('WalletAccount', walletAccountSchema);

function getClientId(req) {
  const raw = String(req.headers['x-client-id'] || '').trim();
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(raw)) return raw;
  return 'guest_default';
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a));
  const bufB = Buffer.from(String(b));
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function requireAdmin(req, res, next) {
  const auth = String(req.headers.authorization || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    req.admin = payload;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

async function seedDefaultPackages() {
  const count = await Package.countDocuments();
  if (count > 0) return;

  await Package.insertMany([
    { category: 'uid', name: 'Weekly', price: 158 },
    { category: 'uid', name: 'Monthly', price: 785 },
    { category: 'uid', name: '25 Diamond', price: 22 },
    { category: 'uid', name: '50 Diamond', price: 36 },
    { category: 'uid', name: '115 Diamond', price: 79 },
    { category: 'uid', name: '240 Diamond', price: 158 },
    { category: 'uid', name: '355 Diamond', price: 237 },
    { category: 'uid', name: '480 Diamond', price: 316 },
    { category: 'uid', name: '505 Diamond', price: 338 },
    { category: 'uid', name: '610 Diamond', price: 400 },
    { category: 'weekly', name: 'Weekly Membership', price: 158 },
    { category: 'weekly', name: 'Monthly Membership', price: 785 },
    { category: 'weekly', name: '3X Weekly', price: 474 },
    { category: 'diamond', name: '115 Diamond', price: 79 },
    { category: 'diamond', name: '240 Diamond', price: 158 },
    { category: 'diamond', name: '505 Diamond', price: 338 },
    { category: 'diamond', name: '1090 Diamond', price: 720 },
    { category: 'weeklylite', name: 'Weekly Lite', price: 45 },
    { category: 'like', name: '100 Likes (Daily)', price: 25 },
    { category: 'indonesia', name: '86 Diamonds (ID)', price: 135 },
    { category: 'indonesia', name: '172 Diamonds (ID)', price: 265 },
    { category: 'levelup', name: 'Level Up Pass', price: 160 }
  ]);
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true, dbConnected: mongoose.connection.readyState === 1 });
});

// Public APIs
app.get('/api/packages', async (req, res) => {
  try {
    const filter = {};
    if (req.query.category) filter.category = String(req.query.category).trim();
    const packages = await Package.find(filter).sort({ price: 1, createdAt: 1 });
    res.json(packages);
  } catch (err) {
    res.status(500).json({ error: 'প্যাকেজ লোড করা যায়নি।' });
  }
});

app.get('/api/orders', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const orders = await Order.find({ clientId }).sort({ createdAt: -1 }).limit(50);
    res.json(orders);
  } catch {
    res.status(500).json({ error: 'অর্ডার লোড করা যায়নি।' });
  }
});

app.post('/api/orders', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const { packageId, playerId, paymentMethod, senderNumber, trxId } = req.body || {};

    const cleanPlayerId = String(playerId || '').trim();
    if (cleanPlayerId.length < 5) {
      return res.status(400).json({ error: 'সঠিক Player ID দিন।' });
    }

    const pkg = await Package.findById(packageId);
    if (!pkg) {
      return res.status(404).json({ error: 'প্যাকেজ পাওয়া যায়নি।' });
    }

    const method = paymentMethod === 'bKash' ? 'bKash' : 'Wallet';
    const cleanSender = String(senderNumber || '').trim();
    const cleanTrx = String(trxId || '').trim();

    if (method === 'bKash' && (!cleanSender || !cleanTrx)) {
      return res.status(400).json({ error: 'bKash নম্বর এবং Transaction ID দিন।' });
    }

    if (method === 'Wallet') {
      const updatedAccount = await WalletAccount.findOneAndUpdate(
        { clientId, balance: { $gte: pkg.price } },
        { $inc: { balance: -pkg.price } },
        { new: true }
      );
      if (!updatedAccount) {
        return res.status(400).json({ error: 'ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই।' });
      }
    }

    const orderCode = String(Math.floor(100000 + Math.random() * 900000));
    const order = await Order.create({
      orderCode,
      clientId,
      packageId: pkg._id,
      packageName: pkg.name,
      price: pkg.price,
      playerId: cleanPlayerId,
      paymentMethod: method,
      senderNumber: cleanSender,
      trxId: cleanTrx,
      status: 'Pending'
    });

    res.status(201).json(order);
  } catch (err) {
    res.status(500).json({ error: 'অর্ডার তৈরি করা যায়নি।' });
  }
});

app.get('/api/wallet', async (req, res) => {
  try {
    const clientId = getClientId(req);
    let account = await WalletAccount.findOne({ clientId });
    if (!account) {
      account = await WalletAccount.create({ clientId, balance: 0 });
    }
    const requests = await WalletRequest.find({ clientId }).sort({ createdAt: -1 }).limit(30);
    res.json({ balance: account.balance, requests });
  } catch {
    res.status(500).json({ error: 'ওয়ালেট তথ্য লোড করা যায়নি।' });
  }
});

app.post('/api/wallet/request', async (req, res) => {
  try {
    const clientId = getClientId(req);
    const amount = Number(req.body?.amount);
    const senderNumber = String(req.body?.senderNumber || '').trim();
    const trxId = String(req.body?.trxId || '').trim();

    if (!Number.isFinite(amount) || amount < 10) {
      return res.status(400).json({ error: 'সর্বনিম্ন ১০ টাকা অ্যাড করুন।' });
    }
    if (!senderNumber || !trxId) {
      return res.status(400).json({ error: 'bKash নম্বর ও TrxID দিন।' });
    }

    const created = await WalletRequest.create({
      clientId,
      amount,
      senderNumber,
      trxId,
      status: 'Pending'
    });
    res.status(201).json(created);
  } catch {
    res.status(500).json({ error: 'রিকোয়েস্ট পাঠানো যায়নি।' });
  }
});

// Admin Auth
app.post('/api/admin/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');

  if (!timingSafeEqualStr(username, ADMIN_USER) || !timingSafeEqualStr(password, ADMIN_PASS)) {
    return res.status(401).json({ error: 'ভুল ইউজারনেম বা পাসওয়ার্ড!' });
  }

  const token = jwt.sign({ role: 'admin', username }, JWT_SECRET, { expiresIn: '12h' });
  return res.json({ token });
});

// Admin Protected APIs
app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  try {
    const [orders, walletRequests, packages] = await Promise.all([
      Order.find().sort({ createdAt: -1 }).limit(200),
      WalletRequest.find().sort({ createdAt: -1 }).limit(200),
      Package.find().sort({ category: 1, price: 1 })
    ]);

    const completedSales = orders
      .filter((o) => o.status === 'Completed')
      .reduce((sum, o) => sum + Number(o.price || 0), 0);

    const pendingOrders = orders.filter((o) => o.status === 'Pending').length;

    res.json({
      stats: {
        totalOrders: orders.length,
        completedSales,
        pendingOrders,
        totalPackages: packages.length
      },
      orders,
      walletRequests,
      packages
    });
  } catch {
    res.status(500).json({ error: 'ওভারভিউ লোড করা যায়নি।' });
  }
});

app.patch('/api/admin/orders/:id/status', requireAdmin, async (req, res) => {
  try {
    const status = String(req.body?.status || '');
    if (!['Pending', 'Processing', 'Completed', 'Rejected'].includes(status)) {
      return res.status(400).json({ error: 'অবৈধ স্ট্যাটাস।' });
    }

    const updated = await Order.findByIdAndUpdate(
      req.params.id,
      { status },
      { new: true }
    );
    if (!updated) return res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি।' });
    res.json(updated);
  } catch {
    res.status(500).json({ error: 'স্ট্যাটাস আপডেট করা যায়নি।' });
  }
});

app.post('/api/admin/wallet/:id/review', requireAdmin, async (req, res) => {
  try {
    const action = String(req.body?.action || '');
    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ error: 'অবৈধ অ্যাকশন।' });
    }

    const nextStatus = action === 'approve' ? 'Completed' : 'Rejected';
    const walletReq = await WalletRequest.findOneAndUpdate(
      { _id: req.params.id, status: 'Pending' },
      { status: nextStatus },
      { new: true }
    );

    if (!walletReq) {
      return res.status(404).json({ error: 'Pending রিকোয়েস্ট পাওয়া যায়নি।' });
    }

    if (action === 'approve') {
      await WalletAccount.findOneAndUpdate(
        { clientId: walletReq.clientId },
        { $inc: { balance: Number(walletReq.amount) } },
        { upsert: true, new: true }
      );
    }

    res.json(walletReq);
  } catch {
    res.status(500).json({ error: 'ওয়ালেট যাচাই করা যায়নি।' });
  }
});

// Admin manual add money to any client wallet
app.post('/api/admin/wallet/add-money', requireAdmin, async (req, res) => {
  try {
    const clientId = String(req.body?.clientId || 'guest_default').trim() || 'guest_default';
    const amount = Number(req.body?.amount);
    const note = String(req.body?.note || 'Admin Add Money').trim();

    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'সঠিক টাকার পরিমাণ দিন।' });
    }

    const account = await WalletAccount.findOneAndUpdate(
      { clientId },
      { $inc: { balance: amount } },
      { upsert: true, new: true }
    );

    await WalletRequest.create({
      clientId,
      amount,
      senderNumber: 'ADMIN',
      trxId: note || `ADM-${Date.now()}`,
      status: 'Completed'
    });

    res.json({ balance: account.balance });
  } catch {
    res.status(500).json({ error: 'ওয়ালেটে টাকা যোগ করা যায়নি।' });
  }
});

app.post('/api/admin/packages', requireAdmin, async (req, res) => {
  try {
    const category = String(req.body?.category || '').trim();
    const name = String(req.body?.name || '').trim();
    const price = Number(req.body?.price);

    if (!category || !name || !Number.isFinite(price) || price < 1) {
      return res.status(400).json({ error: 'ক্যাটাগরি, নাম ও সঠিক দাম দিন।' });
    }

    const created = await Package.create({ category, name, price });
    res.status(201).json(created);
  } catch {
    res.status(500).json({ error: 'প্যাকেজ যোগ করা যায়নি।' });
  }
});

app.patch('/api/admin/packages/:id', requireAdmin, async (req, res) => {
  try {
    const price = Number(req.body?.price);
    if (!Number.isFinite(price) || price < 1) {
      return res.status(400).json({ error: 'সঠিক দাম দিন।' });
    }

    const updated = await Package.findByIdAndUpdate(
      req.params.id,
      { price },
      { new: true }
    );
    if (!updated) return res.status(404).json({ error: 'প্যাকেজ পাওয়া যায়নি।' });
    res.json(updated);
  } catch {
    res.status(500).json({ error: 'দাম আপডেট করা যায়নি।' });
  }
});

app.delete('/api/admin/packages/:id', requireAdmin, async (req, res) => {
  try {
    const deleted = await Package.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ error: 'প্যাকেজ পাওয়া যায়নি।' });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'প্যাকেজ মুছে ফেলা যায়নি।' });
  }
});

async function startServer() {
  try {
    await mongoose.connect(MONGODB_URI);
    await seedDefaultPackages();
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Diamond Shop BD running on port ${PORT}`);
    });
  } catch (err) {
    console.error('Startup error:', err);
    process.exit(1);
  }
}

startServer();
