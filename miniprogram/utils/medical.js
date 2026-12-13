// 医疗记录的公共定义：类型、日期格式化、状态文案。
// 管理页（medicalRecords）、猫详情时间线（detailCat）、记录详情（medicalDetail）共用，避免各写一份。
import { formatDate, compressImage, generateUUID } from "./utils";
import { uploadFile } from "./common";
import { isDemoMode } from "./demo";

export const MEDICAL_TYPES = [
  { key: 'vaccine', name: '疫苗' },
  { key: 'sterilize', name: '绝育' },
  { key: 'clinic', name: '就诊' },
  { key: 'deworm', name: '驱虫' },
  { key: 'injury', name: '伤病' },
  { key: 'other', name: '其他' },
];

export const MEDICAL_TYPE_NAMES = Object.fromEntries(MEDICAL_TYPES.map(({ key, name }) => [key, name]));

// 每条记录最多 3 张照片
export const MAX_MEDICAL_PHOTOS = 3;

const PHOTO_COMPRESS_THRESHOLD = 512 * 1024;

// 选照片并压缩（超过阈值才压，压缩失败用原图），返回本地路径；用户取消返回 []
export async function pickMedicalPhotos(count) {
  if (count <= 0) return [];
  let picked;
  try {
    picked = await wx.chooseMedia({ count, mediaType: ['image'], sizeType: ['compressed'], sourceType: ['album', 'camera'] });
  } catch (error) {
    return [];
  }
  const paths = [];
  for (const file of (picked && picked.tempFiles) || []) {
    let path = file.tempFilePath;
    if (file.size > PHOTO_COMPRESS_THRESHOLD) {
      try {
        path = await compressImage(path, 80);
      } catch (error) {
        console.warn('[medical] 压缩失败，改用原图', error);
      }
    }
    paths.push(path);
  }
  return paths.slice(0, count);
}

// 上传一张本地照片，返回入库用的原始地址
export async function uploadMedicalPhoto(catId, path) {
  if (isDemoMode()) return path;
  const dot = path.lastIndexOf('.');
  const ext = dot > -1 ? path.slice(dot + 1) : 'jpg';
  const res = await uploadFile({ filePath: path, cloudPath: `/medical/${catId}/${generateUUID()}.${ext}` });
  if (!res || !res.fileUrl) throw new Error('照片上传失败，请重试');
  return res.fileUrl;
}

export function ymd(value) {
  if (!value) return '';
  const date = new Date(value);
  return isNaN(date.getTime()) ? '' : formatDate(date, 'yyyy-MM-dd');
}

// 记录的到期状态：
// - 疫苗：expire_date 是有效期，过了才显示红色「已过期」
// - 驱虫：expire_date 存的是「下次该做的时间」，不算过期，统一显示灰色「下次驱虫 日期」
// 其他类型没有到期概念。返回 { text, expired } 或 null
export function medicalStatus(record, today = ymd(new Date())) {
  const expire = ymd(record.expire_date);
  if (record.type === 'deworm') {
    const next = expire || ymd(record.next_vaccine_date);
    return next ? { text: `下次驱虫 ${next}`, expired: false } : null;
  }
  if (record.type === 'vaccine' && expire && expire < today) {
    return { text: '已过期', expired: true };
  }
  return null;
}

// 列表和详情展示用：补齐类型名、格式化日期、到期状态
export function formatMedicalRecord(record) {
  const photos = Array.isArray(record.photos) ? record.photos.filter(url => typeof url === 'string' && url) : [];
  return {
    ...record,
    photos,
    photoCount: photos.length,
    typeName: MEDICAL_TYPE_NAMES[record.type] || '记录',
    record_date_formatted: ymd(record.record_date),
    expire_date_formatted: ymd(record.expire_date),
    next_vaccine_date_formatted: ymd(record.next_vaccine_date),
    status: medicalStatus(record),
  };
}

// 按记录日期倒序，最新的在前
export function sortMedicalRecords(records) {
  const time = record => (record.record_date ? new Date(record.record_date).getTime() : 0) || 0;
  return records.slice().sort((a, b) => time(b) - time(a));
}
