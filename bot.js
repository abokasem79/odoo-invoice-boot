// Shawarma City - Bot التقاط فواتير المشتريات فقط - بدون أي رد
const express = require('express');
const axios = require('axios');
const FormData = require('form-data');
const app = express();
app.use(express.json({ limit: '50mb' }));

const ODOO_URL = process.env.ODOO_URL;
const ODOO_DB = process.env.ODOO_DB;
const ODOO_USER = process.env.ODOO_USER || process.env.ODOO_LOGIN;
const ODOO_KEY = process.env.ODOO_API_KEY;
const OPENAI_KEY = process.env.OPENAI_API_KEY;
const GREEN_ID = process.env.GREENAPI_IDINSTANCE;
const GREEN_TOKEN = process.env.GREENAPI_APITOKENINSTANCE;

// 1. استقبال Webhook من Green API - بدون رد أبدا
app.post('/webhook', async (req, res) => {
  res.sendStatus(200); // نرد OK لـ Green API فقط، لا نرسل واتساب
  try {
    const body = req.body;
    const msg = body.messageData || {};
    const sender = body.senderData?.chatId || '';
    const type = msg.typeMessage;

    // فقط صورة أو PDF
    if (type !== 'imageMessage' && type !== 'documentMessage') return;
    console.log('📥 فاتورة واردة من:', sender);

    // 2. تحميل الملف من Green API
    const dl = await axios.post(`https://api.green-api.com/waInstance${GREEN_ID}/downloadFile/${GREEN_TOKEN}`, {
      chatId: sender, idMessage: body.idMessage
    });
    const fileUrl = dl.data.downloadUrl;
    const fileData = await axios.get(fileUrl, { responseType: 'arraybuffer' });
    const base64 = Buffer.from(fileData.data).toString('base64');
    const mime = type === 'documentMessage' ? 'application/pdf' : 'image/jpeg';

    // 3. تحليل بالذكاء الاصطناعي - OpenAI Vision
    const ai = await axios.post('https://api.openai.com/v1/chat/completions', {
      model: 'gpt-4o',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: `أنت محاسب شاورما سيتي. حلل هذه الفاتورة. إذا كانت إيصال دفع أو سند قبض أو Payment Receipt أعد فقط {"type":"receipt"} وتوقف. إذا كانت فاتورة مشتريات من مورد (مطبوعة أو بخط اليد أو PDF) أعد JSON فقط بهذا الشكل: {"type":"invoice","supplier":"اسم المورد","date":"YYYY-MM-DD","invoice_number":"...","items":[{"name":"اسم الصنف","qty":0,"price":0}],"total":0} لا تضف أي نص آخر. الأسعار كلها هي تكلفة Cost.` },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${base64}` } }
        ]
      }]
    }, { headers: { Authorization: `Bearer ${OPENAI_KEY}` } });

    let parsed;
    try { parsed = JSON.parse(ai.data.choices[0].message.content.replace(/```json|```/g, '')); } catch(e){ return; }
    if (parsed.type !== 'invoice') { console.log('❌ تم تجاهل إيصال دفع'); return; }
    console.log('✅ فاتورة مشتريات:', parsed.supplier, parsed.total);

    // 4. رفع لـ Odoo - إنشاء Bill وتحديث التكلفة فقط
    const odoo = await axios.post(`${ODOO_URL}/json/2/common`, { jsonrpc:'2.0', method:'call', params:{ service:'common', method:'login', args:[ODOO_DB, ODOO_USER, ODOO_KEY] } });
    const uid = odoo.data.result;
    const call = async (model, method, args) => {
      const r = await axios.post(`${ODOO_URL}/json/2/object`, { jsonrpc:'2.0', method:'call', params:{ service:'object', method:'execute_kw', args:[ODOO_DB, uid, ODOO_KEY, model, method, args] } });
      return r.data.result;
    };

    // البحث عن المورد أو إنشاؤه
    let partner = await call('res.partner', 'search', [[['name','=',parsed.supplier]]]);
    let partnerId = partner[0];
    if (!partnerId) partnerId = await call('res.partner', 'create', [{ name: parsed.supplier, supplier_rank: 1 }]);

    // إنشاء فاتورة مشتريات Bill
    const lines = [];
    for (const it of parsed.items) {
      let prod = await call('product.product', 'search', [[['name','=',it.name]]]);
      let prodId = prod[0];
      if (!prodId) {
        prodId = await call('product.product', 'create', [{ name: it.name, type: 'product', purchase_ok: true, standard_price: it.price }]);
      } else {
        // تحديث التكلفة فقط، لا نلمس سعر البيع أبدا
        await call('product.product', 'write', [[prodId], { standard_price: it.price }]);
      }
      lines.push([0, 0, { product_id: prodId, name: it.name, quantity: it.qty, price_unit: it.price }]);
    }
    await call('account.move', 'create', [{ move_type: 'in_invoice', partner_id: partnerId, ref: parsed.invoice_number, invoice_date: parsed.date, invoice_line_ids: lines }]);
    console.log('✅ تم حفظ الفاتورة في Odoo - التكلفة محدثة');

  } catch (e) { console.log('خطأ:', e.message); }
});

app.get('/', (req,res) => res.send('Shawarma City Bot - Capture Only - No Reply'));
app.listen(process.env.PORT || 10000, () => console.log('Bot Live'));
