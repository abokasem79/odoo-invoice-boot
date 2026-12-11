// bot.js - Shawarma City - بدون محاسبة - مخزون فقط
// يعمل مع Inventory + Manufacturing فقط - لا يحتاج اشتراك محاسبة
const express = require('express');
const axios = require('axios');
const FormData = require('form-data');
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

// تحميل الملف من Green API
async function downloadMedia(chatId, idMessage) {
  const url = `https://api.green-api.com/waInstance${GREEN_ID}/downloadFile/${GREEN_TOKEN}`;
  const res = await axios.post(url, { chatId, idMessage }, { responseType: 'arraybuffer' });
  return Buffer.from(res.data).toString('base64');
}

// تحليل الفاتورة بـ OpenAI Vision
async function analyzeInvoice(base64, mime) {
  const res = await axios.post('https://api.openai.com/v1/chat/completions', {
    model: 'gpt-4o-mini',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: `اقرأ هذه الفاتورة. أعد JSON فقط بهذا الشكل:
        {"is_invoice
