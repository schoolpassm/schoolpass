"use client";

import { useState } from "react";
import * as XLSX from "xlsx";
import { collection, doc, getDoc, getDocs, query, where } from "firebase/firestore";
import { Crown } from "lucide-react";
import { db } from "@/lib/firebase";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input } from "@/components/ui/Input";
import { SchoolDoc, SchoolSummaryDoc } from "@/types";
import {
  VIP_REGION_OPTIONS,
  VIP_DEFAULT_REGIONS,
  VipCandidate,
  assignToStaff,
  compareCandidates,
  cutoffReason,
  districtOf,
  officeKeyOf,
  regionKeyOf,
  scoreSchool,
} from "@/lib/vip-targets";

/** 브로셔 발송용 VIP 타깃 학교 추출 — 컷오프 → 스코어링 → 상위 N개 → 담당자 균등 배분 → 엑셀 다운로드. */
export function VipTargetModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [regions, setRegions] = useState<Set<string>>(new Set(VIP_DEFAULT_REGIONS));
  const [minStudents, setMinStudents] = useState(800);
  const [limit, setLimit] = useState(300);
  const [staff, setStaff] = useState(["담당자A", "담당자B", "담당자C", "담당자D", "담당자E"]);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState("");
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggleRegion(key: string) {
    setRegions((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleRun() {
    setRunning(true);
    setError(null);
    setInfo(null);
    try {
      // 1) 학생수 기준 이상인 학교만 요약 컬렉션에서 읽는다 (단일 필드 범위 조회 — 읽기 건수 최소화)
      setStatus("학교 목록 조회 중...");
      const snap = await getDocs(query(collection(db, "schools_summary"), where("studentCount", ">=", minStudents)));
      const all = snap.docs.map((d) => ({ ...(d.data() as SchoolSummaryDoc), id: d.id }));

      // 2) 도입 완료 학교가 있는 교육지원청 (인접 가점용)
      setStatus("도입 완료 학교 확인 중...");
      const instSnap = await getDocs(query(collection(db, "schools_summary"), where("status", "in", ["계약", "설치완료"])));
      const installedOfficeKeys = new Set<string>();
      instSnap.docs.forEach((d) => {
        const k = officeKeyOf(d.data() as SchoolSummaryDoc);
        if (k) installedOfficeKeys.add(k);
      });
      const ctx = { installedOfficeKeys };

      // 3) 1차 컷오프
      const excluded: Record<string, number> = {};
      const passed: VipCandidate[] = [];
      for (const s of all) {
        const why = cutoffReason(s, minStudents, regions);
        if (why) {
          excluded[why] = (excluded[why] ?? 0) + 1;
          continue;
        }
        const { score, reasons } = scoreSchool(s, ctx);
        passed.push({ summary: s, score, reasons });
      }
      passed.sort(compareCandidates);

      // 4) 상위 후보 풀의 상세(팩스·병설유치원·폐교 여부)를 읽어 재채점
      const pool = passed.slice(0, Math.ceil(limit * 1.4));
      const detailed: VipCandidate[] = [];
      for (let i = 0; i < pool.length; i += 30) {
        setStatus(`상세 정보 확인 중... ${Math.min(i + 30, pool.length)} / ${pool.length}`);
        const part = await Promise.all(
          pool.slice(i, i + 30).map(async (c) => {
            const d = await getDoc(doc(db, "schools_detail", c.summary.id));
            const detail = d.exists() ? (d.data() as Partial<SchoolDoc>) : undefined;
            if (detail?.isClosed || detail?.archived) {
              excluded["폐교·보관 처리"] = (excluded["폐교·보관 처리"] ?? 0) + 1;
              return null;
            }
            const { score, reasons } = scoreSchool(c.summary, ctx, detail);
            return { summary: c.summary, detail, score, reasons } as VipCandidate;
          })
        );
        part.forEach((p) => p && detailed.push(p));
      }
      detailed.sort(compareCandidates);
      const top = detailed.slice(0, limit);
      if (top.length === 0) {
        setError("조건을 통과한 학교가 없습니다. 학생수 동기화(공공데이터 동기화)를 먼저 했는지 확인해 주세요.");
        return;
      }

      // 5) 담당자 균등 배분(지역 인접끼리 묶음)
      const assign = assignToStaff(top, staff);

      // 6) 엑셀
      const rows = top.map((c, idx) => {
        const s = c.summary;
        return {
          순위: idx + 1,
          배정담당자: assign.get(s.id) ?? "",
          "지역(시도/시군구)": `${s.region ?? ""} ${districtOf(c.detail?.address ?? s.address, s.region, s.district)}`.trim(),
          관할교육지원청: s.eduOfficeName ?? "",
          학교명: s.name,
          학교급: s.level,
          학생수: s.studentCount ?? "",
          개교연도: s.isNewlyOpened ? "최근 3년 내(신설)" : "",
          총점: c.score,
          VIP선정핵심사유: c.reasons.join(" · "),
          학교주소: c.detail?.address ?? s.address ?? "",
          대표전화번호: c.detail?.phone ?? s.phone ?? "",
          대표팩스번호: c.detail?.fax ?? "",
        };
      });

      const byRegionLevel = new Map<string, Record<string, number>>();
      for (const c of top) {
        const rk = regionKeyOf(c.summary.region) ?? c.summary.region;
        const row = byRegionLevel.get(rk) ?? { 초등학교: 0, 중학교: 0, 고등학교: 0 };
        row[c.summary.level] = (row[c.summary.level] ?? 0) + 1;
        byRegionLevel.set(rk, row);
      }
      const summaryRows: (string | number)[][] = [
        ["VIP 타깃 추출 요약"],
        ["선정 학교 수", top.length],
        ["컷오프 통과(학생수 ≥ " + minStudents + ")", passed.length],
        ["평균 총점", Math.round((top.reduce((a, c) => a + c.score, 0) / top.length) * 10) / 10],
        [],
        ["권역", "초등학교", "중학교", "고등학교", "합계"],
        ...Array.from(byRegionLevel.entries()).map(([k, v]) => [k, v.초등학교, v.중학교, v.고등학교, v.초등학교 + v.중학교 + v.고등학교]),
        [],
        ["제외 사유", "학교 수"],
        ...Object.entries(excluded).map(([k, v]) => [k, v]),
        [],
        ["담당자", "배정 수"],
        ...staff.map((n) => [n, rows.filter((r) => r.배정담당자 === n).length]),
        [],
        ["참고"],
        ["개교연도는 CRM에 저장돼 있지 않아 '최근 3년 내 신설' 여부만 표시합니다."],
        ["그린스마트·늘봄·문의/견적/명함 이력은 태그·영업상태·최근접촉일 기준으로 판정합니다."],
      ];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), "요약통계");
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), `VIP${top.length}`);
      for (const n of staff) {
        const mine = rows.filter((r) => r.배정담당자 === n);
        if (mine.length) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(mine), n.slice(0, 28));
      }
      XLSX.writeFile(wb, `VIP타깃_${top.length}개교.xlsx`);

      setInfo(
        `${top.length}개교 추출 완료 — 컷오프 통과 ${passed.length}곳 중 상위 선정 · 읽은 학교 ${all.length}건 + 상세 ${pool.length}건`
      );
    } catch (e: any) {
      setError(e.message || "추출 중 오류가 발생했습니다.");
    } finally {
      setRunning(false);
      setStatus("");
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="VIP 타깃 학교 추출 (브로셔 발송용)">
      <div className="space-y-4">
        <p className="text-xs text-ink-500">
          학생수 기준 컷오프 후 학교급·규모·신설·영업이력으로 점수를 매겨 상위 학교를 뽑고, 담당자별로 지역이 묶이게 균등 배분해 엑셀로 내려받습니다. 학생수가 비어 있는 학교는
          제외되므로 먼저 "공공데이터 동기화"를 해 두세요.
        </p>
        <Field label="권역">
          <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-sm">
            {VIP_REGION_OPTIONS.map((o) => (
              <label key={o.key} className="flex items-center gap-1.5">
                <input type="checkbox" checked={regions.has(o.key)} onChange={() => toggleRegion(o.key)} disabled={running} />
                {o.key}
              </label>
            ))}
          </div>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="최소 학생수">
            <Input type="number" value={minStudents} onChange={(e) => setMinStudents(Number(e.target.value) || 0)} disabled={running} />
          </Field>
          <Field label="선정 학교 수">
            <Input type="number" value={limit} onChange={(e) => setLimit(Number(e.target.value) || 300)} disabled={running} />
          </Field>
        </div>
        <Field label="영업 담당자 (균등 배분)">
          <div className="grid grid-cols-5 gap-2">
            {staff.map((n, i) => (
              <Input
                key={i}
                value={n}
                onChange={(e) => setStaff((prev) => prev.map((x, j) => (j === i ? e.target.value : x)))}
                disabled={running}
              />
            ))}
          </div>
        </Field>
        {status && <div className="text-xs text-ink-500">{status}</div>}
        {info && <div className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-700">{info}</div>}
        {error && <div className="rounded-lg bg-red-50 p-3 text-xs text-status-danger">{error}</div>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            닫기
          </Button>
          <Button onClick={handleRun} disabled={running || regions.size === 0}>
            <Crown size={14} />
            {running ? "추출 중..." : "VIP 추출·엑셀 받기"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
