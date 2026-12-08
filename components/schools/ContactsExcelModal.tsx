"use client";

import { useState } from "react";
import * as XLSX from "xlsx";
import { FileDown } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Field, Input, Select } from "@/components/ui/Input";
import { useAuth } from "@/lib/auth-context";
import { SCHOOLINFO_LEVEL_CODES } from "@/lib/schoolinfo";
import { SIGUNGU_CODES } from "@/lib/schoolinfo-regions";

const SIDO_OPTIONS = Array.from(
  new Map(SIGUNGU_CODES.filter((s) => s.sidoCode !== "00").map((s) => [s.sidoCode, s.sidoName])).entries()
);

interface ContactRow {
  code: string;
  name: string;
  phone: string;
  adminPhone: string;
  fax: string;
  homepage: string;
  eduOffice: string;
}

/** 학교알리미에서 학교명·지역·전화·팩스만 모아 엑셀로 바로 내려받는다(CRM DB에는 저장하지 않음). */
export function ContactsExcelModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { firebaseUser } = useAuth();
  const [year, setYear] = useState(new Date().getFullYear());
  const [levels, setLevels] = useState<Set<string>>(new Set(["02", "03", "04"]));
  const [sidoCode, setSidoCode] = useState(SIDO_OPTIONS[0]?.[0] ?? "");
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function toggleLevel(code: string) {
    setLevels((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  async function callChunk(levelCode: string, sggCode: string, thisSido: string) {
    if (!firebaseUser) throw new Error("로그인이 필요합니다.");
    const token = await firebaseUser.getIdToken();
    const res = await fetch("/api/schools/contacts-chunk", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ year, levelCode, sggCode, sidoCode: thisSido }),
    });
    const text = await res.text();
    let json: any;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(`서버 응답 오류 (HTTP ${res.status}): ${text.slice(0, 100)}`);
    }
    if (!res.ok) throw new Error(json?.error || "조회 실패");
    return json as { rows: ContactRow[]; sampleKeys: string[] };
  }

  async function handleRun() {
    if (!firebaseUser || levels.size === 0) return;
    setRunning(true);
    setError(null);
    setInfo(null);

    const districts = SIGUNGU_CODES.filter((s) => s.sidoCode === sidoCode && s.sggCode !== "00000");
    const sidoName = SIDO_OPTIONS.find(([c]) => c === sidoCode)?.[1] ?? "";
    const tasks: { levelCode: string; levelLabel: string; sggCode: string; sggName: string }[] = [];
    for (const l of SCHOOLINFO_LEVEL_CODES) {
      if (!levels.has(l.code)) continue;
      for (const d of districts) tasks.push({ levelCode: l.code, levelLabel: l.label, sggCode: d.sggCode, sggName: d.sggName });
    }
    setProgress({ done: 0, total: tasks.length });

    const out: (ContactRow & { sido: string; sgg: string; level: string })[] = [];
    const failed: string[] = [];
    let sampleKeys: string[] = [];
    const CONCURRENCY = 3;

    try {
      for (let i = 0; i < tasks.length; i += CONCURRENCY) {
        const batch = tasks.slice(i, i + CONCURRENCY);
        const results = await Promise.all(
          batch.map(async (t) => {
            for (const delay of [0, 1000, 2500]) {
              if (delay) await new Promise((r) => setTimeout(r, delay));
              try {
                return { t, data: await callChunk(t.levelCode, t.sggCode, sidoCode) };
              } catch {
                /* 재시도 */
              }
            }
            failed.push(`${t.sggName} ${t.levelLabel}`);
            return null;
          })
        );
        for (const r of results) {
          if (!r) continue;
          if (!sampleKeys.length && r.data.sampleKeys.length) sampleKeys = r.data.sampleKeys;
          for (const row of r.data.rows) out.push({ ...row, sido: sidoName, sgg: r.t.sggName, level: r.t.levelLabel });
        }
        setProgress({ done: Math.min(i + CONCURRENCY, tasks.length), total: tasks.length });
      }

      if (out.length === 0) {
        setError(`조회된 학교가 없습니다.${failed.length ? ` (실패 ${failed.length}건)` : ""}`);
        return;
      }

      const ws = XLSX.utils.json_to_sheet(
        out.map((r) => ({
          학교명: r.name,
          시도: r.sido,
          "시군구(동네)": r.sgg,
          학교급: r.level,
          "전화번호(교무실)": r.phone,
          "행정실 전화": r.adminPhone,
          팩스번호: r.fax,
          홈페이지: r.homepage,
        }))
      );
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "학교연락처");
      XLSX.writeFile(wb, `학교연락처_${sidoName}_${year}.xlsx`);

      const faxCount = out.filter((r) => r.fax).length;
      const phoneCount = out.filter((r) => r.phone).length;
      setInfo(
        `${out.length}개 학교 엑셀 저장 완료 — 전화 ${phoneCount}건, 팩스 ${faxCount}건` +
          (failed.length ? ` · 실패 ${failed.length}건(${failed.slice(0, 5).join(", ")}${failed.length > 5 ? " 외" : ""})` : "") +
          (faxCount === 0 ? ` · 팩스가 비어 있습니다. 응답 필드: ${sampleKeys.join(", ")}` : "")
      );
    } catch (e: any) {
      setError(e.message || "오류가 발생했습니다.");
    } finally {
      setRunning(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="학교 연락처 엑셀 받기">
      <div className="space-y-4">
        <p className="text-xs text-ink-500">
          학교알리미에서 학교명·지역·전화번호·팩스번호를 가져와 엑셀로 바로 내려받습니다. CRM에는 저장하지 않습니다.
        </p>
        <Field label="시/도">
          <Select value={sidoCode} onChange={(e) => setSidoCode(e.target.value)} disabled={running}>
            {SIDO_OPTIONS.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="학교급">
          <div className="flex flex-wrap gap-3 text-sm">
            {SCHOOLINFO_LEVEL_CODES.map((l) => (
              <label key={l.code} className="flex items-center gap-1.5">
                <input type="checkbox" checked={levels.has(l.code)} onChange={() => toggleLevel(l.code)} disabled={running} />
                {l.label}
              </label>
            ))}
          </div>
        </Field>
        <Field label="공시 연도">
          <Input type="number" value={year} onChange={(e) => setYear(Number(e.target.value) || new Date().getFullYear())} disabled={running} />
        </Field>

        {running && progress.total > 0 && (
          <div className="text-xs text-ink-500">
            {progress.done} / {progress.total} 구간 조회 중...
          </div>
        )}
        {info && <div className="rounded-lg bg-emerald-50 p-3 text-xs text-emerald-700">{info}</div>}
        {error && <div className="rounded-lg bg-red-50 p-3 text-xs text-status-danger">{error}</div>}

        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>
            닫기
          </Button>
          <Button onClick={handleRun} disabled={running || levels.size === 0}>
            <FileDown size={14} />
            {running ? "조회 중..." : "엑셀 받기"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
