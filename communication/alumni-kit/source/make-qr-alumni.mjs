// QR code of the Portail's /alumni page, the single entry point of the kit. Usage: bun make-qr-alumni.mjs
import QRCode from 'qrcode@1.5.4';
await QRCode.toFile('visuels/qr-alumni.png', 'https://portail-etu.emse.fr/alumni', { errorCorrectionLevel: 'Q', margin: 2, width: 800, color: { dark: '#151b2c', light: '#ffffff' } });
console.log('ok');
