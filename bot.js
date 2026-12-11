const express = require('express');
const axios = require('axios');
const app = express();
app.use(express.json());

const ID_INSTANCE = '710722839555';
const API_TOKEN = '76fc45a5bf284edfa57b970e2143c3fff2860949fca24e22a3';
const API_URL = `https://7105.api.green-api.com/waInstance${ID_INSTANCE}`;

async function sendMessage(chatId, text) {
    try {
        await axios.post(`${API_URL}/sendMessage/${API_TOKEN}`, { chatId, message: text });
        console.log('Sent to', chatId);
    } catch (e) { console.log('Send Error:', e.response?.data || e.message); }
}

app.get('/', (req, res) => res.send('Bot is running ✅ Green API'));

app.post('/webhook', async (req, res) => {
    res.sendStatus(200);
    try {
        const data = req.body;
        if (data.typeWebhook !== 'incomingMessageReceived') return;
        const msg = data.messageData?.textMessageData?.textMessage || '';
        const chatId = data.senderData?.chatId;
        if (!chatId || !msg) return;
        console.log('Received:', msg, 'from', chatId);
        if (msg.toLowerCase().includes('hi') || msg.includes('مرحبا')) {
            await sendMessage(chatId, 'مرحبا! البوت يعمل ✅ عن طريق Green API');
        }
    } catch (e) { console.log(e.message); }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Server on', PORT));
