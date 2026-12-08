import { SchoolDoc, SchoolSummaryDoc } from "@/types";

/** 권역 선택지 — region 문자열(예: "경기도", "충청남도", "세종특별자치시")을 부분 일치로 판별한다. */
export const VIP_REGION_OPTIONS: { key: string; match: string[] }[] = [
  { key: "서울", match: ["서울"] },
  { key: "경기", match: ["경기"] },
  { key: "인천", match: ["인천"] },
  { key: "충남", match: ["충청남", "충남"] },
  { key: "충북", match: ["충청북", "충북"] },
  { key: "대전", match: ["대전"] },
  { key: "세종", match: ["세종"] },
  { key: "강원", match: ["강원"] },
  { key: "부산", match: ["부산"] },
  { key: "대구", match: ["대구"] },
  { key: "광주", match: ["광주"] },
  { key: "울산", match: ["울산"] },
  { key: "전북", match: ["전북", "전라북"] },
  { key: "전남", match: ["전남", "전라남"] },
  { key: "경북", match: ["경북", "경상북"] },
  { key: "경남", match: ["경남", "경상남"] },
  { key: "제주", match: ["제주"] },
];

export const VIP_DEFAULT_REGIONS = ["서울", "경기", "인천", "충남", "충북", "대전", "세종"];

const TARGET_LEVELS = ["초등학교", "중학교", "고등학교"];
const INSTALLED_STATUS = ["계약", "설치완료"];
const CONTACT_STATUS = ["전화완료", "자료발송", "방문예정", "시연", "견적", "협의중"];
const REFUSAL_TAG = /수신거부|영업거부|절대거부|거절|거부/;
const GREEN_TAG = /그린스마트|공간재구조화|미래학교/;
const CARE_TAG = /늘봄|돌봄/;
const LEAD_TAG = /문의|견적|명함|박람회/;

export function regionKeyOf(region: string | undefined): string | null {
  if (!region) return null;
  for (const o of VIP_REGION_OPTIONS) if (o.match.some((m) => region.includes(m))) return o.key;
  return null;
}

export interface VipCandidate {
  summary: SchoolSummaryDoc;
  detail?: Partial<SchoolDoc>;
  score: number;
  reasons: string[];
}

export interface VipScoreContext {
  /** 도입 완료(계약·설치완료) 학교가 있는 교육지원청 키 집합 */
  installedOfficeKeys: Set<string>;
}

export function officeKeyOf(s: { eduOfficeId?: string; eduOfficeName?: string }): string {
  return s.eduOfficeId || s.eduOfficeName || "";
}

/** 1차 컷오프: 통과하면 null, 제외되면 사유 문자열. */
export function cutoffReason(s: SchoolSummaryDoc, minStudents: number, regionKeys: Set<string>): string | null {
  if (!TARGET_LEVELS.includes(s.level)) return "학교급 제외";
  const rk = regionKeyOf(s.region);
  if (!rk || !regionKeys.has(rk)) return "권역 제외";
  if ((s.studentCount ?? 0) < minStudents) return "학생수 미달";
  if (INSTALLED_STATUS.includes(s.status)) return "도입 완료";
  if ((s.tags ?? []).some((t) => REFUSAL_TAG.test(t))) return "수신/영업 거부 기록";
  return null;
}

/** 2단계 스코어링 (100점 만점). detail이 있으면 병설유치원 등 상세 정보까지 반영. */
export function scoreSchool(s: SchoolSummaryDoc, ctx: VipScoreContext, detail?: Partial<SchoolDoc>): { score: number; reasons: string[] } {
  const reasons: string[] = [];
  let score = 0;

  // 학교급 (최대 30)
  const levelPts = s.level === "초등학교" ? 30 : s.level === "중학교" ? 15 : 10;
  score += levelPts;
  reasons.push(s.level);

  // 규모 (최대 25)
  const n = s.studentCount ?? 0;
  const sizePts = n >= 1200 ? 25 : n >= 1000 ? 20 : n >= 800 ? 10 : 0;
  score += sizePts;
  if (n > 0) reasons.push(`${n.toLocaleString()}명`);

  // 신설·시설 개선 (최대 25) — 해당 항목 중 가장 높은 점수 하나만
  const tags = s.tags ?? [];
  let facilityPts = 0;
  let facilityWhy = "";
  if (s.isNewlyOpened) {
    facilityPts = 25;
    facilityWhy = "최근 3년 내 신설";
  } else if (tags.some((t) => GREEN_TAG.test(t))) {
    facilityPts = 20;
    facilityWhy = "그린스마트·공간재구조화";
  } else if (detail?.hasKindergarten || tags.some((t) => CARE_TAG.test(t))) {
    facilityPts = 15;
    facilityWhy = detail?.hasKindergarten ? "병설유치원 운영" : "늘봄·돌봄 운영";
  }
  score += facilityPts;
  if (facilityWhy) reasons.push(facilityWhy);

  // CRM 관계·거점 (최대 20)
  let crmPts = 0;
  let crmWhy = "";
  const hasHistory = CONTACT_STATUS.includes(s.status) || !!s.lastContactedAt || tags.some((t) => LEAD_TAG.test(t));
  if (hasHistory) {
    crmPts = 20;
    crmWhy = "기존 영업 이력";
  } else if (officeKeyOf(s) && ctx.installedOfficeKeys.has(officeKeyOf(s))) {
    crmPts = 15;
    crmWhy = "도입교 관내 인접";
  }
  score += crmPts;
  if (crmWhy) reasons.push(crmWhy);

  return { score, reasons };
}

/** 동점 정렬: 점수 ↓ → 초등 우선 → 학생수 ↓ → 신설 우선 */
export function compareCandidates(a: VipCandidate, b: VipCandidate): number {
  if (b.score !== a.score) return b.score - a.score;
  const ae = a.summary.level === "초등학교" ? 0 : 1;
  const be = b.summary.level === "초등학교" ? 0 : 1;
  if (ae !== be) return ae - be;
  const sa = a.summary.studentCount ?? 0;
  const sb = b.summary.studentCount ?? 0;
  if (sb !== sa) return sb - sa;
  return Number(!!b.summary.isNewlyOpened) - Number(!!a.summary.isNewlyOpened);
}

/** 담당자 배분 시 지리적으로 가까운 권역이 연속되도록 하는 순서 (서울 → 경기 → 인천 → 충청권 → 그 외) */
const GEO_ORDER = ["서울", "경기", "인천", "충청남", "세종", "대전", "충청북", "강원", "경상북", "대구", "경상남", "부산", "울산", "전라북", "광주", "전라남", "제주"];
function geoIndex(region: string): number {
  const i = GEO_ORDER.findIndex((k) => region.includes(k));
  return i < 0 ? 99 : i;
}

/** 주소에서 시군구를 뽑는다 (summary.district가 비어 있는 학교가 많아 주소 기준으로 보완). 예: "경기도 수원시 영통구 …" → "수원시 영통구" */
export function districtOf(address: string | undefined, region: string | undefined, district?: string): string {
  if (district) return district;
  if ((region ?? "").startsWith("세종")) return "세종시";
  const t = (address ?? "").split(/\s+/);
  if (t.length >= 3 && t[1].endsWith("시") && t[2].endsWith("구")) return `${t[1]} ${t[2]}`;
  return t.length > 1 ? t[1] : "";
}

/** 지역(권역 지리순 → 교육지원청 → 시군구 → 학교명) 순으로 정렬한 뒤 담당자 수만큼 연속 구간으로 나눠 배정한다. */
export function assignToStaff(list: VipCandidate[], staff: string[]): Map<string, string> {
  const sorted = [...list].sort((a, b) => {
    const g = geoIndex(a.summary.region ?? "") - geoIndex(b.summary.region ?? "");
    if (g !== 0) return g;
    return `${a.summary.eduOfficeName ?? ""}|${districtOf(a.summary.address, a.summary.region, a.summary.district)}|${a.summary.name}`.localeCompare(
      `${b.summary.eduOfficeName ?? ""}|${districtOf(b.summary.address, b.summary.region, b.summary.district)}|${b.summary.name}`,
      "ko"
    );
  });
  const per = Math.ceil(sorted.length / staff.length);
  const map = new Map<string, string>();
  sorted.forEach((c, i) => map.set(c.summary.id, staff[Math.min(Math.floor(i / per), staff.length - 1)]));
  return map;
}
