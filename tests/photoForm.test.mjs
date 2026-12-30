import test from 'node:test';
import assert from 'node:assert/strict';
import { bindCoord, readCoord } from '../js/views/photoForm.js';

test('座標可留白、拒絕壞值、接受全形字', () => {
  assert.equal(readCoord({ value: '  ' }), null);
  assert.equal(readCoord({ value: 'not valid' }), undefined);
  assert.deepEqual(readCoord({ value: '２５，１２１' }), { lat: 25, lng: 121 });
});

test('手動打字或清空後，較晚的定位不覆蓋原值', () => {
  let callback;
  Object.defineProperty(globalThis.navigator, 'geolocation', { value: { getCurrentPosition: (fn) => { callback = fn; } }, configurable: true });
  const fields = { '#p': {}, '#pSource': {}, '#pHere': {}, '#pGps': {} };
  const input = bindCoord({ querySelector: (key) => fields[key] }, 'p');
  for (const value of ['25,121', '']) {
    fields['#pHere'].onclick();
    input.value = value;
    input.oninput();
    callback({ coords: { latitude: 23, longitude: 120 } });
    assert.equal(input.value, value);
  }
});
