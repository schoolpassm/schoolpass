"use client";

import { useState } from "react";
import { Phone, Mail, MessageSquare, MapPin, FileDown, UserPlus, Pencil, Star, CalendarClock, X } from "lucide-react";
import { SchoolDoc } from "@/types";
import { StatusBadge, GradeBadge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { toTel, toSms, toMailto, toGoogleMaps, formatDate } from "@/lib/utils";
import { formatKRW } from "@/lib/commission";
import { Select } from "@/components/ui/Input";
import { updateSchoolStatus, toggleSchoolTag, setSchoolNextContact } from "@/lib/api/schools";
import { useAuth } from "@/lib/auth-context";
import { SchoolStatus } from "@/types";
import { SchoolFormModal } from "@/components/schools/SchoolFormModal";

const STATUSES: SchoolStatus[] = ["신규", "전화완료", "자료발송", "방문예정", "시연", "견적", "협의중", "계약", "설치완료", "보류", "실패"];

/** 담당자 연락처를 vCard(.vcf) 파일로 만들어 다운로드한다 — 휴대폰에서 열면 바로 연락처 저장됨.
 * 이름을 "학교명 담당자님"으로 저장해서, 다음에 전화 왔을 때 어느 학교인지 바로 알아볼 수 있게 한다. */
function downloadContactVCard(school: SchoolDoc) {
  const displayName = `${school.name} ${school.contactName ?? "담당자"}`;
  const lines = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    `FN:${displayName}`,
    `ORG:${school.name}`,
    school.contactTitle ? `TITLE:${school.contactTitle}` : "",
    school.contactPhone ? `TEL;TYPE=CELL:${school.contactPhone}` : "",
    school.contactEmail ? `EMAIL:${school.contactEmail}` : "",
    "END:VCARD",
  ].filter(Boolean);

  const blob = new Blob([lines.join("\n")], { type: "text/vcard;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${school.name}_${school.contactName ?? "담당자"}.vcf`;
  a.click();
  URL.revokeObjectURL(url);
}

export function SchoolDetailHeader({ school }: { school: SchoolDoc }) {
  const { firebaseUser, userDoc } = useAuth();
  const [editOpen, setEditOpen] = useState(false);

  async function onStatusChange(status: SchoolStatus) {
    if (!firebaseUser) return;
    await updateSchoolStatus(school.id, status, firebaseUser.uid, userDoc?.name ?? "");
  }

  const PRIORITY_TAG = "우선클로징";
  const isPriority = (school.tags ?? []).includes(PRIORITY_TAG);
  const nextContactDate = school.nextContactAt ? school.nextContactAt.toDate() : null;
  const nextOverdue = nextContactDate ? nextContactDate.getTime() < new Date().setHours(0, 0, 0, 0) : false;

  async function onTogglePriority() {
    await toggleSchoolTag(school.id, school.tags ?? [], PRIORITY_TAG);
  }

  async function onNextContactChange(value: string) {
    await setSchoolNextContact(school.id, value ? new Date(`${value}T09:00:00`) : null);
  }

  // 담당자 개인 연락처가 있으면 그걸 우선 사용, 없으면 학교 대표 전화/이메일로 대체
  const callTarget = school.contactPhone || school.phone;
  const emailTarget = school.contactEmail || school.email;
  const smsTarget = school.contactPhone || school.phone;

  return (
    <Card className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <GradeBadge grade={school.grade} />
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-lg font-bold text-ink-900">{school.name}</h2>
              <StatusBadge status={school.status} />
              {isPriority && (
                <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-700">
                  <Star size={11} className="fill-amber-500 text-amber-500" /> 우선클로징
                </span>
              )}
              {school.isClosed && (
                <span className="inline-flex items-center rounded-full bg-red-50 px-2 py-0.5 text-xs font-semibold text-status-danger">
                  폐교
                </span>
              )}
            </div>
            <p className="mt-1 text-sm text-ink-500">
              {school.region} · {school.level}
              {school.foundationType && ` · ${school.foundationType}`}
              {" · "}학생 {school.studentCount ?? 0}명 · 영업담당 {school.ownerName ?? "-"}
              {school.aiScore != null && (
                <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-primary-50 px-2 py-0.5 text-xs font-semibold text-primary-600">
                  AI 계약가능성 {school.aiScore}점
                </span>
              )}
            </p>
            <p className="text-sm text-ink-500">
              {school.address}
              {school.phone && ` · 전화 ${school.phone}`}
              {school.fax && ` · 팩스 ${school.fax}`}
            </p>
            {(school.contactName || school.contactPhone || school.contactEmail) && (
              <p className="mt-1 text-sm font-medium text-ink-700">
                학교 담당자: {school.contactName ?? "성함 미입력"}
                {school.contactTitle && ` (${school.contactTitle})`}
                {school.contactPhone && ` · ${school.contactPhone}`}
                {school.contactEmail && ` · ${school.contactEmail}`}
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={onTogglePriority}>
            <Star size={14} className={isPriority ? "fill-amber-400 text-amber-500" : ""} />
            {isPriority ? "우선클로징 해제" : "우선클로징 지정"}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setEditOpen(true)}>
            <Pencil size={14} /> 정보 수정
          </Button>
          <Select
            value={school.status}
            onChange={(e) => onStatusChange(e.target.value as SchoolStatus)}
            className="w-36"
          >
            {STATUSES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-surface-border pt-3 text-xs">
        <CalendarClock size={14} className={nextOverdue ? "text-status-danger" : "text-ink-400"} />
        <span className={nextOverdue ? "font-semibold text-status-danger" : "text-ink-500"}>
          다음 연락 예정일: {nextContactDate ? formatDate(school.nextContactAt) : "미지정"}
          {nextOverdue && " (지남)"}
        </span>
        <input
          type="date"
          value={nextContactDate ? `${nextContactDate.getFullYear()}-${String(nextContactDate.getMonth() + 1).padStart(2, "0")}-${String(nextContactDate.getDate()).padStart(2, "0")}` : ""}
          onChange={(e) => onNextContactChange(e.target.value)}
          className="h-8 rounded-lg border border-surface-border bg-white px-2 text-xs"
        />
        {nextContactDate && (
          <button onClick={() => onNextContactChange("")} className="rounded p-1 text-ink-400 hover:bg-surface-muted" title="예정일 해제">
            <X size={13} />
          </button>
        )}
      </div>

      <div className="mt-3 flex flex-wrap gap-2 border-t border-surface-border pt-4">
        <a href={toTel(callTarget)}>
          <button className="flex items-center gap-1.5 rounded-lg border border-surface-border px-3 py-2 text-xs font-medium text-ink-700 hover:bg-surface-muted">
            <Phone size={14} /> 전화걸기{school.contactPhone && " (담당자)"}
          </button>
        </a>
        <a href={toMailto(emailTarget)}>
          <button className="flex items-center gap-1.5 rounded-lg border border-surface-border px-3 py-2 text-xs font-medium text-ink-700 hover:bg-surface-muted">
            <Mail size={14} /> 이메일 보내기{school.contactEmail && " (담당자)"}
          </button>
        </a>
        <a href={toSms(smsTarget)}>
          <button className="flex items-center gap-1.5 rounded-lg border border-surface-border px-3 py-2 text-xs font-medium text-ink-700 hover:bg-surface-muted">
            <MessageSquare size={14} /> 문자 보내기
          </button>
        </a>
        {(school.contactPhone || school.contactEmail) && (
          <button
            onClick={() => downloadContactVCard(school)}
            className="flex items-center gap-1.5 rounded-lg border border-primary-200 bg-primary-50 px-3 py-2 text-xs font-medium text-primary-700 hover:bg-primary-100"
          >
            <UserPlus size={14} /> 연락처 저장 (휴대폰용)
          </button>
        )}
        <a href={toGoogleMaps(school.address)} target="_blank" rel="noreferrer">
          <button className="flex items-center gap-1.5 rounded-lg border border-surface-border px-3 py-2 text-xs font-medium text-ink-700 hover:bg-surface-muted">
            <MapPin size={14} /> 구글지도 열기
          </button>
        </a>
        <a href="/brochure.pdf" download>
          <button className="flex items-center gap-1.5 rounded-lg border border-surface-border px-3 py-2 text-xs font-medium text-ink-700 hover:bg-surface-muted">
            <FileDown size={14} /> 브로슈어 다운로드
          </button>
        </a>
        <a href={`/schools/${school.id}/proposal`} target="_blank" rel="noreferrer">
          <button className="flex items-center gap-1.5 rounded-lg border border-surface-border px-3 py-2 text-xs font-medium text-ink-700 hover:bg-surface-muted">
            <FileDown size={14} /> 제안서 다운로드
          </button>
        </a>
      </div>

      {(school.financeRevenueTotal != null || school.developmentFundTotal != null || school.teacherCount != null) && (
        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-surface-border pt-4 sm:grid-cols-3">
          {school.financeRevenueTotal != null && (
            <div className="rounded-lg bg-surface-muted p-3">
              <p className="text-[11px] text-ink-500">학교회계 세입 규모</p>
              <p className="text-sm font-bold text-ink-900">{formatKRW(school.financeRevenueTotal)}</p>
            </div>
          )}
          {school.developmentFundTotal != null && (
            <div className="rounded-lg bg-surface-muted p-3">
              <p className="text-[11px] text-ink-500">학교발전기금</p>
              <p className="text-sm font-bold text-ink-900">{formatKRW(school.developmentFundTotal)}</p>
            </div>
          )}
          {school.teacherCount != null && (
            <div className="rounded-lg bg-surface-muted p-3">
              <p className="text-[11px] text-ink-500">교직원수</p>
              <p className="text-sm font-bold text-ink-900">{school.teacherCount}명</p>
            </div>
          )}
        </div>
      )}
      {school.financeRevenueTotal == null && school.developmentFundTotal == null && (
        <p className="mt-3 border-t border-surface-border pt-3 text-[11px] text-ink-300">
          예산·발전기금 정보 없음 — 학교관리 → "공공데이터 동기화"에서 "학교회계"/"학교발전기금" 카테고리를 돌리면 채워집니다.
        </p>
      )}

      <SchoolFormModal open={editOpen} onClose={() => setEditOpen(false)} school={school} />
    </Card>
  );
}
