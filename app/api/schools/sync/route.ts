import { NextRequest, NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase-admin";
import { fetchNeisSchools, fetchNeisPage, mapNeisSchoolLevel, NEIS_REGION_CODES, NeisSchoolRow } from "@/lib/neis";
import { FieldValue } from "firebase-admin/firestore";

export const dynamic = "force-dynamic";
export const maxDuration = 60; // 대량 학교 동기화 대비 (Vercel Pro 기준, Hobby는 60초 제한에 유의)

/**
 * 확장성 설계
 * ---------------------------------------------------------------------------
 * NEIS의 SD_SCHUL_CODE(학교 고유코드)를 Firestore 문서ID로 그대로 사용한다.
 * 그 덕분에 "기존 학교 전체를 미리 읽어서 매칭 맵을 만드는" 방식이 필요 없다 —
 * 문서ID로 바로 upsert하면 되므로, 전국 10만 건이 있어도 이번에 동기화하는
 * 지역(region)의 학교 수에 비례하는 읽기/쓰기만 발생한다 (전체 스캔 없음).
 * ---------------------------------------------------------------------------
 */

async function assertAuthorized(req: NextRequest) {
  const authHeader = req.headers.get("authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");

  if (process.env.CRON_SECRET && token === process.env.CRON_SECRET) {
    return { via: "cron" as const };
  }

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
  return { via: "user" as const, uid: decoded.uid };
}

export async function GET(req: NextRequest) {
  return POST(req);
}


/** 어느 단계에서 멈추는지 알 수 있게, 단계별로 시간 제한을 걸고 초과 시 단계 이름이 담긴 오류를 던진다. */
function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 단계가 ${ms / 1000}초 안에 끝나지 않았습니다`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/** NEIS 행(최대 300건)을 schools_detail/summary에 upsert한다. 영업 필드는 건드리지 않는다. */
async function upsertNeisRows(db: FirebaseFirestore.Firestore, chunk: NeisSchoolRow[]) {
  let created = 0;
  let updated = 0;
  let regionName: string | undefined;
  // 이번 청크(최대 300건)에 한해서만 존재 여부를 확인 — 전체 컬렉션 스캔이 아니라
  // "이번에 동기화하는 학교들"에 비례하는 읽기만 발생한다.
  const existSnaps = await Promise.all(
    chunk.map((row) => db.collection("schools_detail").doc(row.SD_SCHUL_CODE).get())
  );

  const batch = db.batch();
  chunk.forEach((row, idx) => {
    
    regionName = row.LCTN_SC_NM || row.ATPT_OFCDC_SC_NM;
    const exists = existSnaps[idx].exists;
    const detailRef = db.collection("schools_detail").doc(row.SD_SCHUL_CODE);
    const summaryRef = db.collection("schools_summary").doc(row.SD_SCHUL_CODE);

    const foundYear = row.FOND_YMD && row.FOND_YMD.length >= 4 ? parseInt(row.FOND_YMD.slice(0, 4), 10) : null;
    const currentYear = new Date().getFullYear();
    const isNewlyOpened = foundYear != null && !isNaN(foundYear) && currentYear - foundYear <= 3;

    const masterFields = {
      name: row.SCHUL_NM,
      region: row.LCTN_SC_NM || row.ATPT_OFCDC_SC_NM,
      level: mapNeisSchoolLevel(row.SCHUL_KND_SC_NM),
      // 주소·전화·팩스는 NEIS에 값이 있을 때만 갱신 — 수기/엑셀로 넣은 값을 빈 값으로 덮어쓰지 않는다.
      ...(row.ORG_RDNMA && { address: row.ORG_RDNMA }),
      ...(row.ORG_TELNO && { phone: row.ORG_TELNO }),
      ...(row.ORG_FAXNO && { fax: row.ORG_FAXNO }),
      neisSchoolCode: row.SD_SCHUL_CODE,
      isClosed: false,
      isNewlyOpened,
      ...(row.FOND_SC_NM && { foundationType: row.FOND_SC_NM }),
      lastSyncedAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    };
    const summaryFields = {
      name: masterFields.name,
      region: masterFields.region,
      level: masterFields.level,
      ...(row.ORG_RDNMA && { address: row.ORG_RDNMA }),
      ...(row.ORG_TELNO && { phone: row.ORG_TELNO }),
      isNewlyOpened,
      updatedAt: FieldValue.serverTimestamp(),
    };

    if (exists) {
      // 이미 등록된 학교: 영업 관련 필드(status/grade/ownerName/tags/note/partnerId)는 건드리지 않고
      // NEIS 원본 마스터 정보만 갱신한다. (재등장했으므로 폐교 플래그도 다시 해제)
      batch.set(detailRef, masterFields, { merge: true });
      batch.set(summaryRef, summaryFields, { merge: true });
      updated += 1;
    } else {
      batch.set(detailRef, {
        ...masterFields,
        status: "신규",
        grade: "C",
        tags: ["학교알리미동기화"],
        archived: false,
        syncedFromNeis: true,
        createdAt: FieldValue.serverTimestamp(),
      });
      batch.set(summaryRef, {
        ...summaryFields,
        status: "신규",
        grade: "C",
        tags: ["학교알리미동기화"],
      });
      created += 1;
    }
  });
  await batch.commit();
  return { created, updated, regionName };
}

export async function POST(req: NextRequest) {
  // 어떤 예외가 나도 Vercel의 HTML 오류 페이지 대신 JSON으로 원인을 돌려준다(화면에서 원인 확인용).
  try {
    return await handleSync(req);
  } catch (e) {
    console.error("NEIS sync fatal error:", e);
    return NextResponse.json({ error: `동기화 서버 오류: ${e instanceof Error ? e.message : String(e)}` }, { status: 500 });
  }
}

async function handleSync(req: NextRequest) {
  try {
    await withTimeout(assertAuthorized(req), 10000, "로그인·권한 확인(Firebase)");
  } catch (e) {
    if (e instanceof Response) return e;
    const message = e instanceof Error ? e.message : "알 수 없는 오류";
    console.error("NEIS sync auth error:", e);
    return NextResponse.json({ error: `인증 처리 중 오류: ${message}` }, { status: 500 });
  }

  const body = await req.json().catch(() => ({}));
  const regionCodes: string[] =
    Array.isArray(body?.regionCodes) && body.regionCodes.length > 0
      ? body.regionCodes
      : NEIS_REGION_CODES.map((r) => r.code);
  const schoolName: string | undefined = body?.schoolName;

  const db = getAdminDb();

  // 화면에서 나눠 호출하는 모드: 한 번에 NEIS 1페이지(기본 200건)만 처리해 함수 시간 제한 안에 끝낸다.
  if (typeof body?.page === "number" || body?.finalize === true) {
    const regionCode = regionCodes[0];
    if (body?.finalize === true) {
      const closed = await markClosedSchools(db, String(body.regionName ?? ""), Number(body.runStartedAt) || 0);
      return NextResponse.json({ ok: true, closedDetected: closed });
    }
    const pageSize = Math.min(Number(body.pageSize) || 100, 300);
    const t0 = Date.now();
    const { rows, total } = await fetchNeisPage(regionCode, body.page, pageSize, schoolName);
    const neisMs = Date.now() - t0;
    const r = await withTimeout(upsertNeisRows(db, rows), 20000, "Firestore 저장");
    return NextResponse.json({
      neisMs,
      totalMs: Date.now() - t0,
      ok: true,
      created: r.created,
      updated: r.updated,
      total,
      regionName: r.regionName,
      hasMore: body.page * pageSize < total && rows.length > 0,
    });
  }

  let created = 0;
  let updated = 0;
  let closedDetected = 0;
  const failedRegions: string[] = [];

  for (const regionCode of regionCodes) {
    try {
      const rows = await fetchNeisSchools(regionCode, schoolName);
      const seenCodes = new Set<string>();
      let regionName: string | undefined;
      const chunks: (typeof rows)[] = [];
      for (let i = 0; i < rows.length; i += 300) chunks.push(rows.slice(i, i + 300));

      for (const chunk of chunks) {
        const r = await upsertNeisRows(db, chunk);
        chunk.forEach((row) => seenCodes.add(row.SD_SCHUL_CODE));
        created += r.created;
        updated += r.updated;
        if (r.regionName) regionName = r.regionName;
      }

      // 폐교 감지: 이 지역에서 NEIS 동기화로 등록됐던 기존 학교 중, 이번 응답에 없는 학교는 폐교로 간주한다.
      // region 필드로 bounded 쿼리(전체 스캔 아님), 500건씩 페이지네이션.
      if (regionName) {
        let cursor: FirebaseFirestore.QueryDocumentSnapshot | null = null;
        while (true) {
          let q = db
            .collection("schools_detail")
            .where("region", "==", regionName)
            .where("syncedFromNeis", "==", true)
            .where("isClosed", "==", false)
            .limit(500) as FirebaseFirestore.Query;
          if (cursor) q = q.startAfter(cursor);
          const snap = await q.get();
          if (snap.empty) break;

          const closeBatch = db.batch();
          let anyClosed = false;
          snap.docs.forEach((doc) => {
            const code = doc.get("neisSchoolCode");
            if (code && !seenCodes.has(code)) {
              closeBatch.set(
                db.collection("schools_detail").doc(doc.id),
                { isClosed: true, updatedAt: FieldValue.serverTimestamp() },
                { merge: true }
              );
              closeBatch.set(
                db.collection("schools_summary").doc(doc.id),
                { updatedAt: FieldValue.serverTimestamp() },
                { merge: true }
              );
              anyClosed = true;
              closedDetected += 1;
            }
          });
          if (anyClosed) await closeBatch.commit();

          if (snap.docs.length < 500) break;
          cursor = snap.docs[snap.docs.length - 1];
        }
      }
    } catch (err) {
      console.error(`NEIS sync failed for region ${regionCode}`, err);
      failedRegions.push(regionCode);
    }
  }

  return NextResponse.json({
    ok: true,
    created,
    updated,
    closedDetected,
    regionsSynced: regionCodes.length - failedRegions.length,
    failedRegions,
  });
}

/**
 * 폐교 감지(나눠 호출 모드용): 이번 동기화 시작 시각 이후 갱신되지 않은, NEIS 출신 학교를 폐교로 표시한다.
 * 복합 인덱스가 필요 없도록 동등 조건만 쿼리하고 시각 비교는 메모리에서 한다.
 */
async function markClosedSchools(db: FirebaseFirestore.Firestore, regionName: string, runStartedAt: number) {
  if (!regionName || !runStartedAt) return 0;
  let closed = 0;
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | null = null;
  while (true) {
    let q = db
      .collection("schools_detail")
      .where("region", "==", regionName)
      .where("syncedFromNeis", "==", true)
      .where("isClosed", "==", false)
      .limit(500) as FirebaseFirestore.Query;
    if (cursor) q = q.startAfter(cursor);
    const snap = await q.get();
    if (snap.empty) break;
    const batch = db.batch();
    let any = false;
    snap.docs.forEach((d) => {
      const last = d.get("lastSyncedAt");
      const ms = last && typeof last.toMillis === "function" ? last.toMillis() : 0;
      if (ms < runStartedAt) {
        batch.set(d.ref, { isClosed: true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        batch.set(db.collection("schools_summary").doc(d.id), { updatedAt: FieldValue.serverTimestamp() }, { merge: true });
        any = true;
        closed += 1;
      }
    });
    if (any) await batch.commit();
    if (snap.docs.length < 500) break;
    cursor = snap.docs[snap.docs.length - 1];
  }
  return closed;
}
