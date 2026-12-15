// Display order is shared by all forms. An empty campus means no recommendation.
const collegeCampuses = new Map<string, 'campus-nanhu' | 'campus-hunnan' | ''>([
  ['文法学院', 'campus-hunnan'],
  ['马克思主义学院', 'campus-hunnan'],
  ['外国语学院', 'campus-nanhu'],
  ['艺术学院', 'campus-nanhu'],
  ['工商管理学院', 'campus-hunnan'],
  ['理学院', 'campus-nanhu'],
  ['资源与土木工程学院', 'campus-nanhu'],
  ['冶金学院', 'campus-nanhu'],
  ['材料科学与工程学院', 'campus-nanhu'],
  ['机械工程与自动化学院', 'campus-nanhu'],
  ['信息科学与工程学院', 'campus-nanhu'],
  ['计算机科学与工程学院', 'campus-hunnan'],
  ['软件学院', 'campus-hunnan'],
  ['医学与生物信息工程学院', 'campus-hunnan'],
  ['生命科学与健康学院', 'campus-hunnan'],
  ['江河建筑学院', 'campus-hunnan'],
  ['机器人科学与工程学院', 'campus-hunnan'],
  ['未来技术学院', 'campus-hunnan'],
  ['民族教育学院', 'campus-nanhu'],
  ['体育部', 'campus-nanhu'],
  ['国家卓越工程师学院', 'campus-nanhu'],
  ['国际教育学院', 'campus-nanhu'],
  ['教职工', 'campus-nanhu'],
]);

export const NEU_COLLEGES = Object.freeze([...collegeCampuses.keys()]);

export function isNeuCollege(value: unknown): value is string {
  return typeof value === 'string' && collegeCampuses.has(value);
}

export function suggestedCollegeCampus(college: string) {
  return collegeCampuses.get(college) ?? '';
}
