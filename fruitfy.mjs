import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { findPixCode } from './pix-code.mjs';

const token = process.env.FRUITFY_TOKEN?.trim();
const store = process.env.FRUITFY_STORE_ID?.trim();
const mode = process.env.PIX_MODE?.trim();
const demo = mode === 'demo';
const enabled = mode === 'live' && Boolean(token && store);
export const pixMode = demo ? 'demo' : enabled ? 'live' : 'disabled';
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function buyerDetails(input) {
  if (!input || ['name','email','phone','cpf'].some(key => typeof input[key] !== 'string')) return null;
  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const rawPhone = input.phone.replace(/\D/g, '');
  const phone = rawPhone.length <= 11 ? '55' + rawPhone : rawPhone;
  const cpf = input.cpf.replace(/\D/g, '');
  if (name.length < 3 || name.length > 120 || email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      !/^55\d{10,11}$/.test(phone) || !validCpf(cpf)) return null;
  return { name, email, phone, cpf };
}

function validCpf(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  const digits = [...cpf].map(Number);
  return [9, 10].every(count => {
    const sum = digits.slice(0, count).reduce((total, digit, index) => total + digit * (count + 1 - index), 0);
    return ((sum * 10) % 11) % 10 === digits[count];
  });
}

function validationFields(errors) {
  if (!errors || typeof errors !== 'object') return [];
  const paths = new Set();
  const visit = (value, prefix, depth) => {
    if (depth > 4 || !value || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      const path = (prefix ? prefix + '.' + key : key).toLowerCase().replace(/\[(\d+)\]/g, '.$1');
      if (/^(name|email|phone|cpf|amount|items(?:\.\d+(?:\.(?:id|value|quantity))?)?)$/.test(path)) {
        if (!child || typeof child !== 'object' || (Array.isArray(child) && child.every(item => typeof item === 'string'))) paths.add(path);
      }
      visit(child, path, depth + 1);
    }
  };
  visit(errors, '', 0);
  return [...paths].slice(0, 15);
}

function productRejections(errors, fields) {
  return fields.flatMap(field => {
    const index = /^items\.(\d+)\.id$/.exec(field)?.[1];
    if (index === undefined) return [];
    const detail = errors[field] ?? errors.items?.[index]?.id;
    const message = (Array.isArray(detail) ? detail : [detail]).filter(value => typeof value === 'string')
      .join(' ').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    let reason = 'unspecified';
    if (/inativ|inactive|desativ|unpublished|disabled/.test(message)) reason = 'inactive';
    else if (/outra loja|another store|nao pertence|does not belong/.test(message)) reason = 'store_mismatch';
    else if (/nao (existe|encontrad)|not found|does not exist/.test(message)) reason = 'not_found';
    else if (/formato|format/.test(message)) reason = 'invalid_format';
    return [{index:Number(index),reason}];
  });
}

export function discountedItems(games, total, subtotal) {
  let allocated = 0, running = 0;
  return games.map(game => {
    running += game.price;
    const next = Math.round(running * total / subtotal);
    const value = next - allocated;
    allocated = next;
    return { id: game.fruitfyId, value, quantity: 1 };
  });
}

async function fruitfy(path, payload) {
  const response = await fetch('https://api.fruitfy.io/api/' + path, {
    method: payload ? 'POST' : 'GET',
    headers: {
      Authorization: 'Bearer ' + token, 'Store-Id': store,
      'Content-Type': 'application/json', Accept: 'application/json',
    },
    body: payload ? JSON.stringify(payload) : undefined,
    signal: AbortSignal.timeout(12000),
    redirect: 'error',
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.success !== true || !result.data) {
    const error = new Error('Fruitfy request failed');
    error.providerStatus = response.status;
    error.providerCode = result ? 'json_response' : 'non_json_response';
    if (response.status === 422) {
      error.validationFields = validationFields(result?.errors);
      error.productRejections = productRejections(result?.errors, error.validationFields);
    }
    throw error;
  }
  return result.data;
}

function signature(value) {
  return createHmac('sha256', token).update('games4life-pix:' + value).digest('base64url');
}

export const demoEnabled = demo;

export async function createPix(buyer, items, total) {
  if (demo) return { demo: true, orderId: randomUUID(), status: 'waiting_payment' };
  if (!enabled) return null;
  const data = await fruitfy('pix/charge', {...buyer, items});
  const uuid = data.order_uuid;
  const code = findPixCode(data, total);
  if (!uuidPattern.test(uuid) || !code) {
    const error = new Error('Unexpected Fruitfy response');
    error.providerCode = !uuidPattern.test(uuid) ? 'missing_order_uuid' : 'invalid_pix_code';
    throw error;
  }
  const value = uuid + '.' + total;
  return { orderId: uuid, code, status: 'waiting_payment', tracking: value + '.' + signature(value) };
}

export async function pixStatus(tracking) {
  if (!enabled || typeof tracking !== 'string') return null;
  const [uuid, cents, proof, extra] = tracking.split('.');
  if (extra !== undefined || !uuidPattern.test(uuid) || !/^\d{1,9}$/.test(cents) ||
      !/^[\w-]{43}$/.test(proof)) return null;
  const expected = signature(uuid + '.' + cents);
  if (!timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) return null;
  const order = await fruitfy('order/' + uuid);
  if (order.uuid !== uuid || order.payment_method !== 'pix' || order.total_gross_amount !== Number(cents) ||
      (order.status === 'paid' && order.total_paid_amount !== Number(cents))) throw new Error('Unexpected order');
  return { status: order.status };
}

if (mode === 'live' && !enabled) {
  const missing = [!token && 'FRUITFY_TOKEN', !store && 'FRUITFY_STORE_ID'].filter(Boolean);
  console.warn('[pix] Configuração incompleta:', missing.join(', '));
}
