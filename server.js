require('dotenv').config();
const express = require('express');
const cors = require('cors');
const axios = require('axios');
const crypto = require('crypto');
const path = require('path');


const app = express();
const webPush = require('web-push');
const fs = require('fs');


webPush.setVapidDetails(
  'mailto:luckyboyd837@gmail.com',   // <--- CHANGE THIS to your real email
  process.env.VAPID_PUBLIC_KEY,
  process.env.VAPID_PRIVATE_KEY
);


// Tiny storage file — no database needed for now
const DB_FILE = './pushdb.json';
let pushDb = fs.existsSync(DB_FILE)
  ? JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
  : { subs: {}, recs: {} };
const savePushDb = () => fs.writeFileSync(DB_FILE, JSON.stringify(pushDb));


// 1. The website's bell button calls this to save the phone's address
app.post('/api/push/subscribe', (req, res) => {
  const { phone, subscription } = req.body || {};
  if (!phone || !subscription) return res.status(400).json({ error: 'missing fields' });
  pushDb.subs[phone] = subscription;
  savePushDb();
  res.json({ ok: true });
});


// 2. The website sends the records here so the server can watch due dates
app.post('/api/push/sync', (req, res) => {
  const { phone, records } = req.body || {};
  if (!phone || !records) return res.status(400).json({ error: 'missing fields' });
  pushDb.recs[phone] = records;
  savePushDb();
  res.json({ ok: true });
});


// 3. The daily check — cron-job.org pings this URL every morning
app.get('/api/push/check', (req, res) => {
  const today = new Date().toISOString().slice(0, 10);
  const in7 = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
  let sent = 0;


  for (const [phone, records] of Object.entries(pushDb.recs)) {
    const sub = pushDb.subs[phone];
    if (!sub) continue;


    const dues = records.filter(r => {
      const d = (r.expiryDate || '').slice(0, 10);
      return d === today || d === in7;
    });
    if (!dues.length) continue;


    const total = dues.reduce((s, r) => s + Number(r.amount || 0), 0);
    const names = dues.map(r => r.itemName).join(', ');


    webPush.sendNotification(sub, JSON.stringify({
      title: 'Easy Rent — payments due',
      body: dues.length + ' due (' + total.toLocaleString() + ' FCFA): ' + names
    })).then(() => sent++).catch(err => {
      if (err.statusCode === 404 || err.statusCode === 410) {
        delete pushDb.subs[phone];   // dead address — clean it up
        savePushDb();
      }
    });
  }
  res.json({ ok: true, sent });
});


app.use(cors());
app.use(express.json());


const NOTCHPAY_BASE = 'https://api.notchpay.co';
const PUBLIC_KEY = process.env.NOTCHPAY_PUBLIC_KEY;
const SECRET_KEY = process.env.NOTCHPAY_SECRET_KEY;
const HASH_KEY = process.env.NOTCHPAY_HASH_KEY;


// ============================================
// SERVE YOUR HTML APP (this fixes the error!)
// ============================================
// Serve static files from the parent folder (Desktop)
app.use(express.static(path.join(__dirname, '..')));


// Also serve from current folder as fallback
app.use(express.static(__dirname));


// ============================================
// HEALTH CHECK
// ============================================
app.get('/', (req, res) => {
  res.json({ status: 'EasyRent backend is running', notchpay: 'connected' });
});


// ============================================
// 1. INITIALIZE PAYMENT
// ============================================
app.post('/api/pay/initiate', async (req, res) => {
  try {
    const { amount, currency, phone, email, reference, callback_url } = req.body;


    const response = await axios.post(
      `${NOTCHPAY_BASE}/payments`,
      {
        amount,
        currency: currency || 'XAF',
        phone,
        email,
        reference,
        callback: callback_url,
        description: 'EasyRent Premium Subscription'
      },
      {
        headers: {
          'Authorization': PUBLIC_KEY,
          'Content-Type': 'application/json'
        }
      }
    );


    res.json({
      success: true,
      paymentUrl: response.data.authorization_url,
      reference: response.data.reference,
      transactionId: response.data.id
    });
  } catch (error) {
    console.error('NotchPay init error:', error.response?.data || error.message);
    res.status(500).json({
      success: false,
      message: error.response?.data?.message || 'Payment initialization failed'
    });
  }
});


// ============================================
// 2. VERIFY PAYMENT STATUS
// ============================================
app.get('/api/pay/verify/:reference', async (req, res) => {
  try {
    const { reference } = req.params;


    const response = await axios.get(
      `${NOTCHPAY_BASE}/payments/${reference}`,
      {
        headers: { 'Authorization': PUBLIC_KEY }
      }
    );


    res.json({
      status: response.data.status,
      data: response.data
    });
  } catch (error) {
    console.error('Verify error:', error.response?.data || error.message);
    res.status(500).json({
      status: 'error',
      message: 'Could not verify payment'
    });
  }
});


// ============================================
// 3. WEBHOOK
// ============================================
app.post('/api/pay/webhook', (req, res) => {
  const signature = req.headers['x-notchpay-signature'];
  const payload = JSON.stringify(req.body);


  const expectedSig = crypto
    .createHmac('sha256', HASH_KEY)
    .update(payload)
    .digest('hex');


  if (signature !== expectedSig) {
    console.warn('Invalid webhook signature');
    return res.status(400).send('Invalid signature');
  }


  const event = req.body;
  console.log('Webhook received:', event.event, event.data?.reference);


  if (event.event === 'payment.complete') {
    console.log('Payment completed for reference:', event.data.reference);
  }


  res.status(200).send('OK');
});


// ============================================
// START SERVER
// ============================================
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log('========================================');
  console.log('  ✅ EasyRent Backend is running!');
  console.log(`  🌐 http://localhost:${PORT}`);
  console.log(`  📱 Open your app at: http://localhost:${PORT}/EasyRent-NotchPay.html`);
  console.log('========================================');
});
