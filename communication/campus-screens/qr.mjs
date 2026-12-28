// Generates the QR code locally (no online service). Usage: bun qr.mjs
import QRCode from 'qrcode@1.5.4';
const URL_TARGET = 'https://canari.emse.fr';
await QRCode.toFile('assets/qr.png', URL_TARGET, { errorCorrectionLevel: 'Q', margin: 2, width: 1000, color: { dark: '#151b2c', light: '#ffffff' } });
const svg = await QRCode.toString(URL_TARGET, { type: 'svg', errorCorrectionLevel: 'Q', margin: 2, color: { dark: '#151b2c', light: '#ffffff' } });
await Bun.write('assets/qr.svg', svg);
console.log('ok', URL_TARGET);
