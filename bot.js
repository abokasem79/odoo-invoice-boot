const express = require('express');
const axios = require('axios');
const app = express();
app.use(express.json({ limit: '50mb' }));
const GID = process.env.GREEN_API_ID;
const GTOKEN = process.env.GREEN_API_TOKEN;
const OKEY = process.env.OPENAI_API_KEY;
const OURL = process.env.ODOO_URL;
const ODB = process.env.ODOO_DB;
const OUSER = process.env.ODOO_USER;
const OPASS = process.env.ODOO_PASS;
let OUID = null;
async function oAuth() {
  if (OUID) return OUID;
  const r = await axios.post(OURL + '/json/2/common', { jsonrpc: '2.0', method: 'call', id: 1, params: { service: 'common', method: 'login', args: [ODB, OUSER, OPASS] } });
  OUID = r.data.result; return OUID;
}
async function oCall(m, method, args, kw) {
  const uid = await oAuth();
  const r = await axios.post(OURL + '/json/2/object', { jsonrpc: '2.0', method: 'call', id: 2, params: { service: 'object', method: 'execute_kw', args: [ODB, uid, OPASS, m, method, args, kw || {}] } });
  if (r.data.error) throw new Error(JSON.stringify(r.data.error));
  return r.data.result;
}
async function dl(chatId, idMessage) {
  const r = await axios.post('https://' + GID.slice(0, 4) + '.api.green-api.com/waInstance' + GID + '/downloadFile/' + GTOKEN, { chatId: chatId, idMessage: idMessage }, { responseType: 'arraybuffer' });
  return Buffer.from(r.data).toString('base64');
}
async function ai(base64, mime) {
  const r = await axios.post('https://api.openai.com/v1/chat/completions', { model: 'gpt-4o-mini', messages: [{ role: 'user', content: [{ type: 'text', text: 'Read invoice. Return JSON only: {"is_invoice": true, "is_receipt": false, "vendor": "name", "items": [{"name": "product", "qty": 1, "unit_price": 0}]}' }, { type: 'image_url', image_url: { url: 'data:' + mime + ';base64,' + base64 } }] }], max_tokens: 2000 }, { headers: { Authorization: 'Bearer ' + OKEY } });
  return JSON.parse(r.data.choices[0].message.content.replace(/```json|```/g, '').trim());
}
app.post('/webhook', async (req, res) => {
  try {
    const b = req.body;
    console.log('Webhook:', b.typeWebhook);
    if (b.typeWebhook !== 'incomingMessageReceived') return res.sendStatus(200);
    const type = b.messageData.typeMessage;
    console.log('Type:', type);
    if (type !== 'imageMessage' && type !== 'documentMessage') return res.sendStatus(200);
    const chatId = b.senderData.chatId;
    const idMessage = b.idMessage;
    let mime = 'image/jpeg';
    if (type === 'documentMessage' && b.messageData.fileMessageData && b.messageData.fileMessageData.mimeType) mime = b.messageData.fileMessageData.mimeType;
    const base64 = await dl(chatId, idMessage);
    const data = await ai(base64, mime);
    console.log('AI:', JSON.stringify(data));
    if (data.is_receipt || !data.is_invoice) return res.sendStatus(200);
    for (const item of data.items || []) {
      let p = await oCall('product.template', 'search_read', [[['name', 'ilike', item.name]]], { fields: ['id'], limit: 1 });
      let pid;
      if (p.length > 0) { pid = p[0].id; await oCall('product.template', 'write', [[pid], { standard_price: item.unit_price }]); }
      else { pid = await oCall('product.template', 'create', [{ name: item.name, standard_price: item.unit_price, type: 'product', purchase_ok: true, sale_ok: true }]); }
      await oCall('ir.attachment', 'create', [{ name: 'Invoice ' + data.vendor + '.jpg', type: 'binary', datas: base64, res_model: 'product.template', res_id: pid, mimetype: mime }]);
    }
    console.log('Saved');
    res.sendStatus(200);
  } catch (e) { console.error('Error:', e.message); res.sendStatus(200); }
});
app.get('/', (req, res) => res.send('Shawarma City Bot Live'));
const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Server on ' + PORT));
