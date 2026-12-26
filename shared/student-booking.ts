import type { FieldErrors } from './api-types.ts';
import { isNeuCollege } from './neu-colleges.ts';

type StudentField = 'name' | 'studentId' | 'college' | 'brand' | 'series' | 'deviceModel' | 'email' | 'contactType' | 'contactValue' | 'issue' | 'deviceType' | 'faultType' | 'warranty' | 'liquidMetal' | 'dellG15';

export const BRANDS = [
  { value: '联想', label: '联想 Lenovo', source: 'https://www.lenovo.com.cn/' },
  { value: 'ThinkPad', label: 'ThinkPad', source: 'https://www.thinkpad.com/' },
  { value: '华硕', label: '华硕 ASUS', source: 'https://www.asus.com.cn/laptops/for-home/all-series/' },
  { value: 'ROG', label: '玩家国度 ROG', source: 'https://rog.asus.com.cn/' },
  { value: '惠普', label: '惠普 HP', source: 'https://www.hp.com/cn-zh/laptops-and-2-in-1s.html' },
  { value: '机械革命', label: '机械革命 MECHREVO' },
  { value: '荣耀', label: '荣耀 HONOR' },
  { value: '小米', label: '小米 Xiaomi' },
  { value: 'Apple', label: '苹果 Apple', source: 'https://www.apple.com.cn/mac/' },
  { value: '宏碁', label: '宏碁 Acer' },
  { value: 'Dell', label: '戴尔 Dell', source: 'https://www.dell.com/zh-cn/' },
  { value: 'Alienware', label: '外星人 Alienware', source: 'https://www.dell.com/zh-cn/shop/alienware/sr/alienware' }
];
export const STUDENT_DEVICE_TYPES = ['笔记本','台式机','其他'];
export const FAULT_TYPES = ['清灰换硅脂','换硬盘','换内存','系统问题','蓝屏','黑屏','网络问题','其他'];
export const ANSWERS = ['是','否','不清楚'];
export function bookingDeviceQuestions(deviceType: unknown, brand: unknown) {
  const laptop = deviceType === '笔记本';
  return { liquidMetal: laptop, dellG15: laptop && brand === 'Dell' };
}
export const FAULT_HINTS: Readonly<Partial<Record<string, string>>> = {
  '清灰换硅脂': '我们免费提供普通硅脂，也可自行携带。',
  '换硬盘': '更换硬盘所需配件请自行准备；不确定兼容性可在故障描述中说明。',
  '换内存': '更换内存所需配件请自行准备；不确定兼容性可在故障描述中说明。'
};
export const AGREEMENT_VERSION = 'v20250301';
export const STUDENT_FIELD_LIMITS = Object.freeze({
  name:20,studentId:20,brand:30,series:80,deviceModel:60,email:254,qqAccount:12,wechatAccount:20,issue:1000
});
export const characterCount = (text: unknown) => [...String(text || '')].length;
export function isValidAppointmentStudentId(value: unknown, college: unknown): value is string {
  if (typeof value !== 'string') return false;
  return college === '教职工'
    ? /^[A-Za-z0-9]{6,20}$/.test(value)
    : /^\d{6,20}$/.test(value);
}
export function normalizeAppointmentStudentId(value: string, college: unknown) {
  return college === '教职工' ? value.toUpperCase() : value;
}

export function studentFieldErrors(data: Partial<Record<StudentField, unknown>>) {
  const errors: FieldErrors = {};
  const text = (key: StudentField, label: string, limit: number, required = false) => {
    const value = data[key];
    if (value === undefined && !required) return;
    if (required && (typeof value !== 'string' || !value.trim())) errors[key] = `请输入${label}`;
    else if (typeof value !== 'string') errors[key] = `请检查${label}`;
    else if (characterCount(value) > limit) errors[key] = `必须在 ${limit} 字以内`;
  };
  const fields: [StudentField, string, number, boolean][] = [
    ['name','姓名',STUDENT_FIELD_LIMITS.name,true],['studentId','学号',STUDENT_FIELD_LIMITS.studentId,true],
    ['brand','品牌',STUDENT_FIELD_LIMITS.brand,true],['series','产品系列',STUDENT_FIELD_LIMITS.series,false],['deviceModel','设备型号',STUDENT_FIELD_LIMITS.deviceModel,false],['email','邮箱',STUDENT_FIELD_LIMITS.email,false],
    ['contactValue',data.contactType==='qq' ? 'QQ 账号' : '微信账号',data.contactType==='qq' ? STUDENT_FIELD_LIMITS.qqAccount : STUDENT_FIELD_LIMITS.wechatAccount,true],['issue','故障描述与补充说明',STUDENT_FIELD_LIMITS.issue,data.faultType === '其他']
  ];
  for (const [key,label,limit,required] of fields) text(key,label,limit,required);
  if (!isNeuCollege(data.college)) errors.college = '请选择学院';
  if (!errors.studentId && !isValidAppointmentStudentId(data.studentId, data.college)) errors.studentId = '请输入学号';
  if (!STUDENT_DEVICE_TYPES.some(value => value === data.deviceType)) errors.deviceType = '请选择设备类型';
  if (!FAULT_TYPES.some(value => value === data.faultType)) errors.faultType = '请选择故障分类';
  if (!ANSWERS.some(value => value === data.warranty)) errors.warranty = '请选择是否在保，可选不清楚';
  const questions = bookingDeviceQuestions(data.deviceType, data.brand);
  if (questions.liquidMetal && !ANSWERS.some(value => value === data.liquidMetal)) errors.liquidMetal = '请选择是否使用液金散热，可选不清楚';
  if (questions.dellG15 && data.dellG15 != null && data.dellG15 !== '' && !ANSWERS.some(value => value === data.dellG15)) errors.dellG15 = '请选择是否属于 Dell G15 / G16 系列';
  if (data.contactType !== 'qq' && data.contactType !== 'wechat') errors.contactType = '请选择 QQ 或微信';
  if (!errors.contactValue && data.contactType === 'qq' && !/^[1-9]\d{4,11}$/.test(typeof data.contactValue === 'string' ? data.contactValue : '')) errors.contactValue = '请输入 5～12 位 QQ 数字，首位不能为 0';
  if (!errors.email && data.email && (typeof data.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email))) errors.email = '请输入有效的联系邮箱';
  return errors;
}
