// 假的推播套件，照 13.1.0 的行為：register 在 7 天內不會重新訂閱，除非先 unregister
import { phone } from './pushEnv.mjs';

phone.loads++;
let handler;
export const initializeApp = (config) => ({ config });
export const getMessaging = (app) => ({ app });
export const onRegistered = (m, fn) => { handler = fn; };
export async function unregister() { phone.log.push('unregister'); if (phone.failUnregister) throw new Error('not found'); phone.stored = false; }
export async function register(m, options) {
  phone.log.push('register');
  phone.options = options;
  if (phone.failRegister) throw new Error('Firebase: 內部說明 FID=abc');
  if (!phone.stored) { phone.stored = true; phone.subscribed = true; }
  handler(phone.fid);
}
