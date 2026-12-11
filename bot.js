const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const pino = require('pino');
const express = require('express');

const app = express();
app.get('/', (req, res) => res.send('Bot is running ✅'));
app.listen(process.env.PORT || 3000, () => console.log('Server on PORT'));

const PHONE_NUMBER = '60183150562';
let pairingRequested = false;

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_final_new');
    const sock = makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: ['Odoo Bot', 'Chrome', '1.0.0'],
        syncFullHistory: false,
        markOnlineOnConnect: false
    });
    sock.ev.on('creds.update', saveCreds);

    if (!state.creds.registered && !pairingRequested) {
        pairingRequested = true;
        setTimeout(async () => {
            try {
                const code = await sock.requestPairingCode(PHONE_NUMBER);
                console.log('=== PAIRING CODE ===');
                console.log(code);
                console.log('====================');
            } catch (e) {
                console.log('Pairing Error:', e.message);
                pairingRequested = false;
            }
        }, 5000);
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            if (shouldReconnect) {
                console.log('Reconnecting in 10 seconds...');
                setTimeout(() => startBot(), 10000);
            }
        }
        if (connection === 'open') console.log('✅ BOT CONNECTED!');
    });

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message || msg.key.fromMe) return;
        const text = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
        if (text.toLowerCase().includes('hi') || text.includes('مرحبا')) {
            await sock.sendMessage(msg.key.remoteJid, { text: 'مرحبا! البوت يعمل ✅' });
        }
    });
}
startBot();
