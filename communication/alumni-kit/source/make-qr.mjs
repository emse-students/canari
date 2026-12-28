// Generates one QR code per service, locally (no online service). Usage: bun make-qr.mjs
import QRCode from 'qrcode@1.5.4';
const T = {
  canari: 'https://canari.emse.fr', miconnect: 'https://miconnect.emse.fr', migallery: 'https://gallery.mitv.fr',
  sky: 'https://sky.emse.fr', portail: 'https://portail-etu.emse.fr', cercle: 'https://cercle.emse.fr',
};
for (const [k, url] of Object.entries(T)) {
  await QRCode.toFile(`visuels/qr-${k}.png`, url, { errorCorrectionLevel: 'Q', margin: 2, width: 800, color: { dark: '#151b2c', light: '#ffffff' } });
  console.log(k, url);
}
