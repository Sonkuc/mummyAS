// API functions for backend integration using fetch
// Assumes backend is running on http://localhost:8000 (adjust if needed, e.g., for mobile use your machine's IP)

import { GuestModeError, isGuestMode } from "@/lib/guest";
import { supabase } from "@/lib/supabase";
import { BreastfeedingRecord, BreastfeedingSyncDay, Child, ChildUpdate, Diary, DiaryCreate, DiaryUpdate, FoodRecord, FoodRecordCreate, Milestone, SleepRecord, SleepSyncDay, TeethRecord, WeightHeight, Word, WordEntry } from "./interfaces";

// Adresa backendu: při buildu se bere z EXPO_PUBLIC_API_URL (soubor .env v kořeni projektu
// nebo proměnná prostředí na hostingu), jinak lokální IP pro testování doma.
export const BASE_URL = (process.env.EXPO_PUBLIC_API_URL || 'http://192.168.31.152:8000').replace(/\/+$/, '');

const REQUEST_TIMEOUT_MS = 90_000;

/** Chyba odpovědi serveru. `status` rozliší „neexistuje“ (404) od výpadku. */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(`${message} (${status})`);
    this.name = "ApiError";
    this.status = status;
  }
}

// fetch, který ke každému požadavku přidá přihlašovací token Supabase
// (Authorization: Bearer ...). Backend podle něj ověřuje uživatele.
const authFetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
  // Ve zkušebním režimu se backend nikdy nevolá
  if (isGuestMode()) throw new GuestModeError();
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  // Bez limitu by jediný zaseknutý požadavek zablokoval všechny další. Render se po
  // nečinnosti probouzí až minutu, proto je limit delší.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
};

// Query parametry pro stav časovače (kojení / spánek)
const timerQuery = (timer?: { mode: string; start: string } | null) => {
  if (timer === null) return "?clear_timer=true";
  if (!timer) return "";
  return `?timer_mode=${encodeURIComponent(timer.mode)}&timer_start=${encodeURIComponent(timer.start)}`;
};

// ============ USER API FUNCTIONS ============

export const ensureUserProfile = async (userId: string, email: string, gender?: string) => {
  const response = await authFetch(`${BASE_URL}/profiles`, {
    method: "POST",
    headers: { 
      "Content-Type": "application/json",
      "X-User-Id": userId 
    },
    body: JSON.stringify({ id: userId, email, gender }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    console.error("Failed to ensure profile", errorText);
    throw new ApiError(`Profile sync failed: ${errorText}`, response.status);
  }

  return await response.json(); 
};

export const deleteUserProfile = async (userId: string): Promise<void> => {
  const response = await authFetch(`${BASE_URL}/profiles/${userId}`, {
    method: 'DELETE',
    headers: { 
      'X-User-Id': userId 
    },
  });
  if (!response.ok) throw new ApiError('Nepodařilo se smazat data z backendu', response.status);
};

// ============ CHILD API FUNCTIONS ============

export const fetchChildren = async (userId: string): Promise<Child[]> => {
  const response = await authFetch(`${BASE_URL}/children`, {
    headers: { 'X-User-Id': userId },
  });
  if (!response.ok) throw new ApiError('Failed to fetch children', response.status);
  return response.json();
};

export const createChild = async (childData: any, userId: string): Promise<any> => {
  const response = await authFetch(`${BASE_URL}/children`, {
    method: 'POST',
    headers: { 
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify(childData), 
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    console.error(`[API ERROR] CreateChild:`, errorData);
    throw new ApiError('Failed to create child', response.status);
  }
  return response.json();
};

export const updateChild = async (childId: string, childData: ChildUpdate, userId: string): Promise<Child> => {
  // Připravíme payload, který přesně odpovídá Python modelu ChildUpdate
  const payload: any = {
    name: childData.name,
    birthDate: childData.birthDate,
    sex: childData.sex,
    photo: childData.photo,
  };

  if ('currentModeFeed' in childData) payload.currentModeFeed = childData.currentModeFeed;
  if ('currentModeSleep' in childData) payload.currentModeSleep = childData.currentModeSleep;

  const response = await authFetch(`${BASE_URL}/children/${childId}`, {
    method: 'PUT',
    headers: { 
      'Content-Type': 'application/json',
      'X-User-Id': userId
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorMsg = await response.text();
    throw new ApiError(`Sync failed: ${errorMsg}`, response.status);
  }
  return response.json();
};

export const deleteChild = async (childId: string, userId: string): Promise<void> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}`, {
    method: 'DELETE',
    headers: { 'X-User-Id': userId },
  });
  if (!response.ok) throw new ApiError('Failed to delete child', response.status);
};

// ============ MILESTONE API FUNCTIONS ============

// Vytvoření milníku
export const createMilestone = async (
  childId: string, 
  milestoneData: Omit<Milestone, 'id' | 'child_id'>,
  userId: string
): Promise<Milestone> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/milestones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-User-Id': userId },
    body: JSON.stringify(milestoneData),
  });
  if (!response.ok) throw new ApiError('Failed to create milestone', response.status);
  return response.json() as Promise<Milestone>;
};

// Aktualizace milníku
export const updateMilestone = async (
  childId: string, 
  milestoneId: string, 
  milestoneData: Partial<Milestone>,
  userId: string
): Promise<Milestone> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/milestones/${milestoneId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Id': userId },
    body: JSON.stringify(milestoneData),
  });
  if (!response.ok) throw new ApiError('Failed to update milestone', response.status);
  return response.json() as Promise<Milestone>;
};

// Smazání milníku
export const deleteMilestone = async (childId: string, milestoneId: string, userId: string): Promise<Response> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/milestones/${milestoneId}`, {
    method: 'DELETE',
    headers: { 'X-User-Id': userId }
  });
  if (!response.ok) throw new ApiError('Failed to delete milestone', response.status);
  return response;
};

// ============ WEIGHT/HEIGHT API FUNCTIONS ============

export const syncWeightHeights = async (childId: string, records: WeightHeight[], userId: string): Promise<WeightHeight[]> => {
  const payload = records.map(rec => ({
    date: rec.date,
    weight: (rec.weight === "" || rec.weight == null) ? null : Number(String(rec.weight).replace(",", ".")),
    height: (rec.height === "" || rec.height == null) ? null : Number(String(rec.height).replace(",", ".")),
    head: (rec.head === "" || rec.head == null) ? null : Number(String(rec.head).replace(",", ".")),
    foot: rec.foot || null,
    clothes: rec.clothes || null
  }));

  const response = await authFetch(`${BASE_URL}/children/${childId}/weight-height/sync`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Id': userId },
    body: JSON.stringify(payload),
  });

  if (!response.ok) throw new ApiError('Sync WH failed', response.status);
  return response.json();
};

// ============ BREASTFEEDING API FUNCTIONS ============

export const updateBreastfeedingDay = async (
  childId: string, 
  date: string, 
  bfData: BreastfeedingSyncDay, // Pole objektů {time, state, note}
  userId: string,
  // null = smazat časovač, objekt = nastavit (start v UTC), undefined = neměnit
  timer?: { mode: "start" | "stop"; start: string } | null
): Promise<{ records: BreastfeedingRecord[], currentModeFeed: { mode: "start" | "stop"; start: string } | null }> => {
  
  // Přidáme query parametr ?clear_timer=true v případě resetu
  const url = `${BASE_URL}/children/${childId}/breastfeeding/day/${date}${timerQuery(timer)}`;
  
  const response = await authFetch(url, {
    method: 'PUT',
    headers: { 
      'Content-Type': 'application/json', 
      'X-User-Id': userId 
    },
    body: JSON.stringify(bfData),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new ApiError(errorData.detail || 'Chyba při synchronizaci dne kojení', response.status);
  }
  
  // Vrací objekt s klíči { records, currentModeFeed }
  return response.json();
};

export const fetchBreastfeedingStats = async (childId: string, userId: string): Promise<any[]> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/breastfeeding/stats`, {
    headers: { 'X-User-Id': userId }
  });
  if (!response.ok) throw new ApiError('Nepodařilo se načíst statistiky kojení', response.status);
  return response.json();
};

// ============ SLEEP API FUNCTIONS ============

// Aktualizace celého dne
export const updateSleepDay = async (
  childId: string, 
  date: string, 
  sleepData: SleepSyncDay, 
  userId: string,
  // null = smazat časovač, objekt = nastavit (start v UTC), undefined = neměnit
  timer?: { mode: "awake" | "sleep"; start: string } | null
): Promise<{ records: SleepRecord[], currentModeSleep: { mode: "awake" | "sleep"; start: string } | null }> => {
  
  const url = `${BASE_URL}/children/${childId}/sleep/day/${date}${timerQuery(timer)}`;

  const response = await authFetch(url, {
    method: 'PUT',
    headers: { 
      'Content-Type': 'application/json', 
      'X-User-Id': userId 
    },
    body: JSON.stringify(sleepData),
  });
  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new ApiError(errorData.detail || 'Chyba při synchronizaci dne spánku', response.status);
  }
  
  return response.json();
};

// Statistiky pro grafy
export const fetchSleepStats = async (childId: string, userId: string): Promise<any[]> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/sleep/stats`, {
    headers: { 'X-User-Id': userId }
  });
  if (!response.ok) throw new ApiError('Failed to fetch sleep stats', response.status);
  return response.json();
};

// ============ SPEAKING (WORD) API FUNCTIONS ============

export const createWord = async (childId: string, data: { name: string; entries: Omit<WordEntry, 'id'>[] }, userId: string): Promise<Word> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/words`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-User-Id': userId },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw new ApiError('Failed to create word', response.status);
  return response.json();
};

export const updateWord = async (
  childId: string, 
  wordId: string, 
  data: { name: string; entries: Omit<WordEntry, 'id'>[] }, 
  userId: string
): Promise<Word> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/words/${wordId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-User-Id': userId },
    body: JSON.stringify(data),
  });

  if (!response.ok) {
    throw new ApiError('Failed to update word', response.status);
  }
  
  return response.json();
};

export const deleteWord = async (childId: string, wordId: string, userId: string): Promise<void> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/words/${wordId}`, {
    method: 'DELETE',
    headers: { 'X-User-Id': userId }
  });
  if (!response.ok) throw new ApiError('Failed to delete word', response.status);
};

// ============ TEETH API FUNCTIONS ============

// Funkce pro veškeré změny 
export const syncTeethRecords = async (
  childId: string, 
  userId: string, 
  records: Omit<TeethRecord, 'id' | 'child_id' | 'created_at'>[]
): Promise<TeethRecord[]> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/teeth/sync`, {
    method: 'PUT',
    headers: { 
      'Content-Type': 'application/json', 
      'X-User-Id': userId 
    },
    body: JSON.stringify(records.map(r => ({
      tooth_id: r.tooth_id,
      date: r.date
    }))),
  });

  if (!response.ok) throw new ApiError('Teeth sync failed', response.status);
  return response.json();
};

// ============ FOOD API FUNCTIONS ============

export const syncFoodRecords = async (
  childId: string, 
  foodRecords: FoodRecordCreate[], 
  userId: string
): Promise<FoodRecord[]> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/food/sync`, {
    method: 'POST',
    headers: { 
      'Content-Type': 'application/json', 
      'X-User-Id': userId 
    },
    body: JSON.stringify(foodRecords),
  });

  if (!response.ok) throw new ApiError('Failed to sync food records', response.status);
  return response.json();
};

// 2. Smazání (zůstává pro úplné odstranění vlastních potravin)
export const deleteFoodRecord = async (
  childId: string, 
  foodLabel: string,
  userId: string
): Promise<void> => {
  const response = await authFetch(
    `${BASE_URL}/children/${childId}/food/name/${encodeURIComponent(foodLabel)}`, 
    {
      method: 'DELETE',
      headers: { 'X-User-Id': userId }
    }
  );
  if (!response.ok) throw new ApiError('Failed to delete food record', response.status);
};

// ============ DIARY API FUNCTIONS ============

export const createDiaryEntry = async (
  childId: string, 
  userId: string, 
  diaryData: DiaryCreate
): Promise<Diary> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/diary`, {
    method: 'POST',
    headers: { 
      'Content-Type': 'application/json', 
      'X-User-Id': userId 
    },
    body: JSON.stringify(diaryData),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new ApiError(errorData.detail || 'Failed to create diary entry', response.status);
  }

  return response.json();
};

export const updateDiaryEntry = async (
  childId: string, 
  userId: string, 
  diaryId: string, 
  diaryData: DiaryUpdate
): Promise<Diary> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/diary/${diaryId}`, {
    method: 'PUT',
    headers: { 
      'Content-Type': 'application/json', 
      'X-User-Id': userId 
    },
    body: JSON.stringify(diaryData),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new ApiError(errorData.detail || 'Failed to update diary entry', response.status);
  }

  return response.json();
};

export const deleteDiaryEntry = async (
  childId: string, 
  userId: string, 
  diaryId: string
): Promise<void> => {
  const response = await authFetch(`${BASE_URL}/children/${childId}/diary/${diaryId}`, {
    method: 'DELETE',
    headers: { 
      'X-User-Id': userId 
    }
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new ApiError(errorData.detail || 'Failed to delete diary entry', response.status);
  }
};