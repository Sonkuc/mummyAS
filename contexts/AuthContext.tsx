import { getParentRole } from "@/components/HelperFunctions";
import * as api from "@/components/storage/api";
import { USER_STORAGE_KEYS } from "@/components/storage/context/syncService";
import { setGuestMode } from "@/lib/guest";
import { supabase } from "@/lib/supabase";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Session, User } from '@supabase/supabase-js';
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';

type AuthContextType = {
  session: Session | null;
  user: User | null;
  userProfile: any | null;
  isLoading: boolean;
  /** Zkušební režim bez účtu – data jen v paměti, nic se neukládá. */
  isGuest: boolean;
  startGuest: () => void;
  exitGuest: () => void;
  /** Uživatel přišel z odkazu „obnova hesla“ a má si nastavit nové. */
  isPasswordRecovery: boolean;
  finishPasswordRecovery: () => void;
};

const AuthContext = createContext<AuthContextType>({
  session: null,
  user: null,
  userProfile: null,
  isLoading: true,
  isGuest: false,
  startGuest: () => {},
  exitGuest: () => {},
  isPasswordRecovery: false,
  finishPasswordRecovery: () => {},
});

export const AuthProvider = ({ children }: { children: React.ReactNode }) => {
  const [session, setSession] = useState<Session | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [userProfile, setUserProfile] = useState<any>(null);
  const [isGuest, setIsGuest] = useState(false);

  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const finishPasswordRecovery = useCallback(() => setIsPasswordRecovery(false), []);
  const profileUserId = useRef<string | null>(null);

  const startGuest = useCallback(() => {
    setGuestMode(true);
    setIsGuest(true);
  }, []);

  const exitGuest = useCallback(() => {
    setGuestMode(false);
    setIsGuest(false);
  }, []);

  useEffect(() => {
    // Získání session při startu
    supabase.auth.getSession().then(({ data: { session } }) => {
      setSession(session);
      setIsLoading(false);
    });

    const loadProfile = async (user: User) => {
      const gender = getParentRole(user.user_metadata) === "tatinek" ? "dad" : "mum";
      try {
        const profile = await api.ensureUserProfile(user.id, user.email ?? "", gender);
        await AsyncStorage.setItem("cached_user_profile", JSON.stringify(profile));
        setUserProfile(profile);
      } catch (err) {
        // Offline nebo chyba serveru: použije se profil z cache a příště se to zkusí znovu
        console.warn("LOG: Profil se nepodařilo zajistit, beru ho z cache:", err);
        profileUserId.current = null;
        const cached = await AsyncStorage.getItem("cached_user_profile");
        setUserProfile(cached ? JSON.parse(cached) : { id: user.id, email: user.email, gender });
      }
    };

    // Naslouchání změnám (login/logout).
    // Callback nesmí čekat na další volání supabase.auth (ani přes api.*): Supabase během
    // něj drží zámek a po návratu do aplikace by se všechny požadavky zasekly.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession(session);
      setIsLoading(false);

      // Skutečné přihlášení ukončí zkušební režim
      if (session) {
        setGuestMode(false);
        setIsGuest(false);
      }

      if (_event === 'PASSWORD_RECOVERY') setIsPasswordRecovery(true);

      if (_event === 'SIGNED_OUT') {
        // Vyčištění citlivých dat při odhlášení
        profileUserId.current = null;
        setUserProfile(null);
        setIsPasswordRecovery(false);
        AsyncStorage.multiRemove(USER_STORAGE_KEYS)
          .catch(err => console.error("LOG: Chyba při čištění AsyncStorage:", err));
      } else if (session?.user && profileUserId.current !== session.user.id) {
        // Profil stačí zajistit jednou (SIGNED_IN chodí i po každém návratu do okna)
        profileUserId.current = session.user.id;
        const signedInUser = session.user;
        setTimeout(() => loadProfile(signedInUser), 0);
      }
    });

    return () => subscription.unsubscribe();
  }, []);

  return (
    <AuthContext.Provider value={{ session, user: session?.user ?? null, userProfile, isLoading, isGuest, startGuest, exitGuest, isPasswordRecovery, finishPasswordRecovery }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  
  if (context === undefined) {
    throw new Error('useAuth musí být použit uvnitř AuthProvideru');
  }
  
  return context;
};