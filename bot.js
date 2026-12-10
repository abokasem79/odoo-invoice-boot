const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const qrcode = require('qrcode-terminal');
const pino = require('pino');

async function startBot() {
    const { state, saveCreds } = await useMultiFileAuthState('auth_qr');
    const sock = makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: ['Odoo Bot', 'Chrome', '1.0.0']
    });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
            console.log('=== SCAN THIS QR ===');
            qrcode.generate(qr, { small: true });
            console.log('=== SCAN THIS QR ===');
        }
        if (connection === 'close') {
            const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
            console.log('Closed, reconnect:', shouldReconnect);
            if (shouldReconnect) startBot();
        }
        if (connection === 'open') {
            console.log('✅ BOT CONNECTED SUCCESSFULLY!');
        }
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
