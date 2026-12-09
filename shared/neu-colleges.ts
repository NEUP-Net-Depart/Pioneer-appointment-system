// Source: Northeast University organization directory, https://www.neu.edu.cn/zzjg.htm
export const NEU_COLLEGES = Object.freeze([
  '文法学院',
  '马克思主义学院',
  '外国语学院',
  '艺术学院',
  '工商管理学院',
  '理学院',
  '资源与土木工程学院',
  '冶金学院',
  '材料科学与工程学院',
  '机械工程与自动化学院',
  '信息科学与工程学院',
  '计算机科学与工程学院',
  '软件学院',
  '医学与生物信息工程学院',
  '生命科学与健康学院',
  '江河建筑学院',
  '机器人科学与工程学院',
  '未来技术学院',
  '体育部',
  '国家卓越工程师学院',
  '民族教育学院',
  '继续教育学院',
  '国际教育学院（留学生办公室）',
  '悉尼智能科技学院',
  '佛山研究生创新学院',
  '创新创业学院'
]);

const nanhuAdmissions = new Set([
  '外国语学院', '艺术学院', '理学院', '资源与土木工程学院', '冶金学院',
  '材料科学与工程学院', '机械工程与自动化学院', '信息科学与工程学院', '体育部'
]);
const hunnanAdmissions = new Set([
  '文法学院', '马克思主义学院', '工商管理学院', '计算机科学与工程学院', '软件学院',
  '医学与生物信息工程学院', '生命科学与健康学院', '江河建筑学院',
  '机器人科学与工程学院', '未来技术学院'
]);

export function suggestedCollegeCampus(college: string) {
  if (nanhuAdmissions.has(college)) return 'campus-nanhu';
  if (hunnanAdmissions.has(college)) return 'campus-hunnan';
  return '';
}
