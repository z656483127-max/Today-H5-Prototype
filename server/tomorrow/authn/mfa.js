// RFC 6238 (SHA-1, 30 second steps, six digits). Call mutations inside BEGIN IMMEDIATE.
import {createCipheriv,createDecipheriv,createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(bytes) {
  let bits=0, value=0, out='';
  for(const byte of bytes) {
    value=(value<<8)|byte;
    bits+=8;
    while(bits>=5) { bits-=5; out+=alphabet[(value>>>bits)&31]; }
  }
  return out;
}
export function totp(bytes,step) {
  const counter=Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest=createHmac('sha1',bytes).update(counter).digest();
  return String((digest.readUInt32BE(digest[19]&15)&0x7fffffff)%1000000).padStart(6,'0');
}
function match(bytes,input,now,last=-1) {
  if(typeof input!=='string'||!/^\d{6}$/.test(input)) return -1;
  const current=Math.floor(now/30000);
  for(const step of [current,current-1,current+1]) {
    if(step>last && timingSafeEqual(Buffer.from(input),Buffer.from(totp(bytes,step)))) return step;
  }
  return -1;
}
function key(env) {
  if(!/^[a-f0-9]{64}$/i.test(env.TOMORROW_MFA_KEY||'')) throw Error('MFA unavailable');
  return Buffer.from(env.TOMORROW_MFA_KEY,'hex');
}
function seal(bytes,context,env) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key(env),iv);
  cipher.setAAD(Buffer.from(context));
  const body=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return Buffer.concat([iv,cipher.getAuthTag(),body]).toString('base64url');
}
function open(value,context,env) {
  const buf=Buffer.from(value,'base64url');
  const cipher=createDecipheriv('aes-256-gcm',key(env),buf.subarray(0,12));
  cipher.setAAD(Buffer.from(context));
  cipher.setAuthTag(buf.subarray(12,28));
  return Buffer.concat([cipher.update(buf.subarray(28)),cipher.final()]);
}
function rowFor(db,owner) {
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='admin_mfa'").get()) return null;
  return db.prepare('SELECT * FROM admin_mfa WHERE owner_id=?').get(owner);
}
const digest=code=>createHash('sha256').update(code).digest('hex');
export function verifyFactor(db,owner,input,now,env,stepUp=false) {
  const row=rowFor(db,owner);
  if(!row) return !stepUp || !env.TOMORROW_MFA_KEY;
  const secret=open(row.sealed,'active:'+owner,env);
  const step=match(secret,input,now,row.last_step);
  if(step>=0) {
    return db.prepare('UPDATE admin_mfa SET last_step=? WHERE owner_id=? AND last_step<?')
      .run(step,owner,step).changes===1;
  }
  if(typeof input!=='string'||!/^[a-f0-9]{24}$/i.test(input)) return false;
  const hashes=JSON.parse(row.recovery);
  const index=hashes.indexOf(digest(input.toLowerCase()));
  if(index<0) return false;
  hashes.splice(index,1);
  db.prepare('UPDATE admin_mfa SET recovery=? WHERE owner_id=?').run(JSON.stringify(hashes),owner);
  return true;
}
export function enrollFactor(db,owner,session,body,now,env) {
  const context='pending:'+owner+':'+session;
  const current=rowFor(db,owner);
  if(body.action==='begin') {
    if(current && !verifyFactor(db,owner,body.previous,now,env,true)) return null;
    const secret=randomBytes(20);
    const binding=digest(current?.sealed||'');
    const pending=Buffer.from(JSON.stringify({binding,at:now,seed:secret.toString('hex')}));
    return {ok:true,secret:base32(secret),challenge:seal(pending,context,env)};
  }
  if(body.action!=='confirm'||typeof body.challenge!=='string') return null;
  let pending;
  try { pending=JSON.parse(open(body.challenge,context,env).toString()); } catch { return null; }
  if(pending.binding!==digest(current?.sealed||'')||now<pending.at||now-pending.at>300000) return null;
  const secret=Buffer.from(pending.seed,'hex');
  const step=match(secret,body.code,now);
  if(step<0) return null;
  const codes=Array.from({length:8},()=>randomBytes(12).toString('hex'));
  db.exec('CREATE TABLE IF NOT EXISTS admin_mfa (owner_id TEXT PRIMARY KEY REFERENCES accounts(owner_id) ON DELETE CASCADE, sealed TEXT NOT NULL, last_step INTEGER NOT NULL, recovery TEXT NOT NULL)');
  db.prepare('INSERT OR REPLACE INTO admin_mfa(owner_id,sealed,last_step,recovery) VALUES(?,?,?,?)')
    .run(owner,seal(secret,'active:'+owner,env),step,JSON.stringify(codes.map(digest)));
  db.prepare('DELETE FROM sessions WHERE owner_id=? AND token_hash<>?').run(owner,session);
  return {ok:true,codes};
}
