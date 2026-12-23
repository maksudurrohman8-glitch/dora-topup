require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');

const app = express();
const PORT = process.env.PORT || 3000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || '123456';

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ==================== SCHEMAS ====================
const packageSchema = new mongoose.Schema({
  category: { type: String, required: true, index: true },
  name: { type: String, required: true },
  price: { type: Number, required: true, min: 1 }
}, { timestamps: true });

const orderSchema = new mongoose.Schema({
  orderCode: { type: String, required: true, unique: true },
  packageName: { type: String, required: true },
  price: { type: Number, required: true },
  playerId: { type: String, required: true },
  paymentMethod: { type: String, enum: ['Wallet', 'bKash'], required: true },
  senderNumber: { type: String, required: true },
  trxId: { type: String, required: true, unique: true, trim: true },
  status: { type: String, enum: ['Pending', 'Processing', 'Completed', 'Rejected'], default: 'Pending' }
}, { timestamps: true });

const walletRequestSchema = new mongoose.Schema({
  amount: { type: Number, required: true, min: 10 },
  senderNumber: { type: String, required: true },
  trxId: { type: String, required: true, unique: true, trim: true },
  status: { type: String, enum: ['Pending', 'Completed', 'Rejected'], default: 'Pending' }
}, { timestamps: true });

const walletStateSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true },
  balance: { type: Number, default: 0 }
});

const Package = mongoose.model('Package', packageSchema);
const Order = mongoose.model('Order', orderSchema);
const WalletRequest = mongoose.model('WalletRequest', walletRequestSchema);
const WalletState = mongoose.model('WalletState', walletStateSchema);

// ==================== AUTH MIDDLEWARE ====================
function requireAdmin(req, res, next) {
  const authHeader = req.headers.authorization || '';
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Unauthorized' });

  try {
    const payload = jwt.verify(token, JWT_SECRET);
    if (payload.role !== 'admin') return res.status(403).json({ error: 'Forbidden' });
    req.admin = payload;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// ==================== SEED DEFAULT PACKAGES ====================
async function seedPackages() {
  const count = await Package.countDocuments();
  if (count > 0) return;

  await Package.insertMany([
    { category: 'uid', name: '25 Diamond', price: 22 },
    { category: 'uid', name: '50 Diamond', price: 36 },
    { category: 'uid', name: '115 Diamond', price: 79 },
    { category: 'uid', name: '240 Diamond', price: 158 },
    { category: 'weekly', name: 'Weekly Membership', price: 158 },
    { category: 'weekly', name: 'Monthly Membership', price: 785 },
    { category: 'like', name: '100 Likes Daily', price: 25 },
    { category: 'weeklylite', name: 'Weekly Lite (BD)', price: 55 },
    { category: 'indonesia', name: 'Indo 70 Diamond', price: 85 },
    { category: 'levelup', name: 'Level Up Pass (Full)', price: 195 }
  ]);
}

async function getWalletDoc() {
  let doc = await WalletState.findOne({ key: 'demo_customer' });
  if (!doc) doc = await WalletState.create({ key: 'demo_customer', balance: 0 });
  return doc;
}

// ==================== PUBLIC ROUTES ====================
app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'Diamond Shop BD', payment: 'bKash Only' });
});

app.get('/api/packages', async (req, res) => {
  const filter = req.query.category ? { category: req.query.category } : {};
  const packages = await Package.find(filter).sort({ createdAt: 1 });
  res.json(packages);
});

app.get('/api/wallet', async (req, res) => {
  const doc = await getWalletDoc();
  const requests = await WalletRequest.find().sort({ createdAt: -1 }).limit(20);
  res.json({ balance: doc.balance, requests });
});

app.post('/api/wallet/request', async (req, res) => {
  const amount = Number(req.body.amount);
  const senderNumber = String(req.body.senderNumber || '').trim();
  const trxId = String(req.body.trxId || '').trim().toUpperCase();

  if (!amount || amount < 10 || !senderNumber || !trxId) {
    return res.status(400).json({ error: 'সঠিক অ্যামাউন্ট, বিকাশ নম্বর ও TrxID দিন।' });
  }

  const existing = await WalletRequest.findOne({ trxId });
  if (existing) {
    return res.status(409).json({ error: 'এই bKash TrxID আগে ব্যবহার করা হয়েছে।' });
  }

  const created = await WalletRequest.create({ amount, senderNumber, trxId, status: 'Pending' });
  res.status(201).json(created);
});

app.get('/api/orders', async (req, res) => {
  const orders = await Order.find().sort({ createdAt: -1 }).limit(50);
  res.json(orders);
});

app.post('/api/orders', async (req, res) => {
  const { packageId, playerId, paymentMethod, senderNumber, trxId } = req.body;
  const cleanPlayerId = String(playerId || '').trim();

  if (!packageId || cleanPlayerId.length < 5) {
    return res.status(400).json({ error: 'প্যাকেজ এবং সঠিক Player ID আবশ্যক।' });
  }

  const pkg = await Package.findById(packageId);
  if (!pkg) return res.status(404).json({ error: 'প্যাকেজ পাওয়া যায়নি।' });

  const walletDoc = await getWalletDoc();
  let finalMethod = paymentMethod === 'bKash' ? 'bKash' : 'Wallet';
  let finalSender = String(senderNumber || '').trim();
  let finalTrxId = String(trxId || '').trim().toUpperCase();

  if (finalMethod === 'Wallet') {
    if (walletDoc.balance < pkg.price) {
      return res.status(400).json({ error: 'ওয়ালেটে পর্যাপ্ত ব্যালেন্স নেই।' });
    }
    walletDoc.balance -= pkg.price;
    await walletDoc.save();
    finalSender = 'Wallet';
    finalTrxId = `WALLET-${Date.now()}`;
  } else {
    if (!finalSender || !finalTrxId) {
      return res.status(400).json({ error: 'bKash নম্বর এবং Transaction ID দিন।' });
    }
    const duplicate = await Order.findOne({ trxId: finalTrxId });
    if (duplicate) {
      return res.status(409).json({ error: 'এই bKash TrxID দিয়ে আগে অর্ডার করা হয়েছে।' });
    }
  }

  const orderCode = String(Math.floor(100000 + Math.random() * 900000));
  const order = await Order.create({
    orderCode,
    packageName: pkg.name,
    price: pkg.price,
    playerId: cleanPlayerId,
    paymentMethod: finalMethod,
    senderNumber: finalSender,
    trxId: finalTrxId,
    status: 'Pending'
  });

  res.status(201).json(order);
});

// ==================== ADMIN ROUTES ====================
app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  if (username !== ADMIN_USER || password !== ADMIN_PASS) {
    return res.status(401).json({ error: 'ভুল ইউজারনেম বা পাসওয়ার্ড।' });
  }
  const token = jwt.sign({ role: 'admin', username }, JWT_SECRET, { expiresIn: '12h' });
  res.json({ token });
});

app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  const [orders, walletRequests, packages] = await Promise.all([
    Order.find().sort({ createdAt: -1 }),
    WalletRequest.find().sort({ createdAt: -1 }),
    Package.find().sort({ createdAt: 1 })
  ]);

  const completedSales = orders
    .filter((o) => o.status === 'Completed')
    .reduce((sum, o) => sum + Number(o.price), 0);

  res.json({
    stats: {
      totalOrders: orders.length,
      completedSales,
      pendingOrders: orders.filter((o) => o.status === 'Pending').length,
      totalPackages: packages.length
    },
    orders,
    walletRequests,
    packages
  });
});

app.patch('/api/admin/orders/:id/status', requireAdmin, async (req, res) => {
  const { status } = req.body;
  if (!['Pending', 'Processing', 'Completed', 'Rejected'].includes(status)) {
    return res.status(400).json({ error: 'অবৈধ স্ট্যাটাস।' });
  }
  const updated = await Order.findByIdAndUpdate(req.params.id, { status }, { new: true });
  if (!updated) return res.status(404).json({ error: 'অর্ডার পাওয়া যায়নি।' });
  res.json(updated);
});

app.post('/api/admin/wallet/:id/review', requireAdmin, async (req, res) => {
  const { action } = req.body; // 'approve' | 'reject'
  const doc = await WalletRequest.findById(req.params.id);
  if (!doc) return res.status(404).json({ error: 'রিকোয়েস্ট পাওয়া যায়নি।' });
  if (doc.status !== 'Pending') return res.status(400).json({ error: 'ইতিমধ্যে প্রসেস করা হয়েছে।' });

  if (action === 'approve') {
    doc.status = 'Completed';
    await doc.save();
    const walletDoc = await getWalletDoc();
    walletDoc.balance += doc.amount;
    await walletDoc.save();
  } else if (action === 'reject') {
    doc.status = 'Rejected';
    await doc.save();
  } else {
    return res.status(400).json({ error: 'অবৈধ অ্যাকশন।' });
  }

  res.json(doc);
});

app.post('/api/admin/packages', requireAdmin, async (req, res) => {
  const category = String(req.body.category || '').trim();
  const name = String(req.body.name || '').trim();
  const price = Number(req.body.price);
  if (!category || !name || !price || price < 1) {
    return res.status(400).json({ error: 'ক্যাটাগরি, নাম ও দাম দিন।' });
  }
  const pkg = await Package.create({ category, name, price });
  res.status(201).json(pkg);
});

app.patch('/api/admin/packages/:id', requireAdmin, async (req, res) => {
  const price = Number(req.body.price);
  if (!price || price < 1) return res.status(400).json({ error: 'সঠিক দাম দিন।' });
  const pkg = await Package.findByIdAndUpdate(req.params.id, { price }, { new: true });
  if (!pkg) return res.status(404).json({ error: 'প্যাকেজ পাওয়া যায়নি।' });
  res.json(pkg);
});

app.delete('/api/admin/packages/:id', requireAdmin, async (req, res) => {
  const deleted = await Package.findByIdAndDelete(req.params.id);
  if (!deleted) return res.status(404).json({ error: 'প্যাকেজ পাওয়া যায়নি।' });
  res.json({ ok: true });
});

// ==================== START SERVER ====================
async function start() {
  if (!process.env.MONGODB_URI) {
    console.error('Missing MONGODB_URI in environment variables.');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI);
  await seedPackages();
  app.listen(PORT, () => {
    console.log(`Diamond Shop BD running on port ${PORT}`);
  });
}

start().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
