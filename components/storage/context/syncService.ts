import * as api from "@/components/storage/api";
import { Child, Diary, Milestone, Word } from "@/components/storage/interfaces";
import { isGuestMode } from "@/lib/guest";
import AsyncStorage from "@react-native-async-storage/async-storage";

const PENDING_KEY = "pending_child_updates";

/** Klíče v AsyncStorage s daty přihlášeného uživatele – při odhlášení se mažou. */
export const USER_STORAGE_KEYS = [
  "children",
  PENDING_KEY,
  "selectedChildId",
  "cached_user_profile",
  "pending_child_deletions",
  "pending_milestone_deletions",
  "pending_word_deletions",
  "pending_diary_deletions",
  "pending_food_deletions",
  "pending_bf_day_deletions",
  "pending_sleep_day_deletions",
  "pending_wh_deletions",
];

/** Sekce, jejichž záznamy se na server posílají jednotlivě a ID jim přiděluje server. */
export type RecordField = "milestones" | "words" | "diaryRecords";

/**
 * Co se nepodařilo odeslat:
 * "child" | "wh" | "teeth" | "food" | "sleep:<datum>" | "bf:<datum>" | "<RecordField>:<id>"
 */
export type DirtyKey = string;

/** Kopie dítěte se seznamem neodeslaných částí. Starší verze aplikace `_dirty` neukládala. */
export type PendingChild = Child & { _dirty?: DirtyKey[] };
export type PendingMap = Record<string, PendingChild>;

export const isLocalId = (id: string) => id.toString().startsWith("local-");

export const safeParse = (data: string | null, fallback: any) => {
  try { return data ? JSON.parse(data) ?? fallback : fallback; }
  catch { return fallback; }
};

// Úpravy úložiště typu „načti – změň – ulož“ musí jít po sobě, jinak se navzájem přepíšou.
let storageLock: Promise<unknown> = Promise.resolve();
const withLock = <T,>(fn: () => Promise<T>): Promise<T> => {
  const run = storageLock.then(fn, fn);
  storageLock = run.catch(() => {});
  return run;
};

// ============ FRONTA NEODESLANÝCH ZMĚN ============

export const readPending = async (): Promise<PendingMap> =>
  safeParse(await AsyncStorage.getItem(PENDING_KEY), {});

const updatePending = (fn: (pending: PendingMap) => void) =>
  withLock(async () => {
    if (isGuestMode()) return; // zkušební režim: nic neukládat
    const pending = await readPending();
    fn(pending);
    await AsyncStorage.setItem(PENDING_KEY, JSON.stringify(pending));
  });

/** Zařadí části dítěte do fronty k pozdějšímu odeslání. */
export const markDirty = (child: Child, keys: DirtyKey[]) =>
  updatePending(pending => {
    const current = pending[child.id];
    const before = current ? current._dirty ?? allKeys(current) : [];
    pending[child.id] = { ...child, _dirty: [...new Set([...before, ...keys])] };
  });

/** Pokud dítě čeká ve frontě, aktualizuje jeho kopii (aby se později neodeslala stará data). */
export const refreshPending = (child: Child) =>
  updatePending(pending => {
    const current = pending[child.id];
    if (current) pending[child.id] = { ...child, _dirty: current._dirty ?? allKeys(current) };
  });

export const removePendingChild = (childId: string) =>
  updatePending(pending => { delete pending[childId]; });

const clearDirty = (childId: string, key: DirtyKey) =>
  updatePending(pending => {
    const current = pending[childId];
    if (!current) return;
    const rest = (current._dirty ?? allKeys(current)).filter(k => k !== key);
    if (rest.length === 0) delete pending[childId];
    else pending[childId] = { ...current, _dirty: rest };
  });

/** Všechny části dítěte (pro frontu uloženou starší verzí aplikace). */
const allKeys = (child: Child): DirtyKey[] => {
  const days = (prefix: string, records?: { date: string }[]) =>
    [...new Set((records || []).map(r => `${prefix}:${r.date}`))];
  const ids = (field: RecordField) => (child[field] || []).map(r => `${field}:${r.id}`);
  return [
    "child", "wh", "teeth", "food",
    ...ids("milestones"), ...ids("words"), ...ids("diaryRecords"),
    ...days("sleep", child.sleepRecords), ...days("bf", child.breastfeedingRecords),
  ];
};

// ============ ODESÍLÁNÍ ============

const wordPayload = (word: Word) => ({
  name: word.name,
  entries: (word.entries || []).map(e => ({ date: e.date, note: e.note || "" })),
});

/** Vytvoří na serveru milník / slovo / záznam deníku a vrátí ho s ID ze serveru. */
export const createRecord = (childId: string, field: RecordField, record: any, userId: string): Promise<any> => {
  switch (field) {
    case "milestones": {
      const { name, date, note } = record as Milestone;
      return api.createMilestone(childId, { name, date, note }, userId);
    }
    case "words":
      return api.createWord(childId, wordPayload(record), userId);
    case "diaryRecords": {
      const { name, date, text } = record as Diary;
      return api.createDiaryEntry(childId, userId, { name, date, text });
    }
  }
};

export const updateRecord = (childId: string, field: RecordField, record: any, userId: string): Promise<any> => {
  switch (field) {
    case "milestones": {
      const { name, date, note } = record as Milestone;
      return api.updateMilestone(childId, record.id, { name, date, note }, userId);
    }
    case "words":
      return api.updateWord(childId, record.id, wordPayload(record), userId);
    case "diaryRecords": {
      const { name, date, text } = record as Diary;
      return api.updateDiaryEntry(childId, userId, record.id, { name, date, text });
    }
  }
};

type OnCreated = (childId: string, field: RecordField, localId: string, record: any) => Promise<void>;

/** Odešle jednu čekající část dítěte. */
const pushKey = async (child: Child, key: DirtyKey, userId: string, onCreated: OnCreated) => {
  const separator = key.indexOf(":");
  const kind = separator < 0 ? key : key.slice(0, separator);
  const arg = separator < 0 ? "" : key.slice(separator + 1);

  switch (kind) {
    case "child":
      await api.updateChild(child.id, child, userId);
      return;
    case "wh":
      await api.syncWeightHeights(child.id, child.wh || [], userId);
      return;
    case "teeth":
      await api.syncTeethRecords(child.id, userId, child.teethRecords || []);
      return;
    case "food":
      await api.syncFoodRecords(child.id, child.foodRecords || [], userId);
      return;
    case "sleep":
      await api.updateSleepDay(child.id, arg, (child.sleepRecords || []).filter(r => r.date === arg), userId);
      return;
    case "bf":
      await api.updateBreastfeedingDay(child.id, arg, (child.breastfeedingRecords || []).filter(r => r.date === arg), userId);
      return;
    case "milestones":
    case "words":
    case "diaryRecords": {
      const record = (child[kind] as any[] | undefined)?.find(r => r.id.toString() === arg);
      if (!record) return; // mezitím smazaný
      if (!isLocalId(arg)) {
        try {
          await updateRecord(child.id, kind, record, userId);
          return;
        } catch (err) {
          // Na serveru už není – vytvoří se znovu
          if (!(err instanceof api.ApiError && err.status === 404)) throw err;
        }
      }
      const created = await createRecord(child.id, kind, record, userId);
      await updatePending(pending => {
        const list = pending[child.id]?.[kind] as any[] | undefined;
        const waiting = list?.find(r => r.id === arg);
        if (waiting) waiting.id = created.id;
      });
      await onCreated(child.id, kind, arg, created);
      return;
    }
  }
};

/**
 * Odešle vše, co čeká ve frontě. Z fronty se maže jen to, co server opravdu přijal,
 * takže při výpadku uprostřed se nic neztratí ani nezdvojí.
 */
export const pushPending = async (userId: string, onCreated: OnCreated) => {
  for (const [childId, snapshot] of Object.entries(await readPending())) {
    const keys = snapshot._dirty ?? allKeys(snapshot);
    // Základní údaje první – dítě založené offline na serveru ještě neexistuje
    const ordered = [...keys].sort((a, b) => Number(b === "child") - Number(a === "child"));

    for (const key of ordered) {
      const child = (await readPending())[childId];
      if (!child) break;
      try {
        await pushKey(child, key, userId, onCreated);
        await clearDirty(childId, key);
      } catch (err) {
        if (!(err instanceof api.ApiError)) return; // výpadek spojení – zkusí se příště
        console.warn(`[SYNC] ${key} se nepodařilo odeslat`, err);
        if (err.status === 401 || err.status === 429) return; // vypršelo přihlášení / moc požadavků
        if (err.status === 404) {
          // Dítě mezitím smazal jiný přístroj – není kam zapisovat
          await removePendingChild(childId);
          break;
        }
        if (err.status === 422) await clearDirty(childId, key); // server data nikdy nepřijme
        else if (key === "child") break;
      }
    }
  }
};

// ============ FRONTY MAZÁNÍ ============

export const readQueue = async (key: string): Promise<any[]> => safeParse(await AsyncStorage.getItem(key), []);

export const processDeletionQueue = async (key: string, deleteFn: (item: any) => Promise<any>) => {
  if (isGuestMode()) return; // zkušební režim: nic neukládat
  const done: string[] = [];
  for (const item of await readQueue(key)) {
    try {
      await deleteFn(item);
      done.push(JSON.stringify(item));
    } catch (err) {
      // 404 = na serveru už není, není co mazat
      if (err instanceof api.ApiError && err.status === 404) done.push(JSON.stringify(item));
    }
  }
  if (done.length > 0) await removeFromDeletionQueue(key, item => done.includes(JSON.stringify(item)));
};

export const addToDeletionQueue = (key: string, item: any) =>
  withLock(async () => {
    if (isGuestMode()) return; // zkušební režim: nic neukládat
    await AsyncStorage.setItem(key, JSON.stringify([...(await readQueue(key)), item]));
  });

export const removeFromDeletionQueue = (key: string, matches: (item: any) => boolean) =>
  withLock(async () => {
    if (isGuestMode()) return;
    const list = await readQueue(key);
    const rest = list.filter(item => !matches(item));
    if (rest.length !== list.length) await AsyncStorage.setItem(key, JSON.stringify(rest));
  });

/** Odebere z dat ze serveru záznamy, jejichž smazání na server ještě nedorazilo. */
export const hideQueuedDeletions = async (children: Child[]): Promise<Child[]> => {
  const [childQ, milQ, wordQ, diaryQ, foodQ] = await Promise.all([
    readQueue("pending_child_deletions"),
    readQueue("pending_milestone_deletions"),
    readQueue("pending_word_deletions"),
    readQueue("pending_diary_deletions"),
    readQueue("pending_food_deletions"),
  ]);
  return children
    .filter(c => !childQ.includes(c.id))
    .map(c => ({
      ...c,
      milestones: (c.milestones || []).filter(m => !milQ.some(q => q.milId === m.id)),
      words: (c.words || []).filter(w => !wordQ.some(q => q.wordId === w.id)),
      diaryRecords: (c.diaryRecords || []).filter(d => !diaryQ.some(q => q.diaryId === d.id)),
      foodRecords: (c.foodRecords || []).filter(f => !foodQ.some(q => q.childId === c.id && q.foodName === f.food_name)),
    }));
};

// ============ VYBRANÉ DÍTĚ ============

/**
 * Setter pro AsyncStorage s podporou null (odstranění).
 */
export const setStoredSelectedChildId = async (id: string | null) => {
  if (isGuestMode()) return; // zkušební režim: nic neukládat
  if (id) {
    await AsyncStorage.setItem("selectedChildId", id);
  } else {
    await AsyncStorage.removeItem("selectedChildId");
  }
};
