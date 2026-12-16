/* Firestore via REST + service-account JWT, Node built-ins only.
   No firebase-admin dependency = GitHub Actions runs start instantly
   (private-repo free minutes are precious) and PC mode needs no install. */
const crypto = require('crypto');

function b64url(buf) {
  return Buffer.from(buf).toString('base64')
    .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') {
    return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  }
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === 'object') {
    const fields = {};
    for (const [k, val] of Object.entries(v)) fields[k] = encodeValue(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

function decodeValue(v) {
  if (!v) return null;
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return +v.integerValue;
  if ('doubleValue' in v) return v.doubleValue;
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return v.timestampValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decodeValue);
  if ('mapValue' in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = decodeValue(val);
    return out;
  }
  return null;
}

function encodeDoc(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) fields[k] = encodeValue(v);
  return { fields };
}
function decodeDoc(doc) {
  if (!doc || !doc.fields) return null;
  const out = {};
  for (const [k, v] of Object.entries(doc.fields)) out[k] = decodeValue(v);
  return out;
}

class FirestoreRest {
  constructor(serviceAccountJson) {
    this.sa = JSON.parse(serviceAccountJson);
    this.project = this.sa.project_id;
    this.token = null;
    this.tokenExpiry = 0;
  }
  async accessToken() {
    if (this.token && Date.now() < this.tokenExpiry - 60000) return this.token;
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({
      iss: this.sa.client_email,
      scope: 'https://www.googleapis.com/auth/datastore',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now, exp: now + 3600
    }));
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(header + '.' + claims);
    const signature = b64url(signer.sign(this.sa.private_key));
    const jwt = header + '.' + claims + '.' + signature;
    const r = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=' + jwt
    });
    if (!r.ok) throw new Error('Firestore auth HTTP ' + r.status);
    const j = await r.json();
    this.token = j.access_token;
    this.tokenExpiry = Date.now() + (j.expires_in || 3600) * 1000;
    return this.token;
  }
  base() {
    return 'https://firestore.googleapis.com/v1/projects/' + this.project +
      '/databases/(default)/documents';
  }
  async req(method, path, body) {
    const token = await this.accessToken();
    const r = await fetch(this.base() + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Firestore ' + method + ' ' + path + ' HTTP ' + r.status);
    return r.json();
  }
  async getDoc(collection, id) {
    return decodeDoc(await this.req('GET', '/' + collection + '/' + encodeURIComponent(id)));
  }
  async setDoc(collection, id, obj) {
    await this.req('PATCH', '/' + collection + '/' + encodeURIComponent(id), encodeDoc(obj));
  }
  async deleteDoc(collection, id) {
    await this.req('DELETE', '/' + collection + '/' + encodeURIComponent(id));
  }
  async addDoc(collection, obj) {
    await this.req('POST', '/' + collection, encodeDoc(obj));
  }
  async listDocs(collection, pageSize = 300) {
    const res = await this.req('GET', '/' + collection + '?pageSize=' + pageSize);
    return (res && res.documents) ? res.documents : [];
  }
}

module.exports = { FirestoreRest, encodeValue, decodeValue, encodeDoc, decodeDoc };
