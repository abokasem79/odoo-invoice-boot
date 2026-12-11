// bot.js - Shawarma City - بدون محاسبة - مخزون فقط
// يعمل مع Inventory + Manufacturing فقط - لا يحتاج اشتراك محاسبة
const express = require('express');
const axios = require('axios');
const app = express();
app.use(express.json({ limit: '50mb' }));

const GREEN_ID = process.env.GREEN_API_ID;
const GREEN_TOKEN = process.env.GREEN_API_TOKEN;
const OPENAI_KEY = process.env.OPENAI_API_KEY;
const ODOO_URL = process.env.ODOO_URL; // مثال: https://mh-hammami.odoo.com
const ODOO_DB = process.env.ODOO_DB; // mh-hammami
const ODOO_USER = process.env.ODOO_USER;
const ODOO_PASS = process.env.ODOO_PASS;

let ODOO_UID = null;

async function odooAuth() {
  if (ODOO_UID) return ODOO_UID;
  const res = await axios.post(`${ODOO_URL}/json/2/common`, {
    jsonrpc: '2.0', method: 'call', id: 1,
    params: { service: 'common', method: 'login', args: [ODOO_DB, ODOO_USER, ODOO_PASS] }
  });
  ODOO_UID = res.data.result;
  console.log('✅ متصل بـ Odoo UID:', ODOO_UID);
  return ODOO_UID;
}

async function odooCall(model, method, args, kwargs = {}) {
  const uid = await odooAuth();
  const res = await axios.post(`${ODOO_URL}/json/2/object`, {
    jsonrpc: '2.0', method: 'call', id: 2,
    params: { service: 'object', method: 'execute_kw', args: [ODOO_DB, uid, ODOO_PASS, model, method, args, kwargs] }
  });
  if (res.data.error) throw new Error(JSON.stringify(res.data.error));
  return res.data.result;
}

async function downloadMedia(chatId, idMessage) {
  const url = `https://api.green-api.com/waInstance${GREEN_ID}/downloadFile/${GREEN_TOKEN}`;
  const res = await axios.post(url, { chatId, idMessage }, { responseType: 'arraybuffer' });
  return Buffer.from(res.data).toString('base64');
}

async function analyzeInvoice(base64, mime) {
  const res = await axios.post('https://api.openai.com/v1/chat/completions', {
    model: 'gpt-4o-mini',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `اقرأ هذه الفاتورة. أعد JSON فقط بهذا الشكل:
        {"is_invoice": true/false, "is_receipt": true/false, "vendor": "اسم المورد", "items": [{"name": "اسم المنتج", "qty": 1, "unit_price": 0}]}
        is_invoice = true فقط إذا كانت فاتورة مشتريات (فاتورة، invoice، bill).
        is_receipt = true إذا كانت إيصال دفع / وصل قبض / receipt / payment.
        إذا كانت إيصال دفع اجعل is_invoice = false.
        ركز على المنتجات: لحم، دجاج، خبز، بطاطس، صوص، خضار، إلخ.` },
        { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }
      ]
    }],
    max_tokens: 2000
  }, { headers: { Authorization: `Bearer ${OPENAI_KEY}` } });
  let txt = res.data.choices[0].message.content.replace(/```json|```/g, '').trim();
  return JSON.parse(txt);
}

app.post('/webhook', async (req, res) => {
  try {
    const body = req.body;
    if (body.typeWebhook !== 'incomingMessageReceived') return res.sendStatus(200);
    // تجاهل رسائلي أنا - لا نرد على أحد أبداً
    // ملاحظة: إذا كان رقمك هو رقم البوت، الرسائل الصادرة منك ستكون fromMe=true وسيتم تجاهلها
    if (body.messageData?.extendedTextMessageData || body.senderData?.sender?.endsWith('@
