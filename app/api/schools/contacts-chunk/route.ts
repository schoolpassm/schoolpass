import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { fetchSchoolinfoRows } from "@/lib/schoolinfo";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

async function assertAuthorized(req: NextRequest) {
  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  if (!token) throw new Response(JSON.stringify({ error: "로그인이 필요합니다." }), { status: 401 });

  const authMod = await import("firebase-admin/auth");
  const { getApps } = await import("firebase-admin/app");
  getAdminDb();
  const decoded = await authMod.getAuth(getApps()[0]).verifyIdToken(token);

  const db = getAdminDb();
  const userSnap = await db.collection("users").doc(decoded.uid).get();
  const role = userSnap.exists ? userSnap.data()?.role : null;
  if (role !== "admin" && role !== "manager") {
    throw new Response(JSON.stringify({ error: "admin/manager 권한이 필요합니다." }), { status: 403 });
  }
}

/**
 * 연락처 엑셀용: 학교알리미 학교기본정보(apiType 0)를 시군구 1곳 + 학교급 1개 단위로 조회해 그대로 돌려준다.
 * Firestore에 아무것도 쓰지 않으므로 무료 플랜 쓰기 한도를 쓰지 않는다.
 */
export async function POST(req: NextRequest) {
  try {
    await assertAuthorized(req);
  } catch (e) {
    if (e instanceof Response) return e;
    const message = e instanceof Error ? e.message : "알 수 없는 오류";
    return NextResponse.json({ error: `인증 처리 중 오류: ${message}` }, { status: 500 });
  }

  const body = await req.json().catch(() => ({}));
  const year: number = body?.year ?? new Date().getFullYear();
  const { levelCode, sggCode, sidoCode } = body ?? {};
  if (!levelCode || !sggCode || !sidoCode) {
    return NextResponse.json({ error: "levelCode/sggCode/sidoCode가 모두 필요합니다." }, { status: 400 });
  }

  try {
    const rows = await fetchSchoolinfoRows("basic_info", year, levelCode, sggCode, sidoCode);
    const text = (v: unknown) => String(v ?? "").trim();
    const out = rows.map((r) => ({
      code: text(r.SCHUL_CODE),
      name: text(r.SCHUL_NM),
      phone: text(r.USER_TELNO_SW), // 교무실 전화
      adminPhone: text(r.USER_TELNO_GA), // 행정실 전화
      fax: text(r.PERC_FAXNO),
      homepage: text(r.HMPG_ADRES),
      eduOffice: text(r.JU_ORG_NM),
    }));
    // 필드명이 예상과 다를 때 원인을 찾을 수 있도록 첫 행의 키 목록을 같이 돌려준다
    return NextResponse.json({ ok: true, rows: out, sampleKeys: rows[0] ? Object.keys(rows[0]) : [] });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
