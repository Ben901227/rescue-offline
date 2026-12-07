// 匯出測試共用的完整案件
import { readFileSync } from 'node:fs';
import { normalizeCase } from '../../js/lib/caseSchema.js';

const template = JSON.parse(readFileSync(new URL('../../cases/template.json', import.meta.url), 'utf8'));
export const opts = { exportedAt: new Date('2026-12-07T10:00:00+08:00'), exportedBy: 'admin@example.com', version: 'v0.0.28' };

export function fullCase() {
  const c = structuredClone(template);
  c.id = '2026-10-11-abcd';
  Object.assign(c.meta, { name: '牡丹岩', title: '2026.10 牡丹岩失蹤案', reportDate: '2026-10-11', location: '花蓮', commandPost: '林道口', assembly: ['06:00 集合'] });
  c.report = '10/9 入山，10/11 未下山';
  Object.assign(c.subject, { name: '王小明', age: 45, phone: '0912-345-678', medical: '高血壓', social: [{ type: 'FB', value: 'https://fb.com/x' }], notes: [{ source: '家屬', text: '習慣走捷徑' }], styles: ['傳統路'] });
  Object.assign(c.reporter, { name: '王太太', relation: '妻', phone: '0987-654-321' });
  c.clothing = [{ part: '上身', item: '外套', desc: '紅色' }];
  c.gear = [{ item: '背包', desc: '黑色 40L' }];
  Object.assign(c.ipp, { lastSeen: '10/9 08:00 登山口', lat: 23.9, lng: 121.5, contacts: [{ name: '山友', phone: '0911', note: '' }] });
  c.itinerary = [{ day: 'D1', date: '10/09', plan: '登山口→營地' }];
  c.retreatPlan = '原路撤退';
  c.area.markers = [{ name: '營地', type: 'camp', lat: 23.91, lng: 121.51, note: '' }, { name: '水源', type: 'poi', lat: null, lng: null }];
  c.area.signal = '中華電信基地台';
  c.teams = [{ date: '10/12', name: 'A 隊', members: '甲、乙', area: '稜線', channel: '145.00' }];
  c.routes = [{ id: 'r1', name: '稜線', team: 'A 隊', color: '#e11d48', points: [[23.9, 121.5], [23.91, 121.51]] }, { id: 'r2', name: '溪谷', points: [[23.9, 121.5], [23.9, 121.52]] }];
  c.radio = { public: '144.80', team: '145.00' };
  c.log = [{ date: '10/12', personnel: '12 人', entries: ['A 隊稜線無發現'], meeting: '明日擴大範圍' }];
  c.found = { time: '2026-10-13 11:36', lat: 23.92, lng: 121.52, distanceFromIpp: '2.1 km', condition: '意識清楚', narrative: '溪谷發現', by: '甲' };
  return normalizeCase(c);
}

