const assert = require('node:assert/strict');
const ts = require('typescript');
const fs = require('node:fs');
const Module = require('node:module');
let role = 'admin';
let origin = 'https://limoblack.ca';
const old = Module._load;
Module._load = function(name, ...args) {
  if (name === 'next/headers') return { headers: async () => new Headers({origin, host:'limoblack.ca'}), cookies: async () => ({ get: () => ({value:'token'}) }) };
  if (name === '@/lib/jwt') return { SESSION_COOKIE_NAME:'session', verifySessionToken: async () => ({ id:'1', email:'a@example.com' }) };
  if (name === '@/lib/serverDb') return { findUserByEmail: async () => ({ id:'1', role }) };
  return old.call(this, name, ...args);
};
const m = new Module('paymentRequest', module);
m._compile(ts.transpileModule(fs.readFileSync('src/lib/paymentRequest.ts','utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, 'paymentRequest.js');
(async () => {
  assert.equal((await m.exports.paymentUser()).role, 'admin');
  role = 'customer'; assert.equal(await m.exports.paymentUser(), null);
  role = 'admin'; origin = 'https://attacker.example'; assert.equal(await m.exports.paymentUser(), null);
  console.log('Admin-only payment access tests passed');
})().catch(e => {console.error(e); process.exitCode=1});
