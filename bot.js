// نظام فواتير أودو - نسخة نظيفة نهائية
// القواعد الذهبية:
// 1. واتساب عادي وليس أعمال
// 2. بدون ضريبة نهائياً - الإجمالي الكلي فقط
// 3. ممنوع إرسال أي رسالة لأي مورد
// 4. التقارير لصاحب النظام فقط - فوراً عند الخطأ + كل 14 يوم

const express = require('express');
const fs = require('fs');
const makeWASocket = require('@whiskeysockets/baileys').default;
const { useMultiFileAuthState, downloadMediaMessage, DisconnectReason } = require('@whiskeysockets/baileys');

const ODOO_URL = process.env.ODOO_URL;
const ODOO_DB = process.env.ODOO_DB;
const ODOO_USER = process.env.ODOO_USER;
const ODOO_PASSWORD = process.env.ODOO_PASSWORD;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = 'gemini-2.5-flash';
const OWNER_NUMBER = (process.env.PHONE_NUMBER || '').replace(/[^0-9]/g, '');
const POST_BILLS = false;
const VERIFY_INVOICES = true;

const app = express();
app.get('/', (req, res) => res.send('✅ يعمل بوت فواتير أودو'));
const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Server on ' + PORT));

let processed = new Set(fs.existsSync('processed.json') ? JSON.parse(fs.readFileSync('processed.json')) : []);
const saveProcessed = () => fs.writeFileSync('processed.json', JSON.stringify([...processed].slice(-2000)));

let stats = { total: 0, success: 0, errors: 0, totalAmount: 0, suppliers: {}, lastReport: Date.now() };
if (fs.existsSync('stats.json')) { try { stats = JSON.parse(fs.readFileSync('stats.json')); } catch(e){} }
const saveStats = () => fs.writeFileSync('stats.json', JSON.stringify(stats));

const PROMPT = `You are an expert invoice data extractor. Read the file and extract as accurately as possible. If it is NOT a supplier invoice/receipt, return exactly: {"is_invoice": false} Otherwise return ONLY valid JSON: {"is_invoice": true, "vendor_name": "...", "invoice_number": "...", "invoice_date": "YYYY-MM-DD or null", "total": number, "lines": [{"description": "...", "qty": number, "price": number}], "confidence": "high|medium|low", "notes": "..."} Rules: Read handwriting character by character. Cross-check total must equal sum of lines. Use null or 0 for anything not found. NEVER invent values. NO TAX. Use total only.`;

async function odooCall(service, method, args) {
  const res = await fetch(ODOO_URL + '/jsonrpc', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'call', params: { service, method, args }, id: Date.now() }) });
  const j = await res.json();
  if (j.error) throw new Error('Odoo: ' + JSON.stringify(j.error));
  return j.result;
}
let uid = null;
async function odooAuth() {
  uid = await odooCall('common', 'authenticate', [ODOO_DB, ODOO_USER, ODOO_PASSWORD, {}]);
  if (!uid) throw new Error('فشل تسجيل الدخول إلى أودو');
  console.log('✅ تم الاتصال بأودو');
}

async function analyzeInvoice(buffer, mimetype) {
  const body = { contents: [{ parts: [{ text: PROMPT }, { inline_data: { mime_type: mimetype, data: buffer.toString('base64') } }] }], generationConfig: { response_mime_type: 'application/json' } };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json();
  const text = (j.candidates?.[0]?.content?.parts || []).map(p => p.text).join('');
  if (!text) throw new Error('Gemini: ' + JSON.stringify(j.error || j));
  return JSON.parse(text.replace(/```json|```/g, '').trim());
}
async function verifyInvoice(buffer, mimetype, draft) {
  const body = { contents: [{ parts: [{ text: 'Here is an invoice file and a draft JSON. Re-examine VERY carefully and return CORRECTED JSON only. Draft:\n' + JSON.stringify(draft) }, { inline_data: { mime_type: mimetype, data: buffer.toString('base64') } }] }], generationConfig: { response_mime_type: 'application/json' } };
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json();
  const text = (j.candidates?.[0]?.content?.parts || []).map(p => p.text).join('');
  if (!text) return draft;
  const corrected = JSON.parse(text.replace(/```json|```/g, '').trim());
  return corrected.is_invoice === false ? draft : corrected;
}

async function getPartnerId(name) {
  const ids = await odooCall('object', 'execute_kw', [ODOO_DB, uid, ODOO_PASSWORD, 'res.partner', 'search', [[['name', 'ilike', name]]], { limit: 1 }]);
  if (ids.length) return ids[0];
  return await odooCall('object', 'execute_kw', [ODOO_DB, uid, ODOO_PASSWORD, 'res.partner', 'create', [{ name, supplier_rank: 1 }]]);
}

async function createBill(data, filename, b64, mimetype) {
  const partnerId = await getPartnerId(String(data.vendor_name || 'مورد غير معروف'));
  const total = Number(data.total || 0);
  let lines = (data.lines || []).map(l => ({ name: String(l.description || 'بند'), quantity: Number(l.qty || 1), price_unit: Number(l.price || 0) }));
  if (!lines.length) lines = [{ name: 'فاتورة ' + (data.invoice_number || ''), quantity: 1, price_unit: total }];
  const vals = { move_type: 'in_invoice', partner_id: partnerId, ref: String(data.invoice_number || ''), invoice_line_ids: lines.map(l => [0, 0, l]), narration: `استخراج تلقائي من واتساب — الثقة: ${data.confidence || 'high'} | الإجمالي: ${total} | ${data.notes || ''}` };
  if (/^\d{4}-\d{2}-\d{2}$/.test(data.invoice_date || '')) vals.invoice_date = data.invoice_date;
  const moveId = await odooCall('object', 'execute_kw', [ODOO_DB, uid, ODOO_PASSWORD, 'account.move', 'create', [vals]]);
  await odooCall('object', 'execute_kw', [ODOO_DB, uid, ODOO_PASSWORD, 'ir.attachment', 'create', [{ name: filename, res_model: 'account.move', res_id: moveId, datas: b64, type: 'binary', mimetype }]]);
  if (POST_BILLS) await odooCall('object', 'execute_kw', [ODOO_DB, uid, ODOO_PASSWORD, 'account.move', 'action_post', [[moveId]]]);
  return moveId;
}

let sock = null;
async function sendToOwner(text, buffer, mimetype, filename) {
  if (!sock || !OWNER_NUMBER) return;
  try {
    const jid = OWNER_NUMBER + '@s.whatsapp.net';
    if (buffer) await sock.sendMessage(jid, { image: buffer, caption: text, fileName: filename });
    else await sock.sendMessage(jid, { text });
  } catch (e) { console.error('فشل إرسال تقرير للمالك:', e.message); }
}
async function sendErrorReport(errorMsg, supplierName, buffer, mimetype) {
  stats.errors++; saveStats();
  const text = `🚨 تقرير خطأ - بوت فواتير أودو\n\nالوقت: ${new Date().toLocaleString('ar-SA')}\nالمورد: ${supplierName || 'غير معروف'}\nالخطأ: ${errorMsg}\n\nلم يتم إرسال أي شيء للمورد. الفاتورة مرفقة هنا للمراجعة.`;
  await sendToOwner(text, buffer, mimetype, 'error_invoice.jpg');
}
async function sendPeriodicReport() {
  const suppliersList = Object.entries(stats.suppliers).map(([n, c]) => `- ${n}: ${c}`).join('\n') || 'لا يوجد';
  const text = `📊 تقرير 14 يوم - بوت فواتير أودو\n\nالفترة: آخر 14 يوم\nإجمالي الفواتير: ${stats.total}\nنجحت ودخلت أودو: ${stats.success}\nفيها خطأ: ${stats.errors}\nإجمالي المبالغ: ${stats.totalAmount}\n\nالموردون:\n${suppliersList}\n\nهذا تقرير تلقائي لك فقط.`;
  await sendToOwner(text, null);
  stats = { total: 0, success: 0, errors: 0, totalAmount: 0, suppliers: {}, lastReport: Date.now() };
  saveStats();
}
setInterval(() => { if (Date.now() - (stats.lastReport || Date.now()) >= 14 * 24 * 60 * 60 * 1000) sendPeriodicReport(); }, 60 * 60 * 1000);

async function processMessage(msg) {
  if (!msg?.key || msg.key.fromMe) return;
  if (processed.has(msg.key.id)) return;
  const docMsg = msg.message?.documentMessage || msg.message?.imageMessage || msg.message?.documentWithCaptionMessage?.message?.documentMessage;
  if (!docMsg) return;
  const supplierName = msg.pushName || '';
  const mimetype = docMsg.mimetype || 'application/pdf';
  const ext = mimetype.includes('pdf') ? 'pdf' : (mimetype.split('/')[1] || 'bin').split(';')[0];
  let buffer = null;
  try { buffer = await downloadMediaMessage(msg, 'buffer', {}); } catch (e) { await sendErrorReport('فشل تحميل ملف الفاتورة: ' + e.message, supplierName, null); processed.add(msg.key.id); saveProcessed(); return; }
  try {
    let data = await analyzeInvoice(buffer, mimetype);
    if (!data.is_invoice) { console.log('⏭️ ليست فاتورة'); processed.add(msg.key.id); saveProcessed(); return; }
    if (VERIFY_INVOICES) data = await verifyInvoice(buffer, mimetype, data);
    const moveId = await createBill(data, `invoice_${data.invoice_number || Date.now()}.${ext}`, buffer.toString('base64'), mimetype);
    stats.total++; stats.success++; stats.totalAmount += Number(data.total || 0);
    if (data.vendor_name) stats.suppliers[data.vendor_name] = (stats.suppliers[data.vendor_name] || 0) + 1;
    saveStats();
    console.log(`✅ فاتورة ${data.invoice_number || ''} من ${data.vendor_name || ''} — أُنشئت في أودو برقم ${moveId}`);
  } catch (e) {
    console.error('❌ خطأ:', e.message);
    await sendErrorReport(e.message, supplierName, buffer, mimetype);
  }
  processed.add(msg.key.id); saveProcessed();
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  sock = makeWASocket({ auth: state, printQRInTerminal: false, browser: ["Odoo Invoice Bot", "Chrome", "1.0"] });
  if (!state.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(OWNER_NUMBER);
        console.log('\n==============================');
        console.log(`PAIRING CODE FOR ${OWNER_NUMBER}: ${code}`);
        console.log('==============================\n');
      } catch (e) { console.log('❌ خطأ في طلب الكود:', e.message); }
    }, 3000);
  }
  sock.ev.on('creds.update', saveCreds);
  sock.ev.on('connection.update', async (u) => {
    if (u.connection === 'open') console.log('✅ متصل بواتساب عادي — النظام يعمل الآن');
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) console.log('❌ تم تسجيل الخروج. احذف مجلد auth وأعد التشغيل.');
      else { console.log('⚠️ انقطع الاتصال — إعادة خلال 5 ثوان...'); setTimeout(start, 5000); }
    }
  });
  sock.ev.on('messages.upsert', async ({ messages }) => { for (const m of messages) { try { await processMessage(m); } catch (e) { console.error('❌ خطأ:', e.message); } } });
}
(async () => { await odooAuth(); await start(); })();
