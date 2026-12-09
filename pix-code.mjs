function fields(buffer) {
  const values = new Map();
  let offset = 0;
  while (offset < buffer.length) {
    const header = buffer.subarray(offset, offset + 4).toString('ascii');
    if (!/^\d{4}$/.test(header)) return null;
    const tag = header.slice(0, 2);
    const length = Number(header.slice(2));
    offset += 4;
    if (!length || offset + length > buffer.length || values.has(tag)) return null;
    values.set(tag, buffer.subarray(offset, offset + length));
    offset += length;
  }
  return values;
}

function checksum(buffer) {
  let crc = 0xffff;
  for (const byte of buffer) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function isPix(code, total) {
  if (!code.startsWith('000201') || code.length > 2048 || !/6304[\dA-F]{4}$/i.test(code)) return false;
  const buffer = Buffer.from(code, 'utf8');
  if (checksum(buffer.subarray(0, -4)) !== code.slice(-4).toUpperCase()) return false;
  const tags = fields(buffer);
  if (tags?.get('53')?.toString() !== '986' || tags.get('58')?.toString() !== 'BR') return false;
  const merchant = [...tags].some(([tag, value]) =>
    Number(tag) >= 26 && Number(tag) <= 51 &&
    fields(value)?.get('00')?.toString().toLowerCase() === 'br.gov.bcb.pix');
  if (!merchant) return false;
  const amount = tags.get('54')?.toString();
  if (amount === undefined) return true;
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(amount)) return false;
  const [reais, cents = ''] = amount.split('.');
  return Number(reais) * 100 + Number(cents.padEnd(2, '0')) === total;
}

export function findPixCode(data, total) {
  const candidates = new Set();
  const pending = [data];
  for (let visited = 0; pending.length && visited < 5000; visited++) {
    const value = pending.pop();
    if (typeof value === 'string') {
      const code = value.trim();
      if (isPix(code, total)) candidates.add(code);
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) pending.push(child);
    }
  }
  if (pending.length || candidates.size !== 1) return null;
  return candidates.values().next().value;
}
