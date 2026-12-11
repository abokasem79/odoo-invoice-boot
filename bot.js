const express = require('express');
const axios = require('axios');
const app = express();
app.use(express.json({ limit: '50mb' }));

const GREEN_ID = process.env.GREEN_API_ID;
const GREEN_TOKEN = process.env.GREEN_API_TOKEN;
const OPENAI_KEY = process.env.OPENAI_API_KEY;
const ODOO_URL = process.env.ODOO_URL;
const ODOO_DB = process.env.ODOO_DB;
const ODOO_USER = process.env.ODOO_USER;
const ODOO_PASS = process.env.ODOO_PASS;

let ODOO_UID = null;

async function odooAuth() {
  if (ODOO_UID) return ODOO_UID;
  const res = await axios.post(ODOO_URL + '/json/2/common', {
    jsonrpc: '2.0', method: 'call', id: 1,
    params: { service: 'common', method: 'login', args: [ODOO_DB, ODOO_USER, ODOO_PASS] }
  });
  ODOO_UID = res.data.result;
  console.log('Connected Odoo UID:', ODOO_UID);
  return ODOO_UID;
}

async function odooCall(model, method, args, kwargs) {
  const uid = await odooAuth();
  const res = await axios.post(ODOO_URL + '/json/2/object', {
    jsonrpc: '2.0', method: 'call', id: 2,
    params: { service: 'object', method: 'execute_kw', args: [ODOO_DB, uid, ODOO_PASS, model, method, args, kwargs || {}] }
  });
  if (res.data.error) throw new Error(JSON.stringify(res.data.error));
  return res.data.result;
}

async function downloadMedia(chatId, idMessage) {
  const url = 'https://api.green-api.com/waInstance' + GREEN_ID + '/downloadFile/' + GREEN_TOKEN;
  const res = await axios.post(url, { chatId: chatId, idMessage: idMessage }, { responseType: 'arraybuffer' });
  return Buffer.from(res.data).toString('base64');
}

async function analyzeInvoice(base64, mime) {
  const res = await axios.post('https://api.openai.com/v1/chat/completions', {
    model: 'gpt-4o-mini',
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: 'Read this invoice. Return JSON only: {"is_invoice": true/false, "is_receipt": true/false, "vendor": "vendor name", "items": [{"name": "product name", "qty": 1, "unit_price": 0}]}. is_invoice true only for purchase invoice. is_receipt true for payment receipt.' },
        { type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + base64 } }
      ]
    }],
    max_tokens: 2000
  }, { headers: { Authorization: 'Bearer ' + OPENAI_KEY } });
  let txt = res.data.choices[0].message.content.replace(/```json|```/g, '').trim();
  return JSON.parse(txt);
}

app.post('/webhook', async (req, res) => {
  try {
    const body = req.body;
    if (body.typeWebhook !== 'incomingMessageReceived') return res.sendStatus(200);
    if (body.senderData && body.senderData.isMyMessage) return res.sendStatus(200);

    const msg = body.messageData;
    const type = msg.typeMessage;
    if (type !== 'imageMessage' && type !== 'documentMessage') return res.sendStatus(200);

    const chatId = body.senderData.chatId;
    const idMessage = body.idMessage;
    console.log('Invoice received from:', body.senderData.senderName);

    const mime = type === 'imageMessage' ? 'image/jpeg' : 'application/pdf';
    const base64 = await downloadMedia(chatId, idMessage);
    const data = await analyzeInvoice(base64, mime);

    if (data.is_receipt || !data.is_invoice) {
      console.log('Ignored payment receipt from:', data.vendor);
      return res.sendStatus(200);
    }

    console.log('Purchase invoice from:', data.vendor, 'items:', data.items ? data.items.length : 0);

    for (const item of data.items || []) {
      let products = await odooCall('product.template', 'search_read', [[['name', 'ilike', item.name]]], { fields: ['id', 'name', 'standard_price'], limit: 1 });
      let productId;
      if (products.length > 0) {
        productId = products[0].id;
        await odooCall('product.template', 'write', [[productId], { standard_price: item.unit_price }]);
        console.log('Updated cost for ' + item.name + ' to ' + item.unit_price);
      } else {
        productId = await odooCall('product.template', 'create', [{ name: item.name, standard_price: item.unit_price, type: 'product', purchase_ok: true, sale_ok: true }]);
        console.log('New product: ' + item.name);
      }
      await odooCall('ir.attachment', 'create', [{
        name: 'Invoice ' + data.vendor + '.jpg',
        type: 'binary',
        datas: base64,
        res_model: 'product.template',
        res_id: productId,
        mimetype: mime
      }]);
    }

    console.log('Saved to inventory without accounting');
    res.sendStatus(200);
  } catch (e) {
    console.error('Error:', e.message);
    res.sendStatus(200);
  }
});

app.get('/', (req, res) => res.send('Shawarma City Bot - Inventory Only - Live'));
const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Server on ' + PORT));
