import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { buyerDetails, createPix, discountedItems, pixStatus, demoEnabled, pixMode } from './fruitfy.mjs';
import { createReadStream } from 'node:fs';
import { stat, readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('./public', import.meta.url));
const catalog = JSON.parse(await readFile(new URL('./catalog.json', import.meta.url), 'utf8'));
const catalogRevision = createHash('sha256').update(JSON.stringify(catalog)).digest('hex').slice(0, 12);
const types = {
  html: 'text/html; charset=utf-8',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8',
};

function reply(response, status, body) {
  response.writeHead(status, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'});
  response.end(JSON.stringify(body));
}

function quote(ids) {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > catalog.length ||
      ids.some(id => !Number.isInteger(id) || id < 0 || id >= catalog.length) ||
      new Set(ids).size !== ids.length) return null;
  const discount = ids.length >= 5 ? 30 : ids.length >= 3 ? 20 : ids.length >= 2 ? 10 : 0;
  const subtotal = ids.reduce((sum, id) => sum + catalog[id].price, 0);
  return {subtotal, discount, total: Math.round(subtotal * (100 - discount) / 100)};
}

function rejectionMessage(fields, products) {
  fields ??= [];
  const labels = {name: 'nome', email: 'e-mail', phone: 'telefone', cpf: 'CPF'};
  const buyerFields = fields.filter(field => Object.hasOwn(labels, field));
  const issues = buyerFields.map(field => labels[field]);
  if (fields.some(field => field === 'amount' || /\.value$/.test(field))) issues.push('valor do pedido');
  const reasons = {
    inactive: 'produto inativo',
    store_mismatch: 'produto vinculado a outra loja',
    not_found: 'ID não encontrado',
    invalid_format: 'formato do ID inválido',
    unspecified: 'ID do produto recusado',
  };
  if (products.length) {
    for (const product of products) issues.push(product.title + ' (' + reasons[product.reason] + ')');
  } else if (fields.some(field => field.startsWith('items') && !/\.value$/.test(field))) {
    issues.push('cadastro dos produtos');
  }
  return issues.length ? 'A Fruitfy recusou: ' + issues.join(', ') + '.' :
    'A Fruitfy recusou o pedido e não informou qual campo foi rejeitado.';
}

const attempts = new Map();
const attemptLifetime = 60 * 60 * 1000;
const server = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (pathname === '/api/pix/config' && request.method === 'GET') return reply(response, 200, {demo: demoEnabled, mode: pixMode, productDiagnostics: true, catalogRevision});
    if (pathname === '/api/pix/status' && request.method === 'POST') {
      const tracking = request.headers['x-pix-tracking'];
      try {
        const result = await pixStatus(tracking);
        return result ? reply(response, 200, result) : reply(response, 404, {message: 'Pedido não encontrado.'});
      } catch {
        return reply(response, 502, {message: 'Não foi possível consultar o pagamento agora.'});
      }
    }
    if (pathname === '/api/pix') {
      if (request.method !== 'POST') return reply(response, 405, {message: 'Método inválido.'});
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] ?? ''))
        return reply(response, 415, {message: 'Formato de pedido inválido.'});
      let bytes = 0;
      const chunks = [];
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 8192) return reply(response, 413, {message: 'Pedido acima do limite.'});
        chunks.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return reply(response, 400, {message: 'Pedido inválido.'}); }
      const order = quote(body?.ids);
      if (!order) return reply(response, 400, {message: 'Confira os jogos do carrinho.'});
      const games = body.ids.map(id => catalog[id]);
      if (games.some(game => !game.fruitfyId)) {
        return reply(response, 422, {message: 'Neste momento, o Pix está disponível para GTA 4 e Resident Evil 4.'});
      }
      if (pixMode === 'disabled') {
        return reply(response, 503, {message: 'O pagamento via Pix ainda não foi ativado nesta loja.'});
      }
      const buyer = demoEnabled ? {} : buyerDetails(body.buyer);
      if (!buyer) return reply(response, 422, {message: 'Confira o nome, o e-mail, o telefone com DDD e se o CPF de 11 dígitos é válido.'});
      if (typeof body.attempt !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.attempt)) {
        return reply(response, 400, {message: 'Identificador de tentativa inválido.'});
      }
      const now = Date.now();
      for (const [key, entry] of attempts) if (entry.until <= now) attempts.delete(key);
      const items = discountedItems(games, order.total, order.subtotal);
      const fingerprint = createHash('sha256').update(JSON.stringify([buyer, items])).digest('hex');
      let entry = attempts.get(body.attempt);
      if (entry && entry.fingerprint !== fingerprint) {
        return reply(response, 409, {message: 'Esse identificador já pertence a outro pedido.'});
      }
      if (!entry) {
        if (attempts.size >= 2000) return reply(response, 429, {message: 'Tente novamente mais tarde.'});
        entry = { fingerprint, until: now + attemptLifetime, payment: createPix(buyer, items, order.total) };
        attempts.set(body.attempt, entry);
      }
      try {
        const payment = await entry.payment;
        if (!payment) return reply(response, 503, {message: 'O pagamento via Pix ainda está indisponível.'});
        return reply(response, 201, {...payment, total: order.total});
      } catch (error) {
        const products = (error.productRejections ?? []).flatMap(({index, reason}) =>
          games[index] ? [{title:games[index].title,reason}] : []);
        console.warn('[pix] Falha na criação', {
          http: error.providerStatus ?? null,
          code: error.providerCode ?? (error.name === 'TimeoutError' ? 'timeout' : 'connection_failed'),
          fields: error.validationFields ?? [],
          products,
        });
        const rejected = error.providerStatus === 422;
        const denied = [401, 403].includes(error.providerStatus);
        if (rejected) attempts.delete(body.attempt);
        return reply(response, rejected ? 422 : 502, {
          message: rejected ? rejectionMessage(error.validationFields, products) :
            denied ? 'A Fruitfy bloqueou ou recusou a conexão da loja. Nenhum código Pix foi exibido.' :
            'Não foi possível confirmar a criação da cobrança. Confira o painel antes de tentar novamente.',
        });
      }
    }

    if (!['GET', 'HEAD'].includes(request.method)) return reply(response, 405, {message: 'Método inválido.'});
    const file = resolve(publicDir, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!file.startsWith(publicDir + sep)) return reply(response, 404, {message: 'Página não encontrada.'});
    const type = types[file.split('.').pop()];
    if (!type) return reply(response, 404, {message: 'Página não encontrada.'});
    const metadata = await stat(file).catch(() => null);
    if (!metadata?.isFile()) return reply(response, 404, {message: 'Página não encontrada.'});
    response.writeHead(200, {'Content-Type': type, 'Content-Length': metadata.size, 'X-Content-Type-Options': 'nosniff'});
    if (request.method === 'HEAD') return response.end();
    const stream = createReadStream(file);
    stream.on('error', () => response.destroy());
    stream.pipe(response);
  } catch {
    if (!response.headersSent) reply(response, 400, {message: 'Solicitação inválida.'});
    else response.destroy();
  }
});

server.listen(Number(process.env.PORT ?? 3000), process.env.HOST ?? '127.0.0.1');
