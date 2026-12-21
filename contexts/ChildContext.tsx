import * as api from "@/components/storage/api";
import { BASE_URL } from "@/components/storage/api";
import * as utils from "@/components/storage/context/syncService";
import { BreastfeedingSyncDay, Child, DiaryCreate, DiaryUpdate, FoodRecord, Milestone, SleepSyncDay, WeightHeight } from "@/components/storage/interfaces";
import { useAuth } from "@/contexts/AuthContext";
import { createDemoChildren } from "@/lib/demoData";
import { isGuestMode } from "@/lib/guest";
import AsyncStorage from "@react-native-async-storage/async-storage";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

type ChildContextType = {
  selectedChild: Child | null;
  selectedChildId: string | null;
  setSelectedChildId: (id: string | null) => Promise<void>;
  allChildren: Child[];
  updateChild: (childData: Partial<Child> & { id: string }) => Promise<void>;
  reloadChildren: () => Promise<void>;
  deleteChild: (id: string) => Promise<void>;
  updateSleepDayRecord: (childId: string, date: string, sleepData: SleepSyncDay, currentModeSleep?: Child["currentModeSleep"]) => Promise<void>;
  updateBreastfeedingDayRecord: (childId: string, date: string, bfData: BreastfeedingSyncDay, currentModeFeed?: { mode: "start" | "stop"; start: string } | null) => Promise<void>;
  addWeightHeightRecord: (childId: string, record: Omit<WeightHeight, 'id' | 'child_id'>) => Promise<void>;
  updateWeightHeightRecord: (childId: string, whId: string, updatedEntry: any) => Promise<void>;
  deleteWeightHeightRecord: (childId: string, whId: string) => Promise<void>;
  updateFoodRecord: (childId: string, foodRecords: FoodRecord[]) => Promise<void>;
  deleteFoodRecord: (childId: string, foodId: string) => Promise<void>;
  addDiaryRecord: (childId: string, diaryData: DiaryCreate) => Promise<void>;
  updateDiaryRecord: (childId: string, diaryId: string, data: DiaryUpdate) => Promise<void>;
  deleteDiaryRecord: (childId: string, diaryId: string) => Promise<void>;
  addMilestoneRecord: (childId: string, milestone: Omit<Milestone, 'id' | 'child_id'>) => Promise<void>;
  updateMilestoneRecord: (childId: string, milId: string, updatedData: Partial<Milestone>) => Promise<void>;
  deleteMilestoneRecord: (childId: string, milId: string) => Promise<void>;
  addWordRecord: (childId: string, wordName: string, date: string, note?: string) => Promise<void>;
  updateWordRecord: (childId: string, wordId: string, name: string, entries: any[]) => Promise<void>;
  deleteWordRecord: (childId: string, wordId: string) => Promise<void>;
  updateTeethRecord: (childId: string, teethRecords: any[]) => Promise<void>;
  isDataLoaded: boolean;
};

const ChildContext = createContext<ChildContextType | undefined>(undefined);

/**
 * Stav časovače podle nejnovějšího záznamu (datum + čas v místním čase).
 * Start se ukládá jako skutečný UTC (ISO 8601 se „Z“).
 */
function timerFromLatest<S extends string>(records: { date: string; time: string; state: S }[]) {
  if (records.length === 0) return null;
  const latest = [...records].sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time))[records.length - 1];
  return { mode: latest.state, start: new Date(`${latest.date}T${latest.time}:00`).toISOString() };
}

/**
 * Časovač po úpravě záznamů. Pokud se nejnovější záznam nezměnil (např. jen poznámka
 * nebo starší den), časovač zůstane, jak je – i když ho uživatel předtím vynuloval.
 */
function timerAfterEdit<S extends string>(
  before: { date: string; time: string; state: S }[],
  after: { date: string; time: string; state: S }[],
  current: { mode: S; start: string } | null | undefined
) {
  const previous = timerFromLatest(before);
  const next = timerFromLatest(after);
  if (previous?.mode === next?.mode && previous?.start === next?.start) return current ?? null;
  return next;
}

const sameItems = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const byDate = <T extends { date: string }>(records: T[] | undefined, date: string) =>
  (records || []).filter(r => r.date === date);

export const ChildProvider = ({ children }: { children: React.ReactNode }) => {
  const { session, user, isGuest, isLoading: isAuthLoading } = useAuth();
  const userId = user?.id;
  const userIdRef = useRef(userId);
  useEffect(() => { userIdRef.current = userId; }, [userId]);
  const [allChildren, setAllChildren] = useState<Child[]>([]);
  const [selectedChildId, setSelectedChildIdState] = useState<string | null>(null);
  const [isDataLoaded, setIsDataLoaded] = useState(false);

  // Vždy aktuální seznam dětí. Úpravy vycházejí z něj, ne ze stavu v době vykreslení,
  // takže se dvě rychlé změny po sobě navzájem nepřepíšou.
  const childrenRef = useRef<Child[]>([]);
  const applyChildren = useCallback((update: (list: Child[]) => Child[]) => {
    childrenRef.current = update(childrenRef.current);
    setAllChildren(childrenRef.current);
  }, []);

  // Požadavky na server jdou jeden po druhém, aby starší změna nepřepsala novější.
  const queueRef = useRef<Promise<unknown>>(Promise.resolve());
  const enqueue = useCallback(<T,>(task: () => Promise<T>): Promise<T> => {
    const run = queueRef.current.then(task, task);
    queueRef.current = run.catch(() => {});
    return run;
  }, []);

  // Zvyšuje se s každou změnou dat – pozná se tak, že data načtená ze serveru už jsou stará
  const versionRef = useRef(0);
  // Dočasné ID záznamu (local-…) -> ID přidělené serverem
  const idMapRef = useRef<Record<string, string>>({});
  const serverId = (id: string) => idMapRef.current[id] ?? id;
  const localCounter = useRef(0);
  const newLocalId = () => `local-${Date.now()}-${++localCounter.current}`;

  // Zkušební režim: ukázková data se nahrají jen jednou při vstupu do režimu
  const guestSeeded = useRef(false);
  useEffect(() => {
    if (isGuest) {
      if (guestSeeded.current) return;
      guestSeeded.current = true;
      // Zkušební režim: ukázková data jen v paměti
      applyChildren(() => createDemoChildren());
      setSelectedChildIdState(null);
      setIsDataLoaded(true);
      return;
    }
    guestSeeded.current = false;
    // Než se zjistí, jestli je uživatel přihlášený, nic nemazat (jinak by se
    // po každém obnovení stránky ztratilo vybrané dítě)
    if (!session && !isAuthLoading) {
      applyChildren(() => []);
      setSelectedChildIdState(null);
      AsyncStorage.removeItem("selectedChildId");
    }
  }, [session, isGuest, isAuthLoading, applyChildren]);

  const selectedChild = useMemo(() => {
    return allChildren.find(c => c.id === selectedChildId) || null;
  }, [allChildren, selectedChildId]);

  const saveCache = useCallback(async () => {
    if (isGuestMode()) return; // zkušební režim: nic neukládat
    try {
      await AsyncStorage.setItem("children", JSON.stringify(childrenRef.current));
    } catch (err) {
      // Např. plné úložiště prohlížeče – změna se i tak musí odeslat na server
      console.warn("Nepodařilo se uložit data do zařízení:", err);
    }
  }, []);

  const findChild = (childId: string) => childrenRef.current.find(c => c.id === childId);

  /** Upraví dítě v aplikaci, v cache i v případné frontě neodeslaných změn. */
  const patchChild = useCallback(async (childId: string, patch: (child: Child) => Child) => {
    versionRef.current++;
    applyChildren(list => list.map(c => (c.id === childId ? patch(c) : c)));
    await saveCache();
    const child = findChild(childId);
    if (child) await utils.refreshPending(child);
  }, [applyChildren, saveCache]);

  /** Odešle změnu na server. Když to nejde, zařadí uvedené části dítěte do fronty. */
  const send = useCallback((childId: string, dirtyKeys: () => utils.DirtyKey[], request: () => Promise<void>) => {
    if (isGuestMode()) return Promise.resolve();
    return enqueue(async () => {
      try {
        await request();
      } catch (err) {
        console.log("[OFFLINE] Změna čeká na odeslání:", err);
        const child = findChild(childId);
        if (child) await utils.markDirty(child, dirtyKeys());
      } finally {
        versionRef.current++;
      }
    });
  }, [enqueue]);

  /** Smaže záznam na serveru; když to nejde, zařadí ho do fronty mazání. */
  const deleteOnServer = useCallback((queue: string, item: () => any, request: () => Promise<unknown>) =>
    enqueue(async () => {
      try {
        await request();
      } catch (err) {
        if (!(err instanceof api.ApiError && err.status === 404)) await utils.addToDeletionQueue(queue, item());
      } finally {
        versionRef.current++;
      }
    }), [enqueue]);

  /** Server přidělil záznamu ID – nahradí jím to dočasné. */
  const adoptServerId = useCallback(async (childId: string, field: utils.RecordField, localId: string, record: any) => {
    idMapRef.current[localId] = record.id;
    await patchChild(childId, child => ({
      ...child,
      [field]: ((child[field] || []) as any[]).map(r =>
        r.id === localId ? { ...record, ...r, id: record.id } : r
      ),
    }));
  }, [patchChild]);

  const syncOfflineData = useCallback(async (uid: string) => {
    // Nejdřív mazání, aby nesmazalo něco, co bylo mezitím přidáno znovu
    await Promise.all([
      utils.processDeletionQueue("pending_child_deletions", (id) => api.deleteChild(id, uid)),
      utils.processDeletionQueue("pending_milestone_deletions", (i) => api.deleteMilestone(i.childId, i.milId, uid)),
      utils.processDeletionQueue("pending_word_deletions", (i) => api.deleteWord(i.childId, i.wordId, uid)),
      utils.processDeletionQueue("pending_diary_deletions", (i) => api.deleteDiaryEntry(i.childId, uid, i.diaryId)),
      utils.processDeletionQueue("pending_food_deletions", (i) => api.deleteFoodRecord(i.childId, i.foodName, uid)),
      // Fronty ze starší verze aplikace, nové se do nich už nepřidává
      utils.processDeletionQueue("pending_bf_day_deletions", (i) => api.updateBreastfeedingDay(i.childId, i.date, [], uid)),
      utils.processDeletionQueue("pending_sleep_day_deletions", (i) => api.updateSleepDay(i.childId, i.date, [], uid)),
    ]);
    await utils.pushPending(uid, adoptServerId);
  }, [adoptServerId]);

  const reloadChildren = useCallback(async () => {
    if (isGuestMode()) {
      setIsDataLoaded(true);
      return;
    }
    if (!userId) return;

    setIsDataLoaded(false);

    try {
      // Pokud nelze navázat spojení, vyvoláme chybu dřív, než dojde k fetchChildren
      await fetch(`${BASE_URL}/profiles`, { method: 'HEAD' });

      // Synchronizace offline dat (pokud jsme online)
      await enqueue(() => syncOfflineData(userId));

      // Fetch čerstvých dat z API. Pokud uživatel mezitím něco změnil, načtou se znovu.
      for (let attempt = 0; attempt < 3; attempt++) {
        const version = versionRef.current;
        const fromApi = await enqueue(() => api.fetchChildren(userId));
        const visible = await utils.hideQueuedDeletions(fromApi);
        const pending = await utils.readPending();
        if (isGuestMode() || userIdRef.current !== userId) return; // mezitím odhlášení
        if (versionRef.current !== version) continue;

        // Dítě s neodeslanými změnami necháme tak, jak je v zařízení
        const localVersion = (id: string): Child | undefined => {
          if (!pending[id]) return undefined;
          const { _dirty, ...stored } = pending[id];
          return findChild(id) ?? stored;
        };
        const merged = visible.map(child => localVersion(child.id) ?? child);
        // Děti přidané offline server ještě nezná
        for (const id of Object.keys(pending)) {
          const local = localVersion(id);
          if (local && !merged.some(c => c.id === id)) merged.push(local);
        }

        applyChildren(() => merged);
        await saveCache();
        break;
      }
    } catch {
      console.log("ℹ️ [OFFLINE REŽIM] Načítám kompletní data dětí z lokální cache.");
      try {
        const stored = await AsyncStorage.getItem("children");
        // Data v paměti jsou vždy stejně nová nebo novější než cache
        if (stored && childrenRef.current.length === 0) applyChildren(() => JSON.parse(stored));
      } catch (cacheError) {
        console.error("Chyba při čtení dětí z cache:", cacheError);
      }
    } finally {
      setIsDataLoaded(true);
    }
  }, [userId, enqueue, syncOfflineData, applyChildren, saveCache]);

  // Inicializace při mountu / změně usera
  useEffect(() => {
    let isMounted = true;

    const initData = async () => {
      if (!userId) return;
      try {
        setIsDataLoaded(false); // Defenzivní nastavení na false před začátkem
        const storedId = await AsyncStorage.getItem("selectedChildId");
        if (storedId && isMounted) {
          setSelectedChildIdState(storedId);
        }
        await reloadChildren();
      } catch (e) {
        console.error("Chyba při inicializaci ChildProvideru:", e);
        setIsDataLoaded(true);
      }
    };

    initData();
    return () => { isMounted = false; };
  }, [userId, reloadChildren]);

  // --- SETTER ID ---
  const setSelectedChildId = useCallback(async (id: string | null) => {
    setSelectedChildIdState(id);
    await utils.setStoredSelectedChildId(id);
  }, []);

  // ============ CHILD ============
  const updateChild = useCallback(async (childData: Partial<Child> & { id: string }) => {
    if (!findChild(childData.id)) {
      versionRef.current++;
      applyChildren(list => [...list, childData as Child]);
      await saveCache();
      await send(childData.id, () => ["child"], async () => {
        await api.createChild(childData, userId!);
      });
      return;
    }

    await patchChild(childData.id, child => ({ ...child, ...childData }));
    const { name, birthDate, sex, photo } = childData;
    await send(childData.id, () => ["child"], async () => {
      await api.updateChild(childData.id, { name, birthDate, sex, photo }, userId!);
    });
  }, [userId, applyChildren, saveCache, patchChild, send]);

  const deleteChild = useCallback(async (childId: string) => {
    versionRef.current++;
    applyChildren(list => list.filter(c => c.id !== childId));
    await saveCache();
    if (selectedChildId === childId) await setSelectedChildId(null);
    if (isGuestMode()) return;

    await enqueue(async () => {
      await utils.removePendingChild(childId);
      try {
        await api.deleteChild(childId, userId!);
      } catch (err) {
        // 404 = na serveru není, jinak smazat později
        if (!(err instanceof api.ApiError && err.status === 404)) {
          await utils.addToDeletionQueue("pending_child_deletions", childId);
        }
      } finally {
        versionRef.current++;
      }
    });
  }, [userId, selectedChildId, setSelectedChildId, applyChildren, saveCache, enqueue]);

  // ============ KOJENÍ A SPÁNEK (po dnech) ============
  const updateBreastfeedingDayRecord = useCallback(async (
    childId: string,
    date: string,
    bfData: BreastfeedingSyncDay,
    currentModeFeed?: Child["currentModeFeed"]
  ) => {
    const dayRecords = bfData.map(item => ({ ...item, date, child_id: childId, id: item.id || newLocalId() }));
    await patchChild(childId, child => {
      const records = [...(child.breastfeedingRecords || []).filter(r => r.date !== date), ...dayRecords];
      return {
        ...child,
        breastfeedingRecords: records,
        currentModeFeed: currentModeFeed !== undefined
          ? currentModeFeed
          : timerAfterEdit(child.breastfeedingRecords || [], records, child.currentModeFeed),
      };
    });

    await send(childId, () => ["child", `bf:${date}`], async () => {
      const child = findChild(childId);
      if (!child) return;
      const sent = byDate(child.breastfeedingRecords, date);
      // Časovač posíláme vždy explicitně se startem v UTC (backend nezná časové pásmo)
      const response = await api.updateBreastfeedingDay(childId, date, sent, userId!, child.currentModeFeed ?? null);
      await patchChild(childId, c =>
        // Uživatel mezitím den znovu upravil – novější podoba se odešle hned po této
        sameItems(byDate(c.breastfeedingRecords, date), sent)
          ? { ...c, breastfeedingRecords: [...(c.breastfeedingRecords || []).filter(r => r.date !== date), ...response.records] }
          : c
      );
    });
  }, [userId, patchChild, send]);

  const updateSleepDayRecord = useCallback(async (
    childId: string,
    date: string,
    sleepData: SleepSyncDay,
    currentModeSleep?: Child["currentModeSleep"]
  ) => {
    const dayRecords = sleepData.map(item => ({ ...item, date, child_id: childId, id: item.id || newLocalId() }));
    await patchChild(childId, child => {
      const records = [...(child.sleepRecords || []).filter(r => r.date !== date), ...dayRecords];
      return {
        ...child,
        sleepRecords: records,
        currentModeSleep: currentModeSleep !== undefined
          ? currentModeSleep
          : timerAfterEdit(child.sleepRecords || [], records, child.currentModeSleep),
      };
    });

    await send(childId, () => ["child", `sleep:${date}`], async () => {
      const child = findChild(childId);
      if (!child) return;
      const sent = byDate(child.sleepRecords, date);
      const response = await api.updateSleepDay(childId, date, sent, userId!, child.currentModeSleep ?? null);
      await patchChild(childId, c =>
        sameItems(byDate(c.sleepRecords, date), sent)
          ? { ...c, sleepRecords: [...(c.sleepRecords || []).filter(r => r.date !== date), ...response.records] }
          : c
      );
    });
  }, [userId, patchChild, send]);

  // ============ WEIGHT & HEIGHT (posílá se vždy celý seznam) ============
  const saveWeightHeights = useCallback(async (childId: string, change: (list: WeightHeight[]) => WeightHeight[]) => {
    await patchChild(childId, child => ({ ...child, wh: change(child.wh || []) }));
    await send(childId, () => ["wh"], async () => {
      const child = findChild(childId);
      if (child) await api.syncWeightHeights(childId, child.wh || [], userId!);
    });
  }, [userId, patchChild, send]);

  const addWeightHeightRecord = useCallback((childId: string, entry: Omit<WeightHeight, 'id' | 'child_id'>) =>
    saveWeightHeights(childId, list => [...list, { ...entry, id: newLocalId(), child_id: childId }]),
  [saveWeightHeights]);

  const updateWeightHeightRecord = useCallback((childId: string, whId: string, updatedEntry: any) =>
    saveWeightHeights(childId, list => list.map(w => (w.id === whId ? { ...updatedEntry, id: whId, child_id: childId } : w))),
  [saveWeightHeights]);

  const deleteWeightHeightRecord = useCallback((childId: string, whId: string) =>
    saveWeightHeights(childId, list => list.filter(w => w.id !== whId)),
  [saveWeightHeights]);

  // ============ FOOD ============
  const updateFoodRecord = useCallback(async (childId: string, foodRecords: FoodRecord[]) => {
    await patchChild(childId, child => ({ ...child, foodRecords }));
    // Potravina přidaná znovu po smazání už se smazat nesmí
    await utils.removeFromDeletionQueue("pending_food_deletions", i =>
      i.childId === childId && foodRecords.some(f => f.food_name === i.foodName)
    );
    await send(childId, () => ["food"], async () => {
      const child = findChild(childId);
      if (child) await api.syncFoodRecords(childId, child.foodRecords || [], userId!);
    });
  }, [userId, patchChild, send]);

  const deleteFoodRecord = useCallback(async (childId: string, foodName: string) => {
    await patchChild(childId, child => ({
      ...child,
      foodRecords: (child.foodRecords || []).filter(r => r.food_name !== foodName),
    }));
    if (isGuestMode()) return;
    await deleteOnServer("pending_food_deletions", () => ({ childId, foodName }), () => api.deleteFoodRecord(childId, foodName, userId!));
  }, [userId, patchChild, deleteOnServer]);

  // ============ TEETH ============
  const updateTeethRecord = useCallback(async (childId: string, teethRecords: any[]) => {
    await patchChild(childId, child => ({ ...child, teethRecords }));
    await send(childId, () => ["teeth"], async () => {
      const child = findChild(childId);
      if (child) await api.syncTeethRecords(childId, userId!, child.teethRecords || []);
    });
  }, [userId, patchChild, send]);

  // ============ MILNÍKY, SLOVA, DENÍK (jednotlivé záznamy) ============
  const addRecord = useCallback(async (childId: string, field: utils.RecordField, data: any) => {
    const localId = newLocalId();
    const record = { ...data, id: localId, child_id: childId };
    await patchChild(childId, child => ({ ...child, [field]: [...((child[field] || []) as any[]), record] }));
    await send(childId, () => [`${field}:${localId}`], async () => {
      const created = await utils.createRecord(childId, field, record, userId!);
      await adoptServerId(childId, field, localId, created);
    });
  }, [userId, patchChild, send, adoptServerId]);

  const editRecord = useCallback(async (childId: string, field: utils.RecordField, recordId: string, data: any) => {
    const id = serverId(recordId);
    await patchChild(childId, child => ({
      ...child,
      [field]: ((child[field] || []) as any[]).map(r => (r.id === id ? { ...r, ...data } : r)),
    }));
    // ID až v okamžiku odeslání – mezitím ho mohl přidělit server
    await send(childId, () => [`${field}:${serverId(recordId)}`], async () => {
      const record = (findChild(childId)?.[field] as any[] | undefined)?.find(r => r.id === serverId(recordId));
      if (!record) return;
      if (utils.isLocalId(record.id)) {
        // Vytvoření předtím selhalo, záznam čeká ve frontě
        await adoptServerId(childId, field, record.id, await utils.createRecord(childId, field, record, userId!));
      } else {
        await utils.updateRecord(childId, field, record, userId!);
      }
    });
  }, [userId, patchChild, send, adoptServerId]);

  const removeRecord = useCallback(async (
    childId: string,
    field: utils.RecordField,
    recordId: string,
    queue: string,
    item: (id: string) => any,
    request: (id: string) => Promise<unknown>
  ) => {
    const id = serverId(recordId);
    await patchChild(childId, child => ({
      ...child,
      [field]: ((child[field] || []) as any[]).filter(r => r.id !== id),
    }));
    if (isGuestMode()) return;
    await deleteOnServer(queue, () => item(serverId(recordId)), async () => {
      // Dočasné ID = na server se záznam nikdy nedostal
      if (!utils.isLocalId(serverId(recordId))) await request(serverId(recordId));
    });
  }, [patchChild, deleteOnServer]);

  const addDiaryRecord = useCallback((childId: string, entry: DiaryCreate) =>
    addRecord(childId, "diaryRecords", entry), [addRecord]);
  const updateDiaryRecord = useCallback((childId: string, diaryId: string, updates: DiaryUpdate) =>
    editRecord(childId, "diaryRecords", diaryId, updates), [editRecord]);
  const deleteDiaryRecord = useCallback((childId: string, diaryId: string) =>
    removeRecord(childId, "diaryRecords", diaryId, "pending_diary_deletions",
      id => ({ childId, diaryId: id }), id => api.deleteDiaryEntry(childId, userId!, id)),
  [userId, removeRecord]);

  const addWordRecord = useCallback((childId: string, wordName: string, date: string, note?: string) =>
    addRecord(childId, "words", {
      name: wordName.trim(),
      entries: [{ id: `entry-${Date.now()}`, date, note: note?.trim() || "" }],
    }), [addRecord]);
  const updateWordRecord = useCallback((childId: string, wordId: string, name: string, entries: any[]) =>
    editRecord(childId, "words", wordId, { name: name.trim(), entries }), [editRecord]);
  const deleteWordRecord = useCallback((childId: string, wordId: string) =>
    removeRecord(childId, "words", wordId, "pending_word_deletions",
      id => ({ childId, wordId: id }), id => api.deleteWord(childId, id, userId!)),
  [userId, removeRecord]);

  const addMilestoneRecord = useCallback((childId: string, data: Omit<Milestone, 'id' | 'child_id'>) =>
    addRecord(childId, "milestones", data), [addRecord]);
  const updateMilestoneRecord = useCallback((childId: string, milestoneId: string, data: Partial<Milestone>) =>
    editRecord(childId, "milestones", milestoneId, data), [editRecord]);
  const deleteMilestoneRecord = useCallback((childId: string, milId: string) =>
    removeRecord(childId, "milestones", milId, "pending_milestone_deletions",
      id => ({ childId, milId: id }), id => api.deleteMilestone(childId, id, userId!)),
  [userId, removeRecord]);

  return (
    <ChildContext.Provider
    value={{
      // 1. Základní stav a ID
      selectedChild,
      selectedChildId,
      setSelectedChildId,
      allChildren,
      isDataLoaded,

      // 2. CHILD (Základní operace)
      updateChild,
      deleteChild,
      reloadChildren,

      updateBreastfeedingDayRecord,
      updateSleepDayRecord,
      addWeightHeightRecord,
      updateWeightHeightRecord,
      deleteWeightHeightRecord,
      updateFoodRecord,
      deleteFoodRecord,
      addDiaryRecord,
      updateDiaryRecord,
      deleteDiaryRecord,
      addWordRecord,
      updateWordRecord,
      deleteWordRecord,
      updateTeethRecord,
      addMilestoneRecord,
      updateMilestoneRecord,
      deleteMilestoneRecord,
    }}
  >
    {children}
  </ChildContext.Provider>
  );
};

export const useChild = () => {
  const context = useContext(ChildContext);
  if (!context) throw new Error("useChild must be used within a ChildProvider");
  return context;
};