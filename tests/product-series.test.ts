import assert from 'node:assert/strict';
import test from 'node:test';
import { productSeriesForBrand } from '../shared/product-series.ts';
import { AGREEMENT_VERSION } from '../shared/student-booking.ts';
import { bookingInput } from '../src/lib/validation.ts';
import { signatureFixture } from './fixtures/signature.ts';

function booking(series = '', brand = '联想') {
  return {
    studentId: '20260001',
    name: '系列测试',
    college: '计算机科学与工程学院',
    campus: '南湖',
    date: '2026-12-03',
    timeSlot: '19:00–19:30',
    deviceType: '笔记本',
    brand,
    series,
    deviceModel: 'T14',
    warranty: '不清楚',
    liquidMetal: '不清楚',
    faultType: '系统问题',
    issue: '',
    email: '',
    contactType: 'qq',
    contactValue: '123456789',
    agreementAccepted: true,
    agreementVersion: AGREEMENT_VERSION,
    agreementAt: '2026-12-01T00:00:00.000Z',
    signature: signatureFixture()
  };
}

test('online booking requires a listed college and accepts staff', () => {
  assert.equal(bookingInput({ ...booking(), college: '教职工' }).college, '教职工');
  for (const college of ['', 'other', '自定义学院']) {
    assert.throws(() => bookingInput({ ...booking(), college }), { status: 400 });
  }
});

test('product series catalog separates product brands and external bookings keep it optional', () => {
  assert.ok(!productSeriesForBrand('联想').includes('ThinkPad'));
  assert.deepEqual(productSeriesForBrand('ThinkPad'), []);
  assert.deepEqual(productSeriesForBrand('Alienware'), []);
  assert.deepEqual(productSeriesForBrand('ROG'), ['枪神', '魔霸', '幻']);
  assert.deepEqual(productSeriesForBrand('不存在的品牌'), []);
  assert.equal(bookingInput(booking()).series, '');
  assert.equal(bookingInput(booking('', 'ThinkPad')).brand, 'ThinkPad');
  assert.equal(bookingInput(booking('枪神', 'ROG')).series, '枪神');
});

test('external booking rejects a product series outside its configured brand', () => {
  assert.throws(() => bookingInput(booking('XPS')), { status: 400 });
  assert.throws(() => bookingInput(booking('ThinkPad')), { status: 400 });
  assert.throws(() => bookingInput(booking('Alienware 外星人', 'Dell')), { status: 400 });
});
