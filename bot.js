const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const express = require('express');

const app = express();
const PORT = process.env.PORT || 3000;
app.get('/', (req, res) => res.send('Bot is running - Pairing Code Mode'));
app.listen(PORT, () => console.log('Server on ' + PORT));

const ODOO_URL = process.env.ODOO_URL;
const ODOO_DB = process.env.ODOO_DB;
const ODOO_USER = process.env.ODOO_USER;
const ODOO_PASSWORD = process.env.ODOO_PASSWORD;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const PHONE_NUMBER = process.env.PHONE_NUMBER;

console.log('Starting Bot - Pairing Mode');
console.log('ODOO_URL set?', !!ODOO_URL);
console.log('PHONE_NUMBER:', PHONE_NUMBER);

async function odooCall(model, method, args, kwargs) {
  kwargs = kwargs || {};
  const base = ODOO_URL.replace(/\/$/, '');
  let res = await fetch(base + '/json/2/common', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service: 'common', method: 'login', args: [ODOO_DB, ODOO_USER, ODOO_PASSWORD] }, id: 1 })
  });
  let data = await res.json();
  const uid = data.result;
  if (!uid) throw new Error('Odoo login failed - check ODOO_USER / PASSWORD / DB');
  res = await fetch(base + '/json/2/object', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service: 'object', method: 'execute_kw', args: [ODOO_DB, uid, ODOO_PASSWORD, model, method, args, kwargs] }, id: 2 })
  });
  data = await res.json();
  if (data.error) throw new Error(JSON.stringify(data.error));
  return data.result;
}

async function askGemini(text) {
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=' + GEMINI_API_KEY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text: 'انت مساعد فواتير. حول هذا النص لبيانات فاتورة JSON فقط بدون اي شرح. الشكل: {"customer":"اسم العميل","items":[{"name":"المنتج","qty":1,"price":0}],"note":"ملاحظة"} النص: ' + text }] }] })
    });
    const data = await res.json();
    let out = data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts && data.candidates[0].content.parts[0] ? data.candidates[0].content.parts[0].text : '';
    out = out.replace(/```json/g, '').replace(/```/g, '').trim();
    return JSON.parse(out);
  } catch (e) {
    console.log('Gemini error', e.message);
    return null;
  }
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version: version, auth: state, printQRInTerminal: false, browser: ['Odoo Bot', 'Chrome', '1.0'] });
  sock.ev.on('creds.update', saveCreds);

  if (!sock.authState.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(PHONE_NUMBER);
        console.log('====================================');
        console.log('PAIRING CODE: ' + code);
        console.log('ادخل هذا الكود في واتساب > الاجهزة المرتبطة > ربط برقم الهاتف');
        console.log('====================================');
      } catch (e) {
        console.log('Pairing error', e.message);
      }
    }, 3000);
  }

  sock.ev.on('connection.update', (u) => {
    const connection = u.connection;
    const lastDisconnect = u.lastDisconnect;
    console.log('Connection:', connection);
    if (connection === 'close') {
      const shouldReconnect = lastDisconnect && lastDisconnect.error && lastDisconnect.error.output ? lastDisconnect.error.output.statusCode !== DisconnectReason.loggedOut : true;
      console.log('Reconnect?', shouldReconnect);
      if (shouldReconnect) startBot();
    }
    if (connection === 'open') console.log('WHATSAPP CONNECTED SUCCESSFULLY');
  });

  sock.ev.on('messages.upsert', async (upsert) => {
    const m = upsert.messages[0];
    if (!m || !m.message || m.key.fromMe) return;
    const text = m.message.conversation || (m.message.extendedTextMessage ? m.message.extendedTextMessage.text : '');
    if (!text) return;
    const from = m.key.remoteJid;
    console.log('Message from ' + from + ' : ' + text);
    try {
      const parsed = await askGemini(text);
      if (!parsed) {
        await sock.sendMessage(from, { text: 'لم افهم، اكتب مثلا: فاتورة لاحمد 2 منتج بسعر 100' });
        return;
      }
      await sock.sendMessage(from, { text: 'تم فهم الطلب:\nالعميل: ' + parsed.customer + '\nسانشئ الفاتورة في اودو...' });
      let partnerId;
      const found = await odooCall('res.partner', 'search', [[[ 'name', '=', parsed.customer ]]], { limit: 1 });
      if (found.length) partnerId = found[0];
      else partnerId = await odooCall('res.partner', 'create', [{ name: parsed.customer }]);
      const lines = parsed.items.map((i) => [0, 0, { name: i.name, quantity: i.qty, price_unit: i.price }]);
      const invId = await odooCall('account.move', 'create', [{ partner_id: partnerId, move_type: 'out_invoice', invoice_line_ids: lines, narration: parsed.note || '' }]);
      await odooCall('account.move', 'action_post', [[invId]]);
      await sock.sendMessage(from, { text: 'تم انشاء فاتورة رقم ' + invId + ' للعميل ' + parsed.customer + ' في اودو' });
    } catch (e) {
      console.log('Error processing', e.message);
      await sock.sendMessage(from, { text: 'حدث خطأ في اودو: ' + e.message });
    }
  });
}

startBot();
